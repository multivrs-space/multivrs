use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use hmac::{Hmac, Mac};
use reqwest::Method;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::Sha256;

use crate::error::{Error, Result};
use crate::link::{Link, answer};

/// Your project's files.
#[derive(Clone)]
pub struct Storage {
    link: Link,
    url: String,
    key: String,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Visibility {
    /// Opens for anyone with the address.
    #[default]
    Public,
    Private,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct File {
    pub pathname: String,
    pub size: u64,
    pub content_type: String,
    pub visibility: Visibility,
    pub updated_at: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Files {
    pub files: Vec<File>,
    /// `None` at the end.
    pub cursor: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct PutOptions {
    pub content_type: Option<String>,
    pub visibility: Visibility,
    /// Replace a file already at that path.
    pub overwrite: bool,
}

/// What a browser would like to send.
#[derive(Clone, Debug)]
pub struct UploadRequest {
    /// What the browser asked for. Don't trust it: return your own.
    pub pathname: String,
    pub content_type: String,
    pub size: u64,
}

/// Where it goes.
#[derive(Clone, Debug, Default)]
pub struct AllowedUpload {
    pub pathname: String,
    pub visibility: Visibility,
    pub overwrite: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Prepared {
    upload_url: String,
    headers: HashMap<String, String>,
    expires_in: u64,
}

impl Storage {
    pub(crate) fn new(link: Link, api: &str, key: String) -> Self {
        Self {
            link,
            url: format!("{api}/api/v1/storage/files"),
            key,
        }
    }

    async fn call<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<T> {
        let mut request = self
            .link
            .request(method, &format!("{}{path}", self.url))
            .bearer_auth(&self.key);
        if let Some(body) = body {
            request = request.json(&body);
        }
        answer(request).await
    }

    pub async fn list(&self, prefix: &str, cursor: Option<&str>) -> Result<Files> {
        let mut query = url::form_urlencoded::Serializer::new(String::new());
        query.append_pair("prefix", prefix);
        if let Some(cursor) = cursor {
            query.append_pair("cursor", cursor);
        }
        self.call(Method::GET, &format!("?{}", query.finish()), None)
            .await
    }

    async fn prepare(&self, pathname: &str, size: u64, options: &PutOptions) -> Result<Prepared> {
        let mut body = json!({
            "pathname": pathname,
            "size": size,
            "visibility": options.visibility,
            "overwrite": options.overwrite,
        });
        if let Some(kind) = &options.content_type {
            body["contentType"] = kind.as_str().into();
        }
        self.call(Method::POST, "", Some(body)).await
    }

    async fn complete(&self, pathname: &str) -> Result<File> {
        self.call(
            Method::POST,
            "/complete",
            Some(json!({ "pathname": pathname })),
        )
        .await
    }

    /// Save a file.
    pub async fn put(
        &self,
        pathname: &str,
        content: impl Into<Vec<u8>>,
        options: PutOptions,
    ) -> Result<File> {
        let content = content.into();
        let prepared = self
            .prepare(pathname, content.len() as u64, &options)
            .await?;
        let mut send = self
            .link
            .request(Method::PUT, &prepared.upload_url)
            .body(content);
        for (name, value) in &prepared.headers {
            send = send.header(name, value);
        }
        let sent = send.send().await?;
        if !sent.status().is_success() {
            return Err(Error::new(
                sent.status().as_u16(),
                "unknown",
                "The file couldn't be sent",
            ));
        }
        self.complete(pathname).await
    }

    /// An address for a file. A private one's stops working after `expires_in` seconds.
    pub async fn url(&self, pathname: &str, expires_in: Option<u32>) -> Result<String> {
        #[derive(Deserialize)]
        struct Address {
            url: String,
        }
        let mut body = json!({ "pathname": pathname });
        if let Some(seconds) = expires_in {
            body["expiresIn"] = seconds.into();
        }
        Ok(self
            .call::<Address>(Method::POST, "/url", Some(body))
            .await?
            .url)
    }

    /// Delete files. Returns how many there were.
    pub async fn delete(&self, pathnames: &[&str]) -> Result<u64> {
        #[derive(Deserialize)]
        struct Gone {
            deleted: u64,
        }
        if pathnames.is_empty() {
            return Ok(0);
        }
        let body = json!({ "pathnames": pathnames });
        Ok(self
            .call::<Gone>(Method::DELETE, "", Some(body))
            .await?
            .deleted)
    }

    /// Answer uploads from the browser. Give it the JSON your route got, and
    /// send back what it returns, as JSON. `allow` decides who may upload what,
    /// and where it goes; refuse with [`Error::refuse`].
    pub async fn handle_upload(
        &self,
        body: &Value,
        allow: impl AsyncFnOnce(UploadRequest) -> Result<AllowedUpload>,
    ) -> Result<Value> {
        if let Some(ticket) = body["ticket"].as_str() {
            let pathname = self
                .ticket_allows(ticket)
                .ok_or_else(|| Error::refuse("That upload ran out"))?;
            return Ok(json!(self.complete(&pathname).await?));
        }
        let content_type = body["contentType"]
            .as_str()
            .unwrap_or("application/octet-stream");
        let asked = UploadRequest {
            pathname: body["pathname"].as_str().unwrap_or_default().to_owned(),
            content_type: content_type.to_owned(),
            size: body["size"].as_u64().unwrap_or_default(),
        };
        let size = asked.size;
        let allowed = allow(asked).await?;
        let options = PutOptions {
            content_type: Some(content_type.to_owned()),
            visibility: allowed.visibility,
            overwrite: allowed.overwrite,
        };
        let prepared = self.prepare(&allowed.pathname, size, &options).await?;
        Ok(json!({
            "headers": prepared.headers,
            "ticket": self.ticket(&allowed.pathname, prepared.expires_in * 2),
            "uploadUrl": prepared.upload_url,
        }))
    }

    fn signer(&self, body: &str) -> Hmac<Sha256> {
        let key = format!("upload-ticket:{}", self.key);
        let mut signer = Hmac::new_from_slice(key.as_bytes()).expect("any length will do");
        signer.update(body.as_bytes());
        signer
    }

    /// Lets a browser finish the one upload it was allowed to start.
    fn ticket(&self, pathname: &str, seconds: u64) -> String {
        let text =
            json!({ "expires": now_ms() + seconds * 1000, "pathname": pathname }).to_string();
        let body = URL_SAFE_NO_PAD.encode(text);
        let signature = URL_SAFE_NO_PAD.encode(self.signer(&body).finalize().into_bytes());
        format!("{body}.{signature}")
    }

    fn ticket_allows(&self, ticket: &str) -> Option<String> {
        #[derive(Deserialize)]
        struct Says {
            expires: u64,
            pathname: String,
        }
        let (body, signature) = ticket.split_once('.')?;
        let signature = URL_SAFE_NO_PAD.decode(signature).ok()?;
        self.signer(body).verify_slice(&signature).ok()?;
        let says: Says = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(body).ok()?).ok()?;
        (says.expires > now_ms()).then_some(says.pathname)
    }
}

fn now_ms() -> u64 {
    let since = SystemTime::now().duration_since(UNIX_EPOCH);
    since.map_or(u64::MAX, |since| {
        u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
    })
}
