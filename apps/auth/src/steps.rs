//! What signing in takes, whoever draws the form: the hosted pages and the
//! API behind `<SignIn />` both come through here, so the limits, checks and
//! wording are the same for each.

use serde_json::json;

use crate::account::tell;
use crate::apps::{App, SignUpMode};
use crate::config::Config;
use crate::passkeys::{self, Answer, Site};
use crate::providers::{Profile, Provider};
use crate::ratelimit::{MINUTE, TEN_MINUTES};
use crate::sessions::{self, Session};
use crate::users::{self, Given, User, normalize_email};
use crate::verify::{self, Ask, Checked, Purpose, Started};
use crate::{
    Client, State, audit, crypto, email, email_domains, hooks, invitations, restrictions,
    second_factor,
};

/// Who is signing in to what.
#[derive(Clone, Copy)]
pub struct Context<'a> {
    pub state: &'a State,
    pub app: &'a App,
    pub client: &'a Client,
    /// This browser's mark for emailed links; empty to send codes alone.
    pub browser: &'a str,
    /// On our pages, any address of ours; in the app's own form, a path there.
    pub return_to: &'a str,
    /// Asked from a form inside the app, so links lead back to it.
    pub in_app: bool,
}

/// Where a step leaves someone.
pub enum Step {
    /// The first factor is done. The second, if they have one, comes next.
    Passed {
        user: Box<User>,
        method: &'static str,
    },
    /// A code is on its way to this address.
    CheckEmail(String),
    /// Not this time, and why, for them to read.
    Refused(String),
}

fn refused(message: impl Into<String>) -> anyhow::Result<Step> {
    Ok(Step::Refused(message.into()))
}

fn limited(state: &State, key: String, limit: u32, window: std::time::Duration) -> bool {
    !state.limiter.allow(&key, limit, window)
}

/// Whether this address, or this network, has asked for too many codes.
fn too_many_codes(cx: Context<'_>, email: &str) -> bool {
    if cx.app.is_test_address(email) {
        return false;
    }
    let network = format!("code:ip:{}", cx.client.key());
    limited(cx.state, network, 20, TEN_MINUTES)
        || limited(
            cx.state,
            format!("code:{}:{email}", cx.app.id),
            5,
            TEN_MINUTES,
        )
}

fn too_many_tries(cx: Context<'_>) -> bool {
    let network = format!("verify:ip:{}", cx.client.key());
    limited(cx.state, network, 30, MINUTE)
}

async fn failed(cx: Context<'_>, email: &str, method: &str) {
    let data = json!({ "email": email, "method": method });
    audit::log(
        &cx.state.db,
        &cx.app.id,
        None,
        "sign_in.failed",
        cx.client,
        data,
    )
    .await;
}

/// An email address (or username, where those are on) and a password.
pub async fn password(cx: Context<'_>, typed: &str, password: String) -> anyhow::Result<Step> {
    let Context { state, app, .. } = cx;
    if !app.settings.methods.password {
        return refused("Password sign-in is turned off for this app.");
    }
    let usernames = app.settings.methods.username;
    let typed = typed.trim();
    let email = normalize_email(typed);
    let username = match email {
        None if usernames => users::normalize_username(typed).ok(),
        _ => None,
    };
    let Some(identifier) = email.as_deref().or(username.as_deref()) else {
        return refused(if usernames {
            "Enter your email address or username."
        } else {
            "Enter a valid email address."
        });
    };
    if limited(state, format!("signin:ip:{}", cx.client.key()), 30, MINUTE)
        || limited(
            state,
            format!("signin:{}:{identifier}", app.id),
            10,
            TEN_MINUTES,
        )
    {
        return refused("Too many attempts. Wait a few minutes and try again.");
    }
    let user = match &email {
        Some(email) => users::by_email(&state.db, &app.id, email).await?,
        None => users::by_username(&state.db, &app.id, identifier).await?,
    };
    let stored = match &user {
        Some(user) => users::password_hash(&state.db, &app.id, &user.id)
            .await
            .ok()
            .flatten(),
        None => None,
    };
    // Checked even when there's no such person, so the time taken says nothing.
    let old = stored.clone().filter(|hash| !crypto::is_ours(hash));
    let kept = password.clone();
    let matched = crypto::verify_password(password, stored)
        .await
        .unwrap_or(false);
    let Some(user) = user.filter(|_| matched) else {
        failed(cx, identifier, "password").await;
        return refused(if usernames {
            "Email, username or password is incorrect."
        } else {
            "Email or password is incorrect."
        });
    };
    // Brought over from another service: from now on it's kept our way.
    if let Some(old) = old {
        let ours = crypto::hash_password(kept).await?;
        sqlx::query(
            "UPDATE identities SET secret = $4 WHERE app_id = $1 AND user_id = $2 AND kind = 'password' AND secret = $3",
        )
        .bind(&app.id)
        .bind(&user.id)
        .bind(old)
        .bind(ours)
        .execute(&state.db)
        .await?;
    }
    if user.banned {
        return refused("This account can't sign in.");
    }
    if app.settings.require_email_verification && !user.email_verified {
        let email = user.email.clone().unwrap_or_default();
        send_code(cx, Purpose::VerifyEmail, &email, true).await?;
        return Ok(Step::CheckEmail(email));
    }
    Ok(Step::Passed {
        user: Box::new(user),
        method: "password",
    })
}

/// Send a sign-in code. New addresses get one too when they may sign up, so
/// the answer is the same whether or not an account exists. The inner error is
/// for them to read; otherwise it's the address, tidied.
pub async fn send_sign_in_code(
    cx: Context<'_>,
    typed: &str,
) -> anyhow::Result<Result<String, String>> {
    let Context { state, app, .. } = cx;
    if !app.settings.methods.emails() {
        return Ok(Err("Signing in by email is turned off for this app.".into()));
    }
    let Some(email) = normalize_email(typed) else {
        return Ok(Err(
            "Enter your email address and we'll send it there.".into()
        ));
    };
    if too_many_codes(cx, &email) {
        return Ok(Err(
            "Too many codes requested. Wait a few minutes and try again.".into(),
        ));
    }
    let user = users::by_email(&state.db, &app.id, &email).await?;
    if user.is_none()
        && let Some(reason) = restrictions::refusal(&state.db, app, &email).await?
    {
        return Ok(Err(reason.into()));
    }
    if !user.is_some_and(|user| user.banned) {
        send_code(cx, Purpose::SignIn, &email, true).await?;
    }
    Ok(Ok(email))
}

pub async fn check_sign_in_code(cx: Context<'_>, email: &str, code: &str) -> anyhow::Result<Step> {
    let Context {
        state, app, client, ..
    } = cx;
    if too_many_tries(cx) {
        return refused("Too many attempts. Wait a minute and try again.");
    }
    let secret = &state.config.code_secret;
    let result = verify::check(&state.db, secret, &app.id, Purpose::SignIn, email, code).await?;
    if !matches!(result, Checked::Ok(_)) {
        failed(cx, email, "email_code").await;
        return refused(code_message(&result));
    }
    Ok(
        match user_for_email(state, app, client, email, "email_code").await? {
            Ok(user) => Step::Passed {
                user: Box::new(user),
                method: "email_code",
            },
            Err(reason) => Step::Refused(reason),
        },
    )
}

/// What someone typed to sign up.
pub struct SignUp<'a> {
    pub email: &'a str,
    pub password: &'a str,
    pub name: Option<&'a str>,
    pub username: Option<&'a str>,
    /// They ticked the box about the app's terms.
    pub accepts_terms: bool,
}

pub async fn sign_up(cx: Context<'_>, new: SignUp<'_>) -> anyhow::Result<Step> {
    let Context {
        state, app, client, ..
    } = cx;
    if !app.settings.methods.password {
        return refused("Sign up by email instead.");
    }
    if app.settings.legal.required && !new.accepts_terms {
        return refused("Agree to the terms to create an account.");
    }
    let Some(email) = normalize_email(new.email) else {
        return refused("Enter a valid email address.");
    };
    if limited(
        state,
        format!("signup:ip:{}", client.key()),
        10,
        TEN_MINUTES,
    ) {
        return refused("Too many sign-ups from this network. Wait a few minutes and try again.");
    }
    if let Some(reason) = restrictions::refusal(&state.db, app, &email).await? {
        return refused(reason);
    }
    if let Some(reason) = password_refusal(cx, new.password).await {
        return refused(reason);
    }
    let existing = users::by_email(&state.db, &app.id, &email).await?;
    let username = if app.settings.methods.username {
        let username = match users::normalize_username(new.username.unwrap_or("")) {
            Ok(username) => username,
            Err(reason) => return refused(reason),
        };
        // Checked before the address is looked at, so a taken username says
        // nothing about who has an account.
        match users::by_username(&state.db, &app.id, &username).await? {
            Some(owner) if existing.as_ref().is_none_or(|user| user.id != owner.id) => {
                return refused("That username is taken. Try another.");
            }
            _ => Some(username),
        }
    } else {
        None
    };
    // Asked whether or not they have an account, so a no doesn't tell.
    let username = username.as_deref();
    let asked = hooks::before_sign_up(state, app, client, "password", &email, new.name, username);
    let given = match asked.await {
        Err(error) if hooks::stopped(&error).is_some() => return refused(error.to_string()),
        given => given?,
    };
    let hash = crypto::hash_password(new.password.to_string()).await?;
    let purpose = Purpose::VerifyEmail;
    match existing {
        Some(user) if user.email_verified => {
            // Tell the owner by email; the answer looks the same as a new sign-up.
            let notice = email::already_registered(app.display_name());
            email::send(state, app, &email, &notice).await?;
            if app.settings.require_email_verification {
                return Ok(Step::CheckEmail(email));
            }
            refused("An account with this email already exists. Sign in instead.")
        }
        Some(user) => {
            // Never verified: whoever proves the address now owns the account.
            let mut tx = state.db.begin().await?;
            users::set_password(&mut tx, &app.id, &user.id, &hash).await?;
            tx.commit().await?;
            if new.accepts_terms {
                users::accept_terms(&state.db, &user.id).await?;
            }
            if let Some(username) = username {
                users::set_username(&state.db, &app.id, &user.id, username).await?;
            }
            send_code(cx, purpose, &email, true).await?;
            Ok(Step::CheckEmail(email))
        }
        None => {
            // A password sign-up proves nothing about the address until a code is entered.
            let made = NewUser {
                verified: false,
                name: new.name,
                username,
                password_hash: Some(&hash),
                accepts_terms: new.accepts_terms,
                given,
            };
            let user = create_user(state, app, &email, made).await?;
            let data = json!({ "method": "password" });
            audit::log(
                &state.db,
                &app.id,
                Some(&user.id),
                "user.created",
                client,
                data,
            )
            .await;
            if app.settings.require_email_verification {
                send_code(cx, purpose, &email, true).await?;
                return Ok(Step::CheckEmail(email));
            }
            Ok(Step::Passed {
                user: Box::new(user),
                method: "password",
            })
        }
    }
}

async fn password_refusal(cx: Context<'_>, password: &str) -> Option<String> {
    restrictions::password_refusal(
        &cx.app.settings,
        &cx.state.http,
        cx.state.config.leaked_password_check,
        &cx.state.config.leaked_password_url,
        password,
    )
    .await
}

pub async fn verify_email(cx: Context<'_>, email: &str, code: &str) -> anyhow::Result<Step> {
    let Context {
        state, app, client, ..
    } = cx;
    if too_many_tries(cx) {
        return refused("Too many attempts. Wait a minute and try again.");
    }
    let secret = &state.config.code_secret;
    let result = verify::check(
        &state.db,
        secret,
        &app.id,
        Purpose::VerifyEmail,
        email,
        code,
    )
    .await?;
    if !matches!(result, Checked::Ok(_)) {
        return refused(code_message(&result));
    }
    Ok(match verified_user(state, app, client, email).await? {
        Ok(user) => Step::Passed {
            user: Box::new(user),
            method: "email_verification",
        },
        Err(reason) => Step::Refused(reason),
    })
}

/// Send the address's code again, if one is due. Says nothing either way.
pub async fn resend_verification(cx: Context<'_>, email: &str) -> anyhow::Result<()> {
    let Context { state, app, .. } = cx;
    if !too_many_codes(cx, email)
        && let Ok(Some(user)) = users::by_email(&state.db, &app.id, email).await
        && !user.email_verified
        && !user.banned
    {
        send_code(cx, Purpose::VerifyEmail, email, true).await?;
    }
    Ok(())
}

/// Send a password reset code, if there's an account. Says nothing either way.
pub async fn forgot_password(cx: Context<'_>, email: &str) -> anyhow::Result<()> {
    let Context { state, app, .. } = cx;
    if !too_many_codes(cx, email)
        && let Ok(Some(user)) = users::by_email(&state.db, &app.id, email).await
        && !user.banned
    {
        send_code(cx, Purpose::ResetPassword, email, false).await?;
    }
    Ok(())
}

pub async fn reset_password(
    cx: Context<'_>,
    email: &str,
    code: &str,
    password: &str,
) -> anyhow::Result<Step> {
    let Context {
        state, app, client, ..
    } = cx;
    if too_many_tries(cx) {
        return refused("Too many attempts. Wait a minute and try again.");
    }
    // Check the password first, so a refused password does not use up the code.
    if let Some(reason) = password_refusal(cx, password).await {
        return refused(reason);
    }
    let secret = &state.config.code_secret;
    let result = verify::check(
        &state.db,
        secret,
        &app.id,
        Purpose::ResetPassword,
        email,
        code,
    )
    .await?;
    if !matches!(result, Checked::Ok(_)) {
        return refused(code_message(&result));
    }
    let Some(user) = users::by_email(&state.db, &app.id, email)
        .await?
        .filter(|user| !user.banned)
    else {
        return refused("This account can't sign in.");
    };
    let hash = crypto::hash_password(password.to_string()).await?;
    let mut tx = state.db.begin().await?;
    users::set_password(&mut tx, &app.id, &user.id, &hash).await?;
    users::mark_verified(&mut tx, &app.id, &user.id).await?;
    tx.commit().await?;
    sessions::revoke_all(&state.db, &app.id, &user.id, None).await?;
    audit::log(
        &state.db,
        &app.id,
        Some(&user.id),
        "password.reset",
        client,
        json!({}),
    )
    .await;
    Ok(Step::Passed {
        user: Box::new(user),
        method: "password_reset",
    })
}

// ------------------------------------------------------- other providers

/// Where someone a provider vouched for ends up.
pub enum Entered {
    In(Box<User>),
    /// The app lets people in a few at a time, and they're on its list now.
    Waiting,
    /// New here, and the provider gave no address we can trust.
    NeedsEmail(Box<Profile>),
    /// For them to read.
    Refused(String),
}

/// Let in someone a provider says this is. `email` is an address proved to be
/// theirs, by the provider or by a code we sent.
pub async fn enter(
    state: &State,
    app: &App,
    client: &Client,
    provider: &Provider,
    profile: &Profile,
    email: Option<String>,
) -> anyhow::Result<Entered> {
    let db = &state.db;
    let (kind, subject) = (provider.id(), profile.subject.as_str());
    if let Some(user) = users::by_provider(db, &app.id, kind, subject).await? {
        if user.banned {
            return Ok(Entered::Refused("This account can't sign in.".into()));
        }
        sqlx::query("UPDATE identities SET last_used_at = now() WHERE app_id = $1 AND kind = $2 AND provider_subject = $3")
            .bind(&app.id)
            .bind(kind)
            .bind(subject)
            .execute(db)
            .await?;
        return Ok(Entered::In(Box::new(user)));
    }
    let Some(email) = email else {
        return Ok(Entered::NeedsEmail(Box::new(Profile {
            subject: profile.subject.clone(),
            email: profile.email.clone(),
            email_verified: false,
            name: profile.name.clone(),
            image_url: profile.image_url.clone(),
        })));
    };
    let (user, action, data) = match users::by_email(db, &app.id, &email).await? {
        Some(user) if user.banned => {
            return Ok(Entered::Refused("This account can't sign in.".into()));
        }
        Some(user) => {
            // Same proved address: the same person. If the account was never
            // verified, its password may be someone else's, so it goes.
            if !user.email_verified {
                claim_unverified(state, app, &user.id).await?;
            }
            let mut tx = db.begin().await?;
            users::link_provider(&mut tx, &app.id, &user.id, kind, subject, Some(&email)).await?;
            tx.commit().await?;
            let data = json!({ "provider": kind, "automatic": true });
            (user, "identity.linked", data)
        }
        None => {
            if let Some(reason) = restrictions::refusal(db, app, &email).await? {
                // They've just proved who they are, so put them on the list.
                if app.settings.restrictions.mode == SignUpMode::Waitlist
                    && restrictions::blocked(&app.settings, &email).is_none()
                {
                    if invitations::ask(db, &app.id, &email).await? {
                        let data = json!({ "email": email });
                        audit::log(db, &app.id, None, "waitlist.joined", client, data).await;
                    }
                    return Ok(Entered::Waiting);
                }
                return Ok(Entered::Refused(reason.into()));
            }
            let (name, image) = (profile.name.as_deref(), profile.image_url.as_deref());
            let given = hooks::before_sign_up(state, app, client, kind, &email, name, None).await;
            let given = match given {
                Err(error) if hooks::stopped(&error).is_some() => {
                    return Ok(Entered::Refused(error.to_string()));
                }
                given => given?,
            };
            let mut tx = db.begin().await?;
            let user = users::create(&mut tx, &app.id, &email, true, name, image, &given).await?;
            users::link_provider(&mut tx, &app.id, &user.id, kind, subject, Some(&email)).await?;
            tx.commit().await?;
            (user, "user.created", json!({ "method": kind }))
        }
    };
    audit::log(db, &app.id, Some(&user.id), action, client, data).await;
    Ok(Entered::In(Box::new(user)))
}

/// Send a code to an address someone typed after signing in with a provider
/// that gave none. The answer never says whether it has an account already.
pub async fn send_provider_code(
    cx: Context<'_>,
    typed: &str,
) -> anyhow::Result<Result<String, String>> {
    let Context { app, .. } = cx;
    let Some(email) = normalize_email(typed) else {
        return Ok(Err("Enter a valid email address.".into()));
    };
    if too_many_codes(cx, &email) {
        return Ok(Err(
            "Too many codes requested. Wait a few minutes and try again.".into(),
        ));
    }
    if let Some(reason) = restrictions::blocked(&app.settings, &email) {
        return Ok(Err(reason.into()));
    }
    let purpose = Purpose::ProviderEmail;
    send_code(cx, purpose, &email, false).await?;
    Ok(Ok(email))
}

/// What's wrong with a code from `send_provider_code`, for them to read.
pub async fn check_provider_code(
    cx: Context<'_>,
    email: &str,
    code: &str,
) -> anyhow::Result<Option<&'static str>> {
    if too_many_tries(cx) {
        return Ok(Some("Too many attempts. Wait a minute and try again."));
    }
    let Context { state, app, .. } = cx;
    let secret = &state.config.code_secret;
    let purpose = Purpose::ProviderEmail;
    let result = verify::check(&state.db, secret, &app.id, purpose, email, code).await?;
    Ok((!matches!(result, Checked::Ok(_))).then(|| code_message(&result)))
}

// ------------------------------------------------------------ the second step

/// What a half-finished sign-in is waiting for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stage {
    /// The first factor was right: their second.
    Second,
    /// Everything was right: the app's terms.
    Terms,
    /// A guest who left for a provider's page: whoever they come back as.
    Guest,
    /// A link or code the app's own server made: whoever opens it.
    Token,
    /// Someone connecting a provider from inside the app.
    Connect,
    /// Back from a provider: the app that sent them, with its own proof.
    Arrived,
    /// The first factor was right, and the app wants a second set up.
    SetUp,
}

impl Stage {
    fn as_str(self) -> &'static str {
        match self {
            Self::Second => "second",
            Self::Terms => "terms",
            Self::Guest => "guest",
            Self::Token => "token",
            Self::Connect => "connect",
            Self::Arrived => "arrived",
            Self::SetUp => "set_up",
        }
    }
}

/// What the tokens our customers' servers make start with.
pub const SIGN_IN_TOKEN: &str = "sit_";

/// Keep a sign-in that isn't finished, and return the token that picks it up
/// again. One kept at one stage is no good at another.
pub async fn hold(
    state: &State,
    app: &App,
    stage: Stage,
    held: &Held,
    minutes: i32,
) -> sqlx::Result<String> {
    let start = if stage == Stage::Token {
        SIGN_IN_TOKEN
    } else {
        ""
    };
    let token = format!("{start}{}", crypto::random_token(32));
    sqlx::query(
        "INSERT INTO pending_sign_ins (token_hash, app_id, user_id, method, return_to, second, stage, expires_at, actor, actor_minutes) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, now() + make_interval(mins => $8), $9, $10)",
    )
    .bind(crypto::sha256(token.as_bytes()))
    .bind(&app.id)
    .bind(&held.user_id)
    .bind(&held.method)
    .bind(&held.return_to)
    .bind(&held.second)
    .bind(stage.as_str())
    .bind(minutes)
    .bind(&held.actor)
    .bind(held.actor_minutes)
    .execute(&state.db)
    .await?;
    Ok(token)
}

/// A half-finished sign-in.
#[derive(Default, sqlx::FromRow)]
pub struct Held {
    pub user_id: String,
    pub method: String,
    pub return_to: String,
    /// The second step they've passed already.
    pub second: Option<String>,
    /// Set when it's for one of the app's own people to act as this user.
    pub actor: Option<String>,
    pub actor_minutes: Option<i32>,
}

impl Held {
    pub fn acting(&self) -> Option<Acting<'_>> {
        Some(Acting {
            actor: self.actor.as_deref()?,
            minutes: self.actor_minutes?,
        })
    }
}

pub async fn held(
    state: &State,
    app: &App,
    stage: Stage,
    token: &str,
) -> sqlx::Result<Option<Held>> {
    sqlx::query_as(
        "SELECT user_id, method, return_to, second, actor, actor_minutes FROM pending_sign_ins \
         WHERE token_hash = $1 AND app_id = $2 AND stage = $3 AND expires_at > now()",
    )
    .bind(crypto::sha256(token.as_bytes()))
    .bind(&app.id)
    .bind(stage.as_str())
    .fetch_optional(&state.db)
    .await
}

/// Take a half-finished sign-in, which nobody can then take again.
pub async fn spend(
    state: &State,
    app: &App,
    stage: Stage,
    token: &str,
) -> sqlx::Result<Option<Held>> {
    sqlx::query_as(
        "DELETE FROM pending_sign_ins WHERE token_hash = $1 AND app_id = $2 AND stage = $3 AND expires_at > now() \
         RETURNING user_id, method, return_to, second, actor, actor_minutes",
    )
    .bind(crypto::sha256(token.as_bytes()))
    .bind(&app.id)
    .bind(stage.as_str())
    .fetch_optional(&state.db)
    .await
}

pub enum SecondStep {
    Passed {
        user: Box<User>,
        held: Held,
        second: &'static str,
    },
    /// Took too long, or was finished already.
    Expired,
    Refused(&'static str),
}

/// Check the second factor, and spend the half-finished sign-in.
pub async fn second_step(
    state: &State,
    app: &App,
    client: &Client,
    token: &str,
    code: &str,
    backup: bool,
) -> anyhow::Result<SecondStep> {
    if limited(state, format!("verify:ip:{}", client.key()), 30, MINUTE) {
        return Ok(SecondStep::Refused(
            "Too many attempts. Wait a minute and try again.",
        ));
    }
    let Some(held) = held(state, app, Stage::Second, token).await? else {
        return Ok(SecondStep::Expired);
    };
    let checked = second_factor::check(state, &app.id, &held.user_id, code, backup).await?;
    let second = match checked {
        second_factor::Checked::App => "authenticator",
        second_factor::Checked::Backup => "backup_code",
        second_factor::Checked::Wrong | second_factor::Checked::Locked => {
            let data = json!({ "method": "two_factor" });
            let user = Some(held.user_id.as_str());
            audit::log(&state.db, &app.id, user, "sign_in.failed", client, data).await;
            return Ok(SecondStep::Refused(match checked {
                second_factor::Checked::Locked => {
                    "Too many wrong codes. Wait 15 minutes and try again."
                }
                _ if backup => "That backup code is incorrect or already used.",
                _ => "That code is incorrect. Use the newest one in your app.",
            }));
        }
    };
    // Spent, so it makes one session at most.
    if spend(state, app, Stage::Second, token).await?.is_none() {
        return Ok(SecondStep::Expired);
    }
    let user = users::by_id(&state.db, &app.id, &held.user_id)
        .await?
        .filter(|user| !user.banned);
    Ok(match user {
        Some(user) => SecondStep::Passed {
            user: Box::new(user),
            held,
            second,
        },
        None => SecondStep::Expired,
    })
}

/// The secret for an authenticator app, for someone who has to set one up
/// before they get in. None when that sign-in is over.
pub async fn begin_set_up(
    state: &State,
    app: &App,
    token: &str,
) -> anyhow::Result<Option<(User, Vec<u8>)>> {
    let Some(held) = held(state, app, Stage::SetUp, token).await? else {
        return Ok(None);
    };
    let user = users::by_id(&state.db, &app.id, &held.user_id).await?;
    let Some(user) = user.filter(|user| !user.banned) else {
        return Ok(None);
    };
    let secret = second_factor::begin(state, &app.id, &user.id).await?;
    Ok(secret.map(|secret| (user, secret)))
}

pub enum SetUp {
    Done {
        user: Box<User>,
        held: Held,
        backup_codes: Vec<String>,
    },
    Expired,
    Refused(&'static str),
}

/// Turn two-factor on with a first code, and spend the half-finished sign-in.
pub async fn finish_set_up(
    state: &State,
    app: &App,
    client: &Client,
    token: &str,
    code: &str,
) -> anyhow::Result<SetUp> {
    if limited(state, format!("verify:ip:{}", client.key()), 30, MINUTE) {
        return Ok(SetUp::Refused(
            "Too many attempts. Wait a minute and try again.",
        ));
    }
    let Some(held) = held(state, app, Stage::SetUp, token).await? else {
        return Ok(SetUp::Expired);
    };
    if limited(state, format!("2fa:{}", held.user_id), 10, TEN_MINUTES) {
        return Ok(SetUp::Refused(
            "Too many attempts. Wait a few minutes and try again.",
        ));
    }
    let user = users::by_id(&state.db, &app.id, &held.user_id).await?;
    let Some(user) = user.filter(|user| !user.banned) else {
        return Ok(SetUp::Expired);
    };
    let confirmed = second_factor::confirm(state, &app.id, &user.id, code).await?;
    let Some(backup_codes) = confirmed else {
        return Ok(SetUp::Refused(
            "That code is incorrect. Use the newest one in your app.",
        ));
    };
    // Sessions from before never passed a second factor, so they end.
    sessions::revoke_all(&state.db, &app.id, &user.id, None).await?;
    let who = Some(user.id.as_str());
    audit::log(&state.db, &app.id, who, "two_factor.on", client, json!({})).await;
    let what = "Two-factor was turned on";
    tell(state, app, &user, "Two-factor is on", what).await;
    if spend(state, app, Stage::SetUp, token).await?.is_none() {
        return Ok(SetUp::Expired);
    }
    Ok(SetUp::Done {
        user: Box::new(user),
        held,
        backup_codes,
    })
}

/// Start a session; returns it with the token of the hosted pages' cookie.
pub async fn start_session(
    state: &State,
    app: &App,
    client: &Client,
    signed_in: SignedIn<'_>,
) -> sqlx::Result<(Session, String)> {
    let SignedIn {
        user,
        method,
        second,
        two_factor,
        acting,
    } = signed_in;
    if let Some(Acting { actor, .. }) = acting {
        let made = sessions::create(&state.db, app, &user.id, client, two_factor, acting).await?;
        let data = json!({ "actor": actor, "session_id": made.0.id });
        let who = Some(user.id.as_str());
        audit::log(&state.db, &app.id, who, "user.acted_as", client, data).await;
        return Ok(made);
    }
    if let Some(id) = email_domains::join_on_sign_in(&state.db, app, &user.id).await? {
        let data = json!({ "organization_id": id, "by": "email_domain" });
        let who = Some(user.id.as_str());
        audit::log(&state.db, &app.id, who, "organization.joined", client, data).await;
    }
    let made = sessions::create(&state.db, app, &user.id, client, two_factor, None).await?;
    let mut data = json!({ "method": method, "session_id": made.0.id });
    if let Some(second) = second {
        data["second"] = json!(second);
    }
    audit::log(
        &state.db,
        &app.id,
        Some(&user.id),
        "session.created",
        client,
        data,
    )
    .await;
    Ok(made)
}

// ---------------------------------------------------------------- parts

/// Email a proof of address: a code and, where the app wants one and this
/// browser can be known again, a link.
async fn send_code(
    cx: Context<'_>,
    purpose: Purpose,
    email: &str,
    linked: bool,
) -> anyhow::Result<()> {
    let Context {
        state,
        app,
        browser,
        return_to,
        ..
    } = cx;
    let links = linked && app.settings.methods.email_link && !browser.is_empty();
    let methods = &app.settings.methods;
    let started = verify::start(
        &state.db,
        &state.config.code_secret,
        Ask {
            app_id: &app.id,
            purpose,
            target: email,
            link_for: links.then_some(browser),
            data: json!({ "return_to": return_to }),
            fixed: app.is_test_address(email).then_some(verify::TEST_CODE),
        },
    )
    .await?;
    let Started::Sent { code, link } = started else {
        return Ok(());
    };
    let message = match link {
        Some(token) => {
            let verifies = purpose == Purpose::VerifyEmail;
            email::link(
                app.display_name(),
                verifies,
                email::Link {
                    url: link_url(app, &state.config, &token, cx.in_app.then_some(return_to)),
                    color: app.brand_color().into(),
                    ink: app.brand_ink().into(),
                },
                (verifies || methods.email_code).then_some(code.as_str()),
            )
        }
        None => email::code(app.display_name(), purpose.as_str(), &code),
    };
    email::send(state, app, email, &message).await
}

/// Where a link that signs someone in leads: the app's own page when it was
/// asked for there and we know where that is, to go on to `path` afterwards.
pub fn link_url(app: &App, config: &Config, token: &str, path: Option<&str>) -> String {
    let mut params = vec![("link", token)];
    params.extend(path.filter(|path| *path != "/").map(|to| ("return_to", to)));
    path.and_then(|_| app.settings.pages.sign_in(&params))
        .unwrap_or_else(|| format!("{}/sign-in/link?token={token}", app.origin(config)))
}

/// How a passkey sign-in is recorded.
pub const PASSKEY: &str = "passkey";

/// What their browser needs to ask for a passkey of this site's.
pub async fn ask_passkey(
    cx: Context<'_>,
    site: &Site,
) -> anyhow::Result<Result<passkeys::Started, &'static str>> {
    if !cx.app.settings.methods.passkey {
        return Ok(Err(passkeys::OFF));
    }
    let network = format!("passkey:ip:{}", cx.client.key());
    if limited(cx.state, network, 60, MINUTE) {
        return Ok(Err("Too many attempts. Wait a minute and try again."));
    }
    Ok(Ok(passkeys::start_sign_in(cx.state, cx.app, site).await?))
}

/// Who the passkey says they are.
pub async fn check_passkey(
    cx: Context<'_>,
    site: &Site,
    token: &str,
    answer: &Answer,
) -> anyhow::Result<Result<User, &'static str>> {
    let Context { state, app, .. } = cx;
    if !app.settings.methods.passkey {
        return Ok(Err(passkeys::OFF));
    }
    if too_many_tries(cx) {
        return Ok(Err("Too many attempts. Wait a minute and try again."));
    }
    let user = match passkeys::finish_sign_in(state, app, site, token, answer).await? {
        Some(user_id) => users::by_id(&state.db, &app.id, &user_id).await?,
        None => None,
    };
    let Some(user) = user else {
        let data = json!({ "method": PASSKEY });
        audit::log(&state.db, &app.id, None, "sign_in.failed", cx.client, data).await;
        return Ok(Err("That passkey isn't recognised. Sign in another way."));
    };
    if user.banned {
        return Ok(Err("This account can't sign in."));
    }
    Ok(Ok(user))
}

/// How someone got in.
pub struct SignedIn<'a> {
    pub user: &'a User,
    pub method: &'a str,
    /// The second step they passed, if they were asked for one.
    pub second: Option<&'a str>,
    /// True after a second step, or a passkey, which is two factors at once.
    pub two_factor: bool,
    /// Not them at all, but one of the app's own people.
    pub acting: Option<Acting<'a>>,
}

/// One of the app's own people, using the app as someone else.
#[derive(Clone, Copy)]
pub struct Acting<'a> {
    pub actor: &'a str,
    /// How long for, whatever they do.
    pub minutes: i32,
}

impl<'a> SignedIn<'a> {
    pub fn by_passkey(user: &'a User) -> Self {
        Self {
            user,
            method: PASSKEY,
            second: None,
            two_factor: true,
            acting: None,
        }
    }
}

pub fn code_message(result: &Checked) -> &'static str {
    match result {
        Checked::Wrong => "That code is incorrect. Check it and try again.",
        _ => "That code has expired or been used too many times. Send a new one.",
    }
}

/// The account for an address someone has just proved is theirs, made on the
/// spot for a new one. The inner error is for them to read.
pub async fn user_for_email(
    state: &State,
    app: &App,
    client: &Client,
    email: &str,
    method: &str,
) -> anyhow::Result<Result<User, String>> {
    if let Some(user) = users::by_email(&state.db, &app.id, email).await? {
        if user.banned {
            return Ok(Err("This account can't sign in.".into()));
        }
        if !user.email_verified {
            claim_unverified(state, app, &user.id).await?;
        }
        return Ok(Ok(user));
    }
    if let Some(reason) = restrictions::refusal(&state.db, app, email).await? {
        return Ok(Err(reason.into()));
    }
    let given = hooks::before_sign_up(state, app, client, method, email, None, None).await;
    let given = match given {
        Err(error) if hooks::stopped(&error).is_some() => return Ok(Err(error.to_string())),
        given => given?,
    };
    let new = NewUser {
        given,
        ..Default::default()
    };
    let user = create_user(state, app, email, new).await?;
    audit::log(
        &state.db,
        &app.id,
        Some(&user.id),
        "user.created",
        client,
        json!({ "method": method }),
    )
    .await;
    Ok(Ok(user))
}

/// Mark an address verified, now its code or link has been used.
pub async fn verified_user(
    state: &State,
    app: &App,
    client: &Client,
    email: &str,
) -> anyhow::Result<Result<User, String>> {
    let Some(user) = users::by_email(&state.db, &app.id, email)
        .await?
        .filter(|user| !user.banned)
    else {
        return Ok(Err("This account can't sign in.".into()));
    };
    mark_verified(state, app, &user.id).await?;
    audit::log(
        &state.db,
        &app.id,
        Some(&user.id),
        "email.verified",
        client,
        json!({}),
    )
    .await;
    Ok(Ok(user))
}

/// Someone just proved they own an address whose account was never verified.
/// Whatever was set up before that proof (a password, passkeys, two-factor,
/// sessions) may belong to someone else who typed the address, so it goes.
pub async fn claim_unverified(state: &State, app: &App, user_id: &str) -> anyhow::Result<()> {
    let mut tx = state.db.begin().await?;
    sqlx::query("DELETE FROM identities WHERE app_id = $1 AND user_id = $2 AND kind = 'password'")
        .bind(&app.id)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM passkeys WHERE app_id = $1 AND user_id = $2")
        .bind(&app.id)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    second_factor::turn_off(&mut tx, &app.id, user_id).await?;
    users::mark_verified(&mut tx, &app.id, user_id).await?;
    tx.commit().await?;
    sessions::revoke_all(&state.db, &app.id, user_id, None).await?;
    Ok(())
}

async fn mark_verified(state: &State, app: &App, user_id: &str) -> anyhow::Result<()> {
    let mut tx = state.db.begin().await?;
    users::mark_verified(&mut tx, &app.id, user_id).await?;
    tx.commit().await?;
    Ok(())
}

/// What someone gave when signing up. The default is an address they proved
/// with an emailed code or link, and nothing else.
struct NewUser<'a> {
    verified: bool,
    name: Option<&'a str>,
    username: Option<&'a str>,
    password_hash: Option<&'a str>,
    accepts_terms: bool,
    /// By the app's own server.
    given: Given,
}

impl Default for NewUser<'_> {
    fn default() -> Self {
        Self {
            verified: true,
            name: None,
            username: None,
            password_hash: None,
            accepts_terms: false,
            given: Given::default(),
        }
    }
}

async fn create_user(
    state: &State,
    app: &App,
    email: &str,
    new: NewUser<'_>,
) -> anyhow::Result<User> {
    let mut tx = state.db.begin().await?;
    let mut user = users::create(
        &mut tx,
        &app.id,
        email,
        new.verified,
        new.name,
        None,
        &new.given,
    )
    .await?;
    if let Some(username) = new.username {
        sqlx::query("UPDATE users SET username = $2 WHERE id = $1")
            .bind(&user.id)
            .bind(username)
            .execute(&mut *tx)
            .await?;
        user.username = Some(username.to_string());
    }
    if let Some(hash) = new.password_hash {
        users::set_password(&mut tx, &app.id, &user.id, hash).await?;
    }
    if new.accepts_terms {
        users::accept_terms(&mut *tx, &user.id).await?;
        user.legal_accepted_at = Some(chrono::Utc::now());
    }
    tx.commit().await?;
    Ok(user)
}
