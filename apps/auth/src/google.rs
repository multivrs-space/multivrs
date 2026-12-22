//! Google's own "Continue as Pat" prompt, shown on the app's pages. Google
//! hands the page a signed token; this checks it really is from Google, for
//! this app, and new.

use std::time::{Duration, Instant};

use anyhow::{Context, bail};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::Utc;
use ring::signature::{RSA_PKCS1_2048_8192_SHA256, RsaPublicKeyComponents};
use serde_json::{Value, json};
use tokio::sync::Mutex;

use crate::State;
use crate::providers::Profile;

const KEYS_URL: &str = "https://www.googleapis.com/oauth2/v3/certs";
/// Google changes its keys every few days and publishes them well before.
const KEEP_KEYS: Duration = Duration::from_secs(3600);

/// Google's public keys, kept for a while.
#[derive(Default)]
pub struct Keys(Mutex<Option<(Instant, Value)>>);

async fn key(state: &State, kid: &str) -> anyhow::Result<Value> {
    let find = |keys: &Value| {
        keys["keys"]
            .as_array()
            .and_then(|keys| keys.iter().find(|key| key["kid"] == kid))
            .cloned()
    };
    let mut kept = state.google_keys.0.lock().await;
    if let Some((at, keys)) = kept.as_ref() {
        match find(keys) {
            Some(key) if at.elapsed() < KEEP_KEYS => return Ok(key),
            // One nobody knows: made up, or brand new. Not worth asking twice a minute.
            None if at.elapsed() < Duration::from_secs(30) => bail!("unknown Google key"),
            _ => {}
        }
    }
    let url = match &state.config.test_providers {
        Some(base) => format!("{base}/google/certs"),
        None => KEYS_URL.to_string(),
    };
    let keys: Value = state
        .http
        .get(url)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let found = find(&keys);
    *kept = Some((Instant::now(), keys));
    found.context("unknown Google key")
}

/// Who a credential from Google's prompt says this is.
pub async fn check(state: &State, client_id: &str, credential: &str) -> anyhow::Result<Profile> {
    let mut parts = credential.split('.');
    let (Some(head), Some(body), Some(signature), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        bail!("malformed");
    };
    let part = |text: &str| -> anyhow::Result<Value> {
        Ok(serde_json::from_slice(&URL_SAFE_NO_PAD.decode(text)?)?)
    };
    let header = part(head)?;
    if header["alg"] != "RS256" {
        bail!("unexpected alg");
    }
    let key = key(state, header["kid"].as_str().context("no kid")?).await?;
    let number = |name: &str| -> anyhow::Result<Vec<u8>> {
        Ok(URL_SAFE_NO_PAD.decode(key[name].as_str().context("bad key")?)?)
    };
    let (n, e) = (number("n")?, number("e")?);
    RsaPublicKeyComponents { n: &n, e: &e }
        .verify(
            &RSA_PKCS1_2048_8192_SHA256,
            format!("{head}.{body}").as_bytes(),
            &URL_SAFE_NO_PAD.decode(signature)?,
        )
        .map_err(|_| anyhow::anyhow!("signature does not match"))?;
    let claims = part(body)?;
    let now = Utc::now().timestamp();
    let ours = matches!(
        claims["iss"].as_str(),
        Some("https://accounts.google.com" | "accounts.google.com")
    ) && claims["aud"] == json!(client_id)
        // Google's last an hour. The prompt has only just made this one.
        && claims["exp"].as_i64().is_some_and(|exp| exp > now)
        && claims["iat"].as_i64().is_some_and(|iat| iat > now - 600 && iat < now + 60);
    if !ours {
        bail!("not a new token for this app");
    }
    let text = |name: &str| claims[name].as_str().map(str::to_string);
    Ok(Profile {
        subject: text("sub").context("no sub")?,
        email: text("email"),
        email_verified: claims["email_verified"] == json!(true),
        name: text("name"),
        image_url: text("picture").filter(|url| url.starts_with("https://")),
    })
}
