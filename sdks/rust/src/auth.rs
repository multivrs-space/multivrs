use std::collections::HashMap;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use p256::EncodedPoint;
use p256::ecdsa::signature::Verifier;
use p256::ecdsa::{Signature, VerifyingKey};
use reqwest::Method;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use tokio::sync::Mutex;

use crate::Organizations;
use crate::error::{Error, Result};
use crate::link::{Link, answer, path};

const KEYS_LAST: Duration = Duration::from_secs(5 * 60);
/// After an unknown key, wait this long before asking for them again.
const COOLDOWN: Duration = Duration::from_secs(10);
const LEEWAY: f64 = 5.0;

/// Checks who is signed in, signs people in, and manages them.
pub struct Auth {
    link: Link,
    issuer: String,
    client_id: String,
    secret_key: Option<String>,
    keys: Mutex<Option<(Instant, HashMap<String, VerifyingKey>)>>,
}

/// What a token says.
#[derive(Clone, Debug, Deserialize)]
pub struct Claims {
    #[serde(rename = "sub")]
    pub user_id: String,
    #[serde(rename = "sid")]
    pub session_id: String,
    /// Where they're working now.
    #[serde(rename = "org")]
    pub organization: Option<ActiveOrganization>,
    /// Which of your own people it really is, while they're signed in as this user.
    #[serde(rename = "act")]
    pub actor: Option<Actor>,
    iss: String,
    aud: String,
    exp: f64,
    nbf: Option<f64>,
    /// Everything else, your own claims included.
    #[serde(flatten)]
    pub other: Map<String, Value>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Actor {
    #[serde(rename = "sub")]
    pub id: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ActiveOrganization {
    pub id: String,
    pub slug: String,
    pub role: String,
    #[serde(default)]
    pub permissions: Vec<String>,
    #[serde(default)]
    pub teams: Vec<String>,
}

/// What to ask of someone in the organization they're working in.
#[derive(Clone, Copy, Debug, Default)]
pub struct Needs<'a> {
    pub role: Option<&'a str>,
    pub permission: Option<&'a str>,
    pub team: Option<&'a str>,
}

impl Claims {
    /// Whether they may. Without an organization, never.
    pub fn allows(&self, needs: Needs<'_>) -> bool {
        let has = |all: &[String], one: &str| all.iter().any(|each| each == one);
        self.organization.as_ref().is_some_and(|org| {
            needs.role.is_none_or(|role| org.role == role)
                && needs
                    .permission
                    .is_none_or(|one| has(&org.permissions, one))
                && needs.team.is_none_or(|one| has(&org.teams, one))
        })
    }
}

/// Where to send someone to sign in.
#[derive(Clone, Debug)]
pub struct SignIn {
    pub url: String,
    /// Keep these two until the callback, in a cookie only your server reads.
    pub state: String,
    pub code_verifier: String,
}

/// What they see. The default is the usual page.
#[derive(Clone, Copy, Debug, Default)]
pub struct SignInOptions<'a> {
    pub sign_up: bool,
    pub force_login: bool,
    /// Come straight back, signed in or not, without showing them anything.
    pub silent: bool,
    /// Straight to this one, such as "google".
    pub provider: Option<&'a str>,
    pub language: Option<&'a str>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Tokens {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub id_token: Option<String>,
    /// Seconds.
    pub expires_in: u64,
}

fn random<const SIZE: usize>() -> String {
    URL_SAFE_NO_PAD.encode(rand::random::<[u8; SIZE]>())
}

impl Auth {
    pub(crate) fn new(
        link: Link,
        issuer: String,
        client_id: String,
        secret_key: Option<String>,
    ) -> Self {
        Self {
            link,
            issuer: issuer.trim_end_matches('/').to_owned(),
            client_id,
            secret_key,
            keys: Mutex::default(),
        }
    }

    pub fn users(&self) -> Users<'_> {
        Users(self)
    }

    pub fn organizations(&self) -> Organizations<'_> {
        Organizations(self)
    }

    /// Check an access token, with nothing sent anywhere.
    pub async fn verify(&self, token: &str) -> Result<Claims> {
        #[derive(Deserialize)]
        struct Header {
            alg: String,
            #[serde(default)]
            kid: String,
        }
        let malformed = || Error::token("Malformed token.");
        let (signed, signature) = token.rsplit_once('.').ok_or_else(malformed)?;
        let (head, body) = signed.split_once('.').ok_or_else(malformed)?;
        let decode = |part: &str| URL_SAFE_NO_PAD.decode(part).map_err(|_| malformed());
        let header: Header = serde_json::from_slice(&decode(head)?).map_err(|_| malformed())?;
        if header.alg != "ES256" || header.kid.is_empty() {
            return Err(Error::token("Unexpected token type."));
        }
        let signature = Signature::from_slice(&decode(signature)?).map_err(|_| malformed())?;
        let claims: Claims = serde_json::from_slice(&decode(body)?).map_err(|_| malformed())?;
        let key = self
            .key(&header.kid)
            .await?
            .ok_or_else(|| Error::token("Token was signed with an unknown key."))?;
        key.verify(signed.as_bytes(), &signature)
            .map_err(|_| Error::token("Token signature does not match."))?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(f64::MAX, |since| since.as_secs_f64());
        if claims.iss != self.issuer {
            return Err(Error::token("Token is from a different issuer."));
        }
        if claims.aud != self.client_id {
            return Err(Error::token("Token is for a different app."));
        }
        if claims.exp + LEEWAY <= now {
            return Err(Error::new(401, "token_expired", "Token has expired."));
        }
        if claims.nbf.is_some_and(|from| from - LEEWAY > now) {
            return Err(Error::token("Token is not valid yet."));
        }
        Ok(claims)
    }

    async fn key(&self, kid: &str) -> Result<Option<VerifyingKey>> {
        #[derive(Deserialize)]
        struct Keys {
            keys: Vec<Value>,
        }
        let mut kept = self.keys.lock().await;
        if let Some((at, keys)) = &*kept {
            let found = keys.get(kid);
            if at.elapsed() < KEYS_LAST && (found.is_some() || at.elapsed() < COOLDOWN) {
                return Ok(found.copied());
            }
        }
        let url = format!("{}/.well-known/jwks.json", self.issuer);
        let body: Keys = answer(self.link.request(Method::GET, &url)).await?;
        let read = |key: &Value| {
            if key["kty"] != "EC" || key["crv"] != "P-256" {
                return None;
            }
            let part = |name: &str| URL_SAFE_NO_PAD.decode(key[name].as_str()?).ok();
            let (x, y) = (part("x")?, part("y")?);
            if x.len() != 32 || y.len() != 32 {
                return None;
            }
            let point = EncodedPoint::from_affine_coordinates(x[..].into(), y[..].into(), false);
            let key_itself = VerifyingKey::from_encoded_point(&point).ok()?;
            Some((key["kid"].as_str()?.to_owned(), key_itself))
        };
        let keys: HashMap<_, _> = body.keys.iter().filter_map(read).collect();
        let found = keys.get(kid).copied();
        *kept = Some((Instant::now(), keys));
        Ok(found)
    }

    /// Who sent `Authorization: Bearer …`, or `None` if nobody is signed in.
    pub async fn from_header(&self, authorization: Option<&str>) -> Result<Option<Claims>> {
        let Some((scheme, token)) = authorization.and_then(|all| all.split_once(' ')) else {
            return Ok(None);
        };
        if !scheme.eq_ignore_ascii_case("bearer") {
            return Ok(None);
        }
        match self.verify(token.trim()).await {
            Ok(claims) => Ok(Some(claims)),
            Err(error) if error.status == 401 => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// Begin a sign-in that comes back to `redirect_uri`.
    pub fn sign_in(&self, redirect_uri: &str, options: SignInOptions<'_>) -> SignIn {
        let (state, code_verifier) = (random::<24>(), random::<48>());
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(&code_verifier));
        let mut query = url::form_urlencoded::Serializer::new(String::new());
        query.extend_pairs([
            ("response_type", "code"),
            ("client_id", &self.client_id),
            ("redirect_uri", redirect_uri),
            ("scope", "openid email profile"),
            ("state", &state),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
        ]);
        let prompt = match options {
            SignInOptions { silent: true, .. } => Some("none"),
            SignInOptions {
                force_login: true, ..
            } => Some("login"),
            _ => None,
        };
        let more = [
            ("screen_hint", options.sign_up.then_some("sign_up")),
            ("prompt", prompt),
            ("provider", options.provider),
            ("ui_locales", options.language),
        ];
        query.extend_pairs(
            more.iter()
                .filter_map(|(name, value)| Some((name, value.as_ref()?))),
        );
        let url = format!("{}/oauth/authorize?{}", self.issuer, query.finish());
        SignIn {
            url,
            state,
            code_verifier,
        }
    }

    /// Swap the code your callback got for tokens. Check `state` first.
    pub async fn exchange_code(
        &self,
        code: &str,
        code_verifier: &str,
        redirect_uri: &str,
    ) -> Result<Tokens> {
        self.oauth(
            "token",
            &[
                ("grant_type", "authorization_code"),
                ("code", code),
                ("code_verifier", code_verifier),
                ("redirect_uri", redirect_uri),
            ],
        )
        .await
    }

    /// New tokens for a session that's still live. The old refresh token stops working.
    pub async fn refresh(&self, refresh_token: &str) -> Result<Tokens> {
        let form = [
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token),
        ];
        self.oauth("token", &form).await
    }

    /// End the session everywhere.
    pub async fn sign_out(&self, refresh_token: &str) -> Result<()> {
        self.oauth::<Value>("revoke", &[("token", refresh_token)])
            .await?;
        Ok(())
    }

    /// Their name, email and picture, read with their own token.
    pub async fn profile(&self, access_token: &str) -> Result<Value> {
        let url = format!("{}/oauth/userinfo", self.issuer);
        answer(
            self.link
                .request(Method::GET, &url)
                .bearer_auth(access_token),
        )
        .await
    }

    /// Is this session still live? For when a minute-old token isn't fresh enough.
    pub async fn session(&self, id: &str) -> Result<Session> {
        self.call(Method::GET, &["sessions", id], &[], None).await
    }

    pub async fn revoke_session(&self, id: &str) -> Result<()> {
        self.call(Method::POST, &["sessions", id, "revoke"], &[], None)
            .await
    }

    async fn oauth<T: DeserializeOwned>(&self, name: &str, form: &[(&str, &str)]) -> Result<T> {
        let mut form = form.to_vec();
        form.push(("client_id", &self.client_id));
        let url = format!("{}/oauth/{name}", self.issuer);
        let mut request = self.link.request(Method::POST, &url).form(&form);
        if let Some(key) = &self.secret_key {
            request = request.basic_auth(&self.client_id, Some(key));
        }
        answer(request).await
    }

    pub(crate) async fn call<T: DeserializeOwned>(
        &self,
        method: Method,
        parts: &[&str],
        query: &[(&str, String)],
        body: Option<Value>,
    ) -> Result<T> {
        let key = self
            .secret_key
            .as_ref()
            .ok_or_else(|| Error::setting("MULTIVRS_AUTH_SECRET_KEY"))?;
        let url = format!("{}/v1/{}", self.issuer, path(parts));
        let mut request = self
            .link
            .request(method, &url)
            .query(query)
            .bearer_auth(key);
        if let Some(body) = body {
            request = request.json(&body);
        }
        answer(request).await
    }
}

/// One page, and how many there are in all.
#[derive(Clone, Debug, Deserialize)]
pub struct List<T> {
    pub data: Vec<T>,
    #[serde(default)]
    pub total: u64,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Page {
    pub limit: Option<u32>,
    pub offset: Option<u32>,
}

impl Page {
    pub(crate) fn query(self) -> Vec<(&'static str, String)> {
        [("limit", self.limit), ("offset", self.offset)]
            .into_iter()
            .filter_map(|(name, value)| Some((name, value?.to_string())))
            .collect()
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct User {
    pub id: String,
    pub external_id: Option<String>,
    pub email: Option<String>,
    pub username: Option<String>,
    pub name: Option<String>,
    pub image_url: Option<String>,
    #[serde(default)]
    pub banned: bool,
    #[serde(default)]
    pub guest: bool,
    #[serde(default)]
    pub public_metadata: Value,
    #[serde(default)]
    pub private_metadata: Value,
    #[serde(default)]
    pub unsafe_metadata: Value,
    pub created_at: Option<String>,
    /// Everything else Auth says about them.
    #[serde(flatten)]
    pub other: Map<String, Value>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Session {
    pub id: String,
    pub user_id: Option<String>,
    #[serde(flatten)]
    pub other: Map<String, Value>,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct UserFilter<'a> {
    pub page: Page,
    pub email: Option<&'a str>,
    pub external_id: Option<&'a str>,
}

/// A link that signs whoever opens it in, once.
#[derive(Clone, Debug, Deserialize)]
pub struct SignInLink {
    pub url: String,
    pub token: String,
}

#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct ActAs<'a> {
    /// Who is doing it: your own id or name for them.
    pub actor: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_minutes: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub return_to: Option<&'a str>,
}

/// Who was brought over, and who was left out and why.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Import {
    pub created: Vec<Imported>,
    pub skipped: Vec<SkippedPerson>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Imported {
    pub index: usize,
    pub id: String,
    pub external_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct SkippedPerson {
    pub index: usize,
    pub reason: String,
}

/// Your app's users. Needs the secret key.
pub struct Users<'a>(&'a Auth);

impl Users<'_> {
    pub async fn list(&self, filter: UserFilter<'_>) -> Result<List<User>> {
        let mut query = filter.page.query();
        query.extend(filter.email.map(|email| ("email", email.to_owned())));
        query.extend(filter.external_id.map(|id| ("external_id", id.to_owned())));
        self.0.call(Method::GET, &["users"], &query, None).await
    }

    pub async fn get(&self, id: &str) -> Result<User> {
        self.0.call(Method::GET, &["users", id], &[], None).await
    }

    /// Some of `name`, `username`, `image_url`, `external_id`,
    /// `public_metadata`, `private_metadata` and `unsafe_metadata`.
    pub async fn update(&self, id: &str, changes: Value) -> Result<User> {
        self.0
            .call(Method::PATCH, &["users", id], &[], Some(changes))
            .await
    }

    pub async fn delete(&self, id: &str) -> Result<()> {
        self.0.call(Method::DELETE, &["users", id], &[], None).await
    }

    /// The organizations they're in, with their `role` in each.
    pub async fn organizations(&self, id: &str) -> Result<Vec<Value>> {
        let list: List<Value> = self
            .0
            .call(Method::GET, &["users", id, "organizations"], &[], None)
            .await?;
        Ok(list.data)
    }

    pub async fn sessions(&self, id: &str) -> Result<Vec<Session>> {
        let list: List<Session> = self
            .0
            .call(Method::GET, &["users", id, "sessions"], &[], None)
            .await?;
        Ok(list.data)
    }

    /// A link that signs them in, once. Anyone who opens it is in.
    pub async fn create_sign_in_token(
        &self,
        id: &str,
        expires_in_minutes: Option<u32>,
        return_to: Option<&str>,
    ) -> Result<SignInLink> {
        let mut body = Map::new();
        body.extend(
            expires_in_minutes.map(|minutes| ("expires_in_minutes".into(), minutes.into())),
        );
        body.extend(return_to.map(|to| ("return_to".into(), to.into())));
        self.0
            .call(
                Method::POST,
                &["users", id, "sign-in-tokens"],
                &[],
                Some(body.into()),
            )
            .await
    }

    /// A link that signs one of your own people in as this user.
    pub async fn act_as(&self, id: &str, options: ActAs<'_>) -> Result<SignInLink> {
        self.0
            .call(
                Method::POST,
                &["users", id, "act-as"],
                &[],
                Some(json!(options)),
            )
            .await
    }

    /// Bring people over from another service, with their passwords. Any number.
    pub async fn import(&self, people: &[Value]) -> Result<Import> {
        let mut all = Import::default();
        for (slice, some) in people.chunks(100).enumerate() {
            let body = json!({ "users": some });
            let mut done: Import = self
                .0
                .call(Method::POST, &["users", "import"], &[], Some(body))
                .await?;
            done.created
                .iter_mut()
                .for_each(|one| one.index += slice * 100);
            done.skipped
                .iter_mut()
                .for_each(|one| one.index += slice * 100);
            all.created.append(&mut done.created);
            all.skipped.append(&mut done.skipped);
        }
        Ok(all)
    }
}
