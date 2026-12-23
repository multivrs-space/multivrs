//! What someone can change about their own account, and what they have to prove
//! first. The hosted account page and the app's own `<UserProfile />` both come
//! through here.

use serde_json::{Value, json};

use crate::apps::{App, TwoFactor};
use crate::error::ApiError;
use crate::passkeys::{self, NewCredential, Site};
use crate::ratelimit::{MINUTE, TEN_MINUTES};
use crate::sessions::{self, Session};
use crate::steps::code_message;
use crate::users::{self, User, WayIn, normalize_email};
use crate::verify::{self, Ask, Checked, Purpose, Started};
use crate::{
    Client, State, audit, crypto, email, organizations, restrictions, second_factor, views,
};

/// Why a change didn't happen.
pub enum Refused {
    /// In words for the person who asked.
    Because(String),
    /// It takes a fresh sign-in; the words say what for.
    SignInAgain(&'static str),
    Failed(anyhow::Error),
}

impl<E: Into<anyhow::Error>> From<E> for Refused {
    fn from(error: E) -> Self {
        Self::Failed(error.into())
    }
}

impl From<Refused> for ApiError {
    fn from(refused: Refused) -> Self {
        match refused {
            Refused::Because(message) => Self::BadRequest("refused", message),
            Refused::SignInAgain(message) => Self::BadRequest("sign_in_again", message.into()),
            Refused::Failed(error) => Self::Internal(error),
        }
    }
}

type Done<T = ()> = Result<T, Refused>;

fn because<T>(message: &str) -> Done<T> {
    Err(Refused::Because(message.into()))
}

const TOO_MANY: &str = "Too many attempts. Wait a few minutes and try again.";
const WRONG_PASSWORD: &str = "Your current password is incorrect.";

/// To someone acting as a user, about anything of the user's to change.
pub const NOT_THEM: &str = "You're signed in as someone else, so you can look but not change this.";

/// Someone signed in, changing their own account.
#[derive(Clone, Copy)]
pub struct Person<'a> {
    pub state: &'a State,
    pub app: &'a App,
    pub client: &'a Client,
    pub session: &'a Session,
    pub user: &'a User,
}

impl Person<'_> {
    fn limited(&self, key: String, limit: u32, window: std::time::Duration) -> bool {
        !self.state.limiter.allow(&key, limit, window)
    }

    async fn log(&self, action: &str, data: Value) {
        let (db, who) = (&self.state.db, Some(self.user.id.as_str()));
        audit::log(db, &self.app.id, who, action, self.client, data).await;
    }

    async fn end_others(&self) -> sqlx::Result<u64> {
        let keep = Some(self.session.id.as_str());
        let count = sessions::revoke_all(&self.state.db, &self.app.id, &self.user.id, keep).await?;
        Ok(count)
    }

    async fn check_password(&self, typed: Option<&str>, stored: String) -> Done {
        if self.limited(format!("password:{}", self.user.id), 10, TEN_MINUTES) {
            return because(TOO_MANY);
        }
        let typed = typed.unwrap_or_default().to_string();
        match crypto::verify_password(typed, Some(stored)).await {
            Ok(true) => Ok(()),
            _ => because(WRONG_PASSWORD),
        }
    }

    /// Check that the person at the keyboard is the account's owner before a
    /// change to how it's signed in to: they signed in moments ago, or they
    /// know the password.
    pub async fn prove(&self, password: Option<&str>, again: &'static str) -> Done {
        if self.session.is_recent() {
            return Ok(());
        }
        let (db, app) = (&self.state.db, self.app);
        let stored = users::password_hash(db, &app.id, &self.user.id).await?;
        match stored.filter(|_| app.settings.methods.password) {
            Some(stored) => self.check_password(password, stored).await,
            None => Err(Refused::SignInAgain(again)),
        }
    }

    // ------------------------------------------------------------ who they are

    /// Name and picture, each replaced by what's given.
    pub async fn set_profile(&self, name: Option<&str>, image: Option<&str>) -> Done {
        let image = image.map(str::trim).filter(|url| !url.is_empty());
        if image.is_some_and(|url| !url.starts_with("https://") || url.len() > 2048) {
            return because("Use an https:// address for the picture.");
        }
        let (db, app_id) = (&self.state.db, &self.app.id);
        users::update_profile(db, app_id, &self.user.id, name, image).await?;
        Ok(())
    }

    pub async fn set_username(&self, typed: &str) -> Done {
        if !self.app.settings.methods.username {
            return because("This app doesn't use usernames.");
        }
        if self.limited(format!("username:{}", self.user.id), 10, TEN_MINUTES) {
            return because(TOO_MANY);
        }
        let username = match users::normalize_username(typed) {
            Ok(username) => username,
            Err(reason) => return because(reason),
        };
        if self.user.username.as_deref() == Some(username.as_str()) {
            return Ok(());
        }
        let (db, app_id) = (&self.state.db, &self.app.id);
        if !users::set_username(db, app_id, &self.user.id, &username).await? {
            return because("That username is taken. Try another.");
        }
        let data = json!({ "from": self.user.username, "to": username });
        self.log("username.changed", data).await;
        Ok(())
    }

    // ------------------------------------------------------------ password

    /// Sets a first password too. Other devices are signed out.
    pub async fn set_password(&self, current: Option<&str>, new: &str) -> Done {
        let (state, app) = (self.state, self.app);
        match users::password_hash(&state.db, &app.id, &self.user.id).await? {
            Some(stored) => self.check_password(current, stored).await?,
            None if !self.session.is_recent() => {
                return Err(Refused::SignInAgain("Sign in again to set a password."));
            }
            None => {}
        }
        if let Some(reason) = restrictions::password_refusal(
            &app.settings,
            &state.http,
            state.config.leaked_password_check,
            &state.config.leaked_password_url,
            new,
        )
        .await
        {
            return Err(Refused::Because(reason));
        }
        let hash = crypto::hash_password(new.to_string()).await?;
        let mut tx = state.db.begin().await?;
        users::set_password(&mut tx, &app.id, &self.user.id, &hash).await?;
        tx.commit().await?;
        self.end_others().await?;
        self.log("password.changed", json!({})).await;
        Ok(())
    }

    // ------------------------------------------------------------ email

    /// Codes for a change belong to the person asking as well as the address,
    /// so two people asking for the same one can't use each other's.
    fn change_target(&self, address: &str) -> String {
        format!("{}:{address}", self.user.id)
    }

    /// An address another account uses gets a notice instead of a code, and the
    /// answer is the same either way.
    async fn send_change_code(&self, address: &str) -> Done {
        let (state, app) = (self.state, self.app);
        if self.limited(format!("code:ip:{}", self.client.key()), 20, TEN_MINUTES)
            || self.limited(format!("code:{}:{address}", app.id), 5, TEN_MINUTES)
            || self.limited(format!("code:user:{}", self.user.id), 5, TEN_MINUTES)
        {
            return because("Too many codes requested. Wait a few minutes and try again.");
        }
        let taken = users::by_email(&state.db, &app.id, address).await?;
        let started = verify::start(
            &state.db,
            &state.config.code_secret,
            Ask {
                app_id: &app.id,
                purpose: Purpose::ChangeEmail,
                target: &self.change_target(address),
                link_for: None,
                data: json!({}),
                fixed: app.is_test_address(address).then_some(verify::TEST_CODE),
            },
        )
        .await?;
        if let Started::Sent { code, .. } = started {
            let message = if taken.is_some() {
                email::address_in_use(app.display_name())
            } else {
                email::code(app.display_name(), Purpose::ChangeEmail.as_str(), &code)
            };
            email::send(state, app, address, &message).await?;
        }
        Ok(())
    }

    /// Step one: prove it's you, then we write to the new address, which this
    /// returns the way it will be saved.
    pub async fn ask_email(&self, typed: &str, password: Option<&str>) -> Done<String> {
        let (state, app) = (self.state, self.app);
        let stored = users::password_hash(&state.db, &app.id, &self.user.id).await?;
        match stored.filter(|_| app.settings.methods.password) {
            Some(stored) => self.check_password(password, stored).await?,
            None if !self.session.is_recent() => {
                return Err(Refused::SignInAgain("Sign in again to change your email."));
            }
            None => {}
        }
        let Some(address) = normalize_email(typed) else {
            return because("Enter a valid email address.");
        };
        if self.user.email.as_deref() == Some(address.as_str()) {
            return because("That's already your email address.");
        }
        if restrictions::refusal(&state.db, app, &address)
            .await?
            .is_some()
        {
            return because("This app doesn't accept that email address.");
        }
        self.send_change_code(&address).await?;
        Ok(address)
    }

    /// Only for a change already under way: starting one needs proof first.
    /// False when there isn't one.
    pub async fn resend_email(&self, address: &str) -> Done<bool> {
        let (db, app_id) = (&self.state.db, &self.app.id);
        let target = self.change_target(address);
        if !verify::pending(db, app_id, Purpose::ChangeEmail, &target).await? {
            return Ok(false);
        }
        self.send_change_code(address).await?;
        Ok(true)
    }

    /// Step two: the code proves the new address, so the account moves to it.
    pub async fn confirm_email(&self, address: &str, code: &str) -> Done {
        let (state, app, user) = (self.state, self.app, self.user);
        if self.limited(format!("verify:ip:{}", self.client.key()), 30, MINUTE) {
            return because("Too many attempts. Wait a minute and try again.");
        }
        let checked = verify::check(
            &state.db,
            &state.config.code_secret,
            &app.id,
            Purpose::ChangeEmail,
            &self.change_target(address),
            code,
        )
        .await?;
        if !matches!(checked, Checked::Ok(_)) {
            return because(code_message(&checked));
        }
        if !users::change_email(&state.db, &app.id, &user.id, address).await? {
            return because("That email address can't be used.");
        }
        self.end_others().await?;
        self.log(
            "email.changed",
            json!({ "from": user.email, "to": address }),
        )
        .await;
        // The change is done, so a notice that fails to send must not undo it.
        if let Some(old) = user.email.as_deref().filter(|_| user.email_verified) {
            let notice = email::email_changed(app.display_name(), address);
            if let Err(error) = email::send(state, app, old, &notice).await {
                tracing::warn!(?error, "email change notice failed to send");
            }
        }
        Ok(())
    }

    // ------------------------------------------------------------ ways in

    pub async fn remove_way_in(&self, kind: WayIn, id: &str) -> Done {
        let (action, data) = match kind {
            WayIn::Identity => ("identity.unlinked", json!({ "identity_id": id })),
            WayIn::Passkey => ("passkey.removed", json!({})),
        };
        if !users::remove_way_in(&self.state.db, self.app, &self.user.id, kind, id).await? {
            return because("You need at least one other way to sign in first.");
        }
        self.log(action, data).await;
        Ok(())
    }

    /// What their browser needs to make a passkey for this site.
    pub async fn start_passkey(
        &self,
        site: &Site,
        password: Option<&str>,
    ) -> Done<passkeys::Started> {
        if !self.app.settings.methods.passkey {
            return because(passkeys::OFF);
        }
        if self.limited(format!("passkey:{}", self.user.id), 20, TEN_MINUTES) {
            return because(TOO_MANY);
        }
        self.prove(password, "Sign in again to add a passkey.")
            .await?;
        Ok(passkeys::start_adding(self.state, self.app, site, self.user).await?)
    }

    /// Keep the one it made. The token says they proved it was them.
    pub async fn finish_passkey(
        &self,
        site: &Site,
        token: &str,
        credential: &NewCredential,
    ) -> Done {
        if !self.app.settings.methods.passkey {
            return because(passkeys::OFF);
        }
        let name = views::device(self.client.user_agent.as_deref()).name;
        let (state, app, user) = (self.state, self.app, self.user);
        if !passkeys::finish_adding(state, app, site, user, token, credential, &name).await? {
            return because("That passkey couldn't be added. Try again.");
        }
        self.log("passkey.added", json!({ "name": name })).await;
        tell(state, app, user, "New passkey", "A passkey was added").await;
        Ok(())
    }

    // ------------------------------------------------------------ devices

    pub async fn end_session(&self, id: &str) -> Done {
        let (db, app_id) = (&self.state.db, &self.app.id);
        // Only this user's own sessions.
        let found = sessions::by_id(db, app_id, id).await?;
        if found.is_none_or(|found| found.user_id != self.user.id) {
            return because("That device is already signed out.");
        }
        sessions::revoke(db, app_id, id).await?;
        let data = json!({ "session_id": id, "by": "user" });
        self.log("session.revoked", data).await;
        Ok(())
    }

    pub async fn end_other_sessions(&self) -> Done {
        let count = self.end_others().await?;
        self.log("session.revoked_all", json!({ "count": count }))
            .await;
        Ok(())
    }

    pub async fn delete(&self, confirm: &str) -> Done {
        if !confirm.trim().eq_ignore_ascii_case("delete") {
            return because("Type delete to confirm.");
        }
        let db = &self.state.db;
        if let Some(name) = organizations::needs_them(db, &self.user.id).await? {
            return Err(Refused::Because(format!(
                "You're the only admin of {name}. Make someone else an admin, or delete it first."
            )));
        }
        organizations::delete_solo(db, &self.user.id).await?;
        users::delete(db, &self.app.id, &self.user.id).await?;
        self.log("user.deleted", json!({ "by": "user" })).await;
        Ok(())
    }

    // ------------------------------------------------------------ two-factor

    fn uses_two_factor(&self) -> Done {
        if self.app.settings.two_factor == TwoFactor::Off {
            return because("This app doesn't use two-factor.");
        }
        Ok(())
    }

    /// The secret for their authenticator app. Ask for proof before showing it.
    pub async fn begin_two_factor(&self) -> Done<Vec<u8>> {
        self.uses_two_factor()?;
        match second_factor::begin(self.state, &self.app.id, &self.user.id).await? {
            Some(secret) => Ok(secret),
            None => because("Two-factor is on already."),
        }
    }

    /// Turn it on, returning backup codes to show once. Sessions from before
    /// never passed a second factor, so they end.
    pub async fn confirm_two_factor(&self, code: &str) -> Done<Vec<String>> {
        self.uses_two_factor()?;
        if self.limited(format!("2fa:{}", self.user.id), 10, TEN_MINUTES) {
            return because(TOO_MANY);
        }
        let (state, app_id) = (self.state, &self.app.id);
        let Some(codes) = second_factor::confirm(state, app_id, &self.user.id, code).await? else {
            return because("That code is incorrect. Use the newest one in your app.");
        };
        sessions::mark_two_factor(&state.db, app_id, &self.session.id).await?;
        self.end_others().await?;
        self.log("two_factor.on", json!({})).await;
        self.tell("Two-factor is on", "Two-factor was turned on")
            .await;
        Ok(codes)
    }

    pub async fn new_backup_codes(&self, password: Option<&str>) -> Done<Vec<String>> {
        self.prove(password, "Sign in again to get new backup codes.")
            .await?;
        let made = second_factor::new_backup_codes(self.state, &self.app.id, &self.user.id).await?;
        let Some(codes) = made else {
            return because("Two-factor isn't on.");
        };
        self.log("two_factor.new_codes", json!({})).await;
        Ok(codes)
    }

    pub async fn two_factor_off(&self, password: Option<&str>) -> Done {
        if self.app.settings.two_factor == TwoFactor::Required {
            return because("This app requires two-factor.");
        }
        let again = "Sign in again to turn off two-factor.";
        // A session from before two-factor, or a password alone, isn't enough
        // to take it away.
        if !self.session.two_factor {
            return Err(Refused::SignInAgain(again));
        }
        self.prove(password, again).await?;
        let mut tx = self.state.db.begin().await?;
        let was_on = second_factor::turn_off(&mut tx, &self.app.id, &self.user.id).await?;
        tx.commit().await?;
        if was_on {
            self.log("two_factor.off", json!({})).await;
            self.tell("Two-factor is off", "Two-factor was turned off")
                .await;
        }
        Ok(())
    }

    async fn tell(&self, subject: &str, what: &str) {
        tell(self.state, self.app, self.user, subject, what).await;
    }
}

/// Tell someone their sign-in changed. The change is done, so an email that
/// fails to send must not undo it.
pub async fn tell(state: &State, app: &App, user: &User, subject: &str, what: &str) {
    let Some(address) = user.email.as_deref().filter(|_| user.email_verified) else {
        return;
    };
    let notice = email::security_change(app.display_name(), subject, what);
    if let Err(error) = email::send(state, app, address, &notice).await {
        tracing::warn!(?error, "security notice failed to send");
    }
}

/// Tell someone a backup code was used, in case it wasn't them.
pub async fn tell_backup_used(state: &State, app: &App, user: &User) {
    let what = "Someone signed in with a backup code";
    tell(state, app, user, "Backup code used", what).await;
}
