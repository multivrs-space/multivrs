use std::time::{Duration, Instant};

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::Mutex;

use crate::error::Result;
use crate::link::{Link, answer};

/// This server's own pass is for an hour. Get another well before that.
const PASS_LASTS: Duration = Duration::from_secs(50 * 60);

/// Sends to people's browsers as it happens.
pub struct Realtime {
    link: Link,
    url: String,
    key: String,
    own: Mutex<Option<(Instant, Pass)>>,
}

/// Lets one person into some channels. Give it to the browser as it is.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pass {
    pub url: String,
    pub token: String,
    pub expires_at: String,
}

/// `room:*` is every channel starting `room:`.
#[derive(Clone, Copy, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PassOptions<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user: Option<&'a str>,
    pub listen: &'a [&'a str],
    pub send: &'a [&'a str],
    /// Seconds: a minute to a day, an hour when left out.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_in: Option<u32>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Message {
    pub channel: String,
    pub event: String,
    pub data: Value,
}

impl Realtime {
    pub(crate) fn new(link: Link, url: String, key: String) -> Self {
        Self {
            link,
            url,
            key,
            own: Mutex::default(),
        }
    }

    /// A pass for one person. Check who they are first.
    pub async fn create_pass(&self, options: PassOptions<'_>) -> Result<Pass> {
        let url = format!("{}/api/v1/realtime/token", self.url);
        answer(
            self.link
                .request(Method::POST, &url)
                .bearer_auth(&self.key)
                .json(&options),
        )
        .await
    }

    /// Send to a channel. Returns how many connections got it.
    pub async fn send(&self, channel: &str, event: &str, data: impl Serialize) -> Result<u64> {
        let message = Message {
            channel: channel.into(),
            event: event.into(),
            data: json!(data),
        };
        self.send_many(&[message]).await
    }

    /// Up to 100 at once.
    pub async fn send_many(&self, messages: &[Message]) -> Result<u64> {
        #[derive(Deserialize)]
        struct Sent {
            delivered: u64,
        }
        let pass = self.own_pass().await?;
        let url = format!("http{}/publish", pass.url.trim_start_matches("ws"));
        let request = self
            .link
            .request(Method::POST, &url)
            .bearer_auth(&pass.token);
        Ok(
            answer::<Sent>(request.json(&json!({ "messages": messages })))
                .await?
                .delivered,
        )
    }

    async fn own_pass(&self) -> Result<Pass> {
        let mut own = self.own.lock().await;
        if let Some((at, pass)) = &*own
            && at.elapsed() < PASS_LASTS
        {
            return Ok(pass.clone());
        }
        let pass = self
            .create_pass(PassOptions {
                send: &["*"],
                ..Default::default()
            })
            .await?;
        *own = Some((Instant::now(), pass.clone()));
        Ok(pass)
    }
}
