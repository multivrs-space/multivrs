use std::time::Duration;

use reqwest::{Method, RequestBuilder};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

use crate::error::{Error, Result};

#[derive(Clone)]
pub struct Link(reqwest::Client);

impl Link {
    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .unwrap_or_default();
        Self(client)
    }

    pub fn request(&self, method: Method, url: &str) -> RequestBuilder {
        self.0.request(method, url)
    }
}

/// What it says, or what was wrong as an error.
pub async fn answer<T: DeserializeOwned>(request: RequestBuilder) -> Result<T> {
    let response = request.send().await?;
    let status = response.status();
    let text = response.bytes().await?;
    if status.is_success() {
        let text: &[u8] = if text.is_empty() { b"null" } else { &text };
        return Ok(serde_json::from_slice(text)?);
    }
    Err(refusal(status.as_u16(), &text))
}

#[derive(Deserialize)]
struct Body {
    error: Option<Said>,
    error_description: Option<String>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Said {
    Code(String),
    Full {
        code: Option<String>,
        message: Option<String>,
        data: Option<Value>,
        #[serde(default)]
        details: Value,
    },
}

fn refusal(status: u16, text: &[u8]) -> Error {
    let mut error = Error::new(status, "unknown", format!("Multivrs answered {status}"));
    let Ok(body) = serde_json::from_slice::<Body>(text) else {
        return error;
    };
    match body.error {
        Some(Said::Code(code)) => {
            error.message = body.error_description.unwrap_or_else(|| code.clone());
            error.code = code;
        }
        Some(Said::Full {
            code,
            data,
            details,
            message,
        }) => {
            if let Some(message) = details[0]["message"]
                .as_str()
                .map(str::to_owned)
                .or(message)
            {
                error.message = message;
            }
            error.code = code.unwrap_or(error.code);
            error.data = data;
        }
        None => {}
    }
    error
}

/// Parts of a path, each safe whatever it holds.
pub fn path(parts: &[&str]) -> String {
    let mut url = url::Url::parse("http://x").expect("an address");
    url.path_segments_mut().expect("a path").extend(parts);
    url.path()[1..].to_owned()
}
