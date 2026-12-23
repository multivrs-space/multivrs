//! The account page as an API, for `<UserProfile />` inside the app itself.
//! Called from the browser with the person's own access token; anything that
//! changes how they sign in asks for more than that.

use axum::extract::{FromRequestParts, Path};
use axum::http::request::Parts;
use axum::http::{Method, header};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};

use super::hosted::tidy_name;
use super::oidc::bearer;
use super::social;
use crate::account::{NOT_THEM, Person, Refused};
use crate::apps::{self, App, TwoFactor};
use crate::error::{ApiError, ApiResult};
use crate::passkeys::{NewCredential, Site};
use crate::providers::Provider;
use crate::sessions::{self, Session};
use crate::steps::{self, Held, Stage};
use crate::users::{self, User, WayIn, normalize_email};
use crate::{Client, HostApp, State, crypto, passkeys, second_factor, views};

pub fn router() -> Router<State> {
    Router::new()
        .route("/v1/me", get(me))
        .route("/v1/me/profile", post(profile))
        .route("/v1/me/username", post(username))
        .route("/v1/me/password", post(password))
        .route("/v1/me/email", post(email))
        .route("/v1/me/email/resend", post(email_resend))
        .route("/v1/me/email/verify", post(email_verify))
        .route("/v1/me/connect", post(connect))
        .route("/v1/me/connect/finish", post(finish_connect))
        .route("/v1/me/identities/{id}/remove", post(remove_identity))
        .route("/v1/me/passkeys/start", post(start_passkey))
        .route("/v1/me/passkeys/finish", post(finish_passkey))
        .route("/v1/me/passkeys/{id}/remove", post(remove_passkey))
        .route("/v1/me/sessions/{id}/end", post(end_session))
        .route("/v1/me/sessions/end-others", post(end_others))
        .route("/v1/me/two-factor/start", post(two_factor_start))
        .route("/v1/me/two-factor/confirm", post(two_factor_confirm))
        .route("/v1/me/two-factor/codes", post(two_factor_codes))
        .route("/v1/me/two-factor/off", post(two_factor_off))
        .route("/v1/me/delete", post(delete))
}

/// The person whose access token came with the request.
pub(super) struct Me {
    pub state: State,
    pub app: App,
    pub client: Client,
    pub session: Session,
    pub user: User,
    /// The site the page asking is on.
    origin: Option<String>,
}

impl FromRequestParts<State> for Me {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &State) -> Result<Self, ApiError> {
        let HostApp(app) = HostApp::from_request_parts(parts, state)
            .await
            .map_err(|_| ApiError::NotFound)?;
        let Ok(client) = Client::from_request_parts(parts, state).await;
        let (session, user) = bearer(state, &app, &parts.headers).await?;
        // Someone acting as them looks around, and changes nothing of theirs.
        if session.actor.is_some()
            && parts.method != Method::GET
            && parts.uri.path() != "/v1/me/organizations/switch"
        {
            return Err(ApiError::BadRequest("acting", NOT_THEM.into()));
        }
        if user.guest {
            return Err(ApiError::BadRequest(
                "guest",
                "Create an account first.".into(),
            ));
        }
        Ok(Self {
            state: state.clone(),
            app,
            client,
            session,
            user,
            origin: parts
                .headers
                .get(header::ORIGIN)
                .and_then(|value| value.to_str().ok())
                .map(str::to_string),
        })
    }
}

impl Me {
    fn person(&self) -> Person<'_> {
        Person {
            state: &self.state,
            app: &self.app,
            client: &self.client,
            session: &self.session,
            user: &self.user,
        }
    }

    fn site(&self) -> ApiResult<Site> {
        self.origin
            .as_deref()
            .and_then(|origin| Site::of(&self.app, origin))
            .ok_or_else(|| ApiError::BadRequest("wrong_address", passkeys::NOT_HERE.into()))
    }
}

type Answer = ApiResult<Json<Value>>;

fn done(result: Result<(), Refused>) -> Answer {
    result?;
    Ok(Json(json!({ "ok": true })))
}

async fn me(me: Me) -> Answer {
    let (db, app, user) = (&me.state.db, &me.app, &me.user);
    let methods = &app.settings.methods;
    let (identities, devices, passkeys, two_factor) = tokio::try_join!(
        users::identities(db, &app.id, &user.id),
        sessions::list_for_user(db, &app.id, &user.id),
        passkeys::list(db, &app.id, &user.id),
        second_factor::status(db, &app.id, &user.id),
    )?;
    let has_password = methods.password && identities.iter().any(|way| way.kind == "password");
    let connected: Vec<Value> = identities
        .iter()
        .filter(|way| way.kind != "password")
        .map(|way| {
            let label = Provider::find(&app.settings, &way.kind)
                .map_or_else(|| way.kind.clone(), |provider| provider.label().into());
            json!({ "id": way.id, "provider": way.kind, "label": label, "email": way.email })
        })
        .collect();
    let providers: Vec<Value> = Provider::on(&app.settings)
        .iter()
        .map(Provider::describe)
        .collect();
    let devices: Vec<Value> = devices
        .iter()
        .map(|session| {
            let device = views::device(session.user_agent.as_deref());
            json!({
                "id": session.id,
                "device": device.name,
                "mobile": device.mobile,
                "ip": session.ip,
                "last_active_at": session.last_active_at,
                "current": session.id == me.session.id,
                "support": session.actor.is_some(),
            })
        })
        .collect();
    let passkeys: Vec<Value> = passkeys
        .iter()
        .map(|key| json!({ "id": key.id, "name": key.name, "created_at": key.created_at }))
        .collect();
    let two_factor = match (app.settings.two_factor, two_factor) {
        (TwoFactor::Off, None) => Value::Null,
        (mode, status) => json!({
            "on": status.is_some(),
            "codes_left": status.map(|status| status.codes_left),
            "required": mode == TwoFactor::Required,
        }),
    };
    Ok(Json(json!({
        "user": {
            "id": user.id,
            "email": user.email,
            "email_verified": user.email_verified,
            "username": user.username,
            "name": user.name,
            "image_url": user.image_url,
            "created_at": user.created_at,
        },
        "username": methods.username,
        // Null where the app has passwords off.
        "password": methods.password.then_some(json!({
            "set": has_password,
            "min_length": app.settings.password.min_length.max(8),
        })),
        // What a change to how they sign in will ask for.
        "proof": match (me.session.is_recent(), has_password) {
            (true, _) => "none",
            (false, true) => "password",
            (false, false) => "sign_in",
        },
        "connected": connected,
        "providers": providers,
        "passkeys": methods.passkey.then_some(passkeys),
        "two_factor": two_factor,
        "sessions": devices,
    })))
}

// ---------------------------------------------------------------- changes

/// A missing field stays as it is; an empty one is cleared.
#[derive(Deserialize)]
struct ProfileBody {
    name: Option<String>,
    image_url: Option<String>,
}

async fn profile(me: Me, Json(body): Json<ProfileBody>) -> Answer {
    let name = match &body.name {
        Some(name) => tidy_name(Some(name)),
        None => me.user.name.clone(),
    };
    let image = body.image_url.or_else(|| me.user.image_url.clone());
    done(
        me.person()
            .set_profile(name.as_deref(), image.as_deref())
            .await,
    )
}

#[derive(Deserialize)]
struct UsernameBody {
    username: String,
}

async fn username(me: Me, Json(body): Json<UsernameBody>) -> Answer {
    done(me.person().set_username(&body.username).await)
}

#[derive(Deserialize)]
struct PasswordBody {
    current_password: Option<String>,
    new_password: String,
}

async fn password(me: Me, Json(body): Json<PasswordBody>) -> Answer {
    let current = body.current_password.as_deref();
    done(me.person().set_password(current, &body.new_password).await)
}

#[derive(Deserialize)]
struct EmailBody {
    email: String,
    current_password: Option<String>,
}

async fn email(me: Me, Json(body): Json<EmailBody>) -> Answer {
    let password = body.current_password.as_deref();
    let email = me.person().ask_email(&body.email, password).await?;
    Ok(Json(json!({ "email": email })))
}

fn address(typed: &str) -> ApiResult<String> {
    normalize_email(typed)
        .ok_or_else(|| ApiError::BadRequest("invalid_email", "Enter a valid email address.".into()))
}

async fn email_resend(me: Me, Json(body): Json<EmailBody>) -> Answer {
    if me.person().resend_email(&address(&body.email)?).await? {
        return done(Ok(()));
    }
    done(Err(Refused::Because(
        "Start the email change again.".into(),
    )))
}

#[derive(Deserialize)]
struct CodeBody {
    #[serde(default)]
    email: String,
    code: String,
}

async fn email_verify(me: Me, Json(body): Json<CodeBody>) -> Answer {
    let email = address(&body.email)?;
    done(me.person().confirm_email(&email, &body.code).await)
}

#[derive(Deserialize)]
struct ProofBody {
    current_password: Option<String>,
}

#[derive(Deserialize)]
struct ConnectBody {
    provider: String,
    /// The page to come back to, on a site this app signs people in on.
    return_to: String,
    current_password: Option<String>,
    /// The page there finishes it, with `/connect/finish`.
    #[serde(default)]
    in_app: bool,
}

/// Connect another account: answers with where to send them. Nothing is
/// connected until they come back to an app they're signed in to or, for apps
/// that can't do that, until a page has said whose account it's for.
async fn connect(me: Me, Json(body): Json<ConnectBody>) -> Answer {
    let bad = |message: &str| ApiError::BadRequest("invalid_request", message.into());
    let provider = Provider::usable(&me.app, &body.provider)
        .ok_or_else(|| bad("That sign-in method is not turned on for this app."))?;
    if !apps::browser_origin_allowed(&me.app, &body.return_to) {
        return Err(bad("That return address isn't on one of this app's sites."));
    }
    me.person()
        .prove(
            body.current_password.as_deref(),
            "Sign in again to connect another account.",
        )
        .await?;
    let held = Held {
        user_id: me.user.id.clone(),
        method: provider.id().into(),
        return_to: body.return_to,
        second: body.in_app.then(|| social::IN_APP.into()),
        ..Default::default()
    };
    let token = steps::hold(&me.state, &me.app, Stage::Connect, &held, 10).await?;
    let origin = me.app.origin(&me.state.config);
    Ok(Json(json!({
        "url": format!("{origin}/account/connect?token={token}"),
    })))
}

#[derive(Deserialize)]
struct FinishConnect {
    token: String,
}

/// Back from the provider. Only the person who asked can finish: a link from
/// a stranger brings someone else here, and connects nothing.
async fn finish_connect(me: Me, Json(body): Json<FinishConnect>) -> Answer {
    let bad = |message: String| ApiError::BadRequest("refused", message);
    let found: Option<social::Pending> = sqlx::query_as(
        "DELETE FROM pending_profiles WHERE token_hash = $1 AND app_id = $2 AND stage = 'connect' \
         AND user_id = $3 AND expires_at > now() \
         RETURNING provider, subject, email, name, image_url, return_to",
    )
    .bind(crypto::sha256(body.token.as_bytes()))
    .bind(&me.app.id)
    .bind(&me.user.id)
    .fetch_optional(&me.state.db)
    .await?;
    let again = "It took too long or was already used. Try connecting it again.";
    let found = found.ok_or_else(|| bad(again.into()))?;
    let provider = Provider::usable(&me.app, &found.provider).ok_or_else(|| bad(again.into()))?;
    let profile = found.profile(None);
    let (state, app, client) = (&me.state, &me.app, &me.client);
    let notice = social::attach(state, app, client, &provider, &profile, &me.user.id)
        .await?
        .map_err(bad)?;
    Ok(Json(json!({ "notice": notice })))
}

async fn remove_identity(me: Me, Path(id): Path<String>) -> Answer {
    done(me.person().remove_way_in(WayIn::Identity, &id).await)
}

async fn start_passkey(me: Me, Json(body): Json<ProofBody>) -> Answer {
    let password = body.current_password.as_deref();
    let started = me.person().start_passkey(&me.site()?, password).await?;
    Ok(Json(json!(started)))
}

#[derive(Deserialize)]
struct NewPasskey {
    token: String,
    credential: NewCredential,
}

async fn finish_passkey(me: Me, Json(body): Json<NewPasskey>) -> Answer {
    let site = me.site()?;
    done(
        me.person()
            .finish_passkey(&site, &body.token, &body.credential)
            .await,
    )
}

async fn remove_passkey(me: Me, Path(id): Path<String>) -> Answer {
    done(me.person().remove_way_in(WayIn::Passkey, &id).await)
}

async fn end_session(me: Me, Path(id): Path<String>) -> Answer {
    done(me.person().end_session(&id).await)
}

async fn end_others(me: Me) -> Answer {
    done(me.person().end_other_sessions().await)
}

async fn two_factor_start(me: Me, Json(body): Json<ProofBody>) -> Answer {
    let person = me.person();
    let again = "Sign in again to set up two-factor.";
    person
        .prove(body.current_password.as_deref(), again)
        .await?;
    let secret = person.begin_two_factor().await?;
    let account = me.user.email.as_deref().unwrap_or(&me.user.id);
    let url = second_factor::otpauth_url(me.app.display_name(), account, &secret);
    Ok(Json(json!({
        "secret": second_factor::base32(&secret),
        "qr_svg": views::qr_svg(&url),
        "url": url,
    })))
}

async fn two_factor_confirm(me: Me, Json(body): Json<CodeBody>) -> Answer {
    let codes = me.person().confirm_two_factor(&body.code).await?;
    Ok(Json(json!({ "backup_codes": codes })))
}

async fn two_factor_codes(me: Me, Json(body): Json<ProofBody>) -> Answer {
    let password = body.current_password.as_deref();
    let codes = me.person().new_backup_codes(password).await?;
    Ok(Json(json!({ "backup_codes": codes })))
}

async fn two_factor_off(me: Me, Json(body): Json<ProofBody>) -> Answer {
    let password = body.current_password.as_deref();
    done(me.person().two_factor_off(password).await)
}

#[derive(Deserialize)]
struct DeleteBody {
    confirm: String,
    current_password: Option<String>,
}

async fn delete(me: Me, Json(body): Json<DeleteBody>) -> Answer {
    let person = me.person();
    let again = "Sign in again to delete your account.";
    person
        .prove(body.current_password.as_deref(), again)
        .await?;
    done(person.delete(&body.confirm).await)
}
