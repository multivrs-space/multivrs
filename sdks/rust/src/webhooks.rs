use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use hmac::{Hmac, Mac};
use serde::Deserialize;
use serde_json::Value;
use sha2::Sha256;

use crate::error::{Error, Result};

/// An older request could be someone sending it again.
const TOLERANCE: u64 = 5 * 60;

/// What happened, from a webhook.
#[derive(Clone, Debug, Deserialize)]
pub struct Event {
    /// The same on every try, so you can skip one you already handled.
    #[serde(default)]
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub timestamp: String,
    pub data: Value,
}

/// The event in a webhook, or in a question Auth asks before someone signs up
/// or in, once it's checked. `header` finds a header by its lowercase name, and
/// `body` is the request's own bytes.
pub fn verify_webhook<'h>(
    header: impl Fn(&str) -> Option<&'h str>,
    body: &[u8],
    secret: &str,
) -> Result<Event> {
    let id = check_signature(header, body, secret)?;
    let event: Event = serde_json::from_slice(body)?;
    Ok(Event { id, ..event })
}

/// Whether Multivrs sent this. Returns its id.
pub fn check_signature<'h>(
    header: impl Fn(&str) -> Option<&'h str>,
    body: &[u8],
    secret: &str,
) -> Result<String> {
    let wrong = |message: &str| Error::new(400, "invalid_webhook", message);
    let (Some(id), Some(at), Some(signatures)) = (
        header("webhook-id"),
        header("webhook-timestamp"),
        header("webhook-signature"),
    ) else {
        return Err(wrong("This request isn't a signed webhook"));
    };
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs());
    if at
        .parse::<u64>()
        .map_or(true, |at| at.abs_diff(now) > TOLERANCE)
    {
        return Err(wrong(
            "This webhook is too old, or this server's clock is wrong",
        ));
    }
    let secret = secret.trim();
    let key = STANDARD
        .decode(secret.strip_prefix("whsec_").unwrap_or(secret))
        .ok()
        .filter(|key| !key.is_empty())
        .ok_or_else(|| Error::new(0, "config", "The webhook's signing secret isn't valid"))?;
    let mut signer = Hmac::<Sha256>::new_from_slice(&key).expect("any length will do");
    signer.update(format!("{id}.{at}.").as_bytes());
    signer.update(body);
    // Several while a secret is being replaced; any one will do.
    signatures
        .split(' ')
        .filter_map(|one| STANDARD.decode(one.strip_prefix("v1,")?).ok())
        .any(|one| signer.clone().verify_slice(&one).is_ok())
        .then(|| id.to_owned())
        .ok_or_else(|| wrong("The webhook's signature doesn't match its secret"))
}
