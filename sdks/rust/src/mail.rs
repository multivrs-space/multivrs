use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use reqwest::Method;
use serde::{Deserialize, Serialize, Serializer};

use crate::error::Result;
use crate::link::{Link, answer};

/// Sends email.
#[derive(Clone)]
pub struct Mail {
    link: Link,
    url: String,
    key: String,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Email {
    pub from: String,
    pub to: Vec<String>,
    pub subject: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub html: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub cc: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub bcc: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub reply_to: Vec<String>,
    pub attachments: Vec<Attachment>,
    /// Such as `2026-12-31T09:00:00Z`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scheduled_at: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub filename: String,
    #[serde(serialize_with = "in_base64")]
    pub content: Vec<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_type: Option<String>,
}

fn in_base64<S: Serializer>(content: &[u8], to: S) -> std::result::Result<S::Ok, S::Error> {
    to.serialize_str(&STANDARD.encode(content))
}

#[derive(Clone, Debug, Deserialize)]
pub struct Sent {
    pub id: String,
    pub status: String,
}

impl Mail {
    pub(crate) fn new(link: Link, url: String, key: String) -> Self {
        Self { link, url, key }
    }

    pub async fn send(&self, email: &Email) -> Result<Sent> {
        #[derive(Deserialize)]
        struct Answer {
            data: Sent,
        }
        let url = format!("{}/api/v1/mail/send", self.url);
        let request = self
            .link
            .request(Method::POST, &url)
            .bearer_auth(&self.key)
            .json(email);
        Ok(answer::<Answer>(request).await?.data)
    }
}
