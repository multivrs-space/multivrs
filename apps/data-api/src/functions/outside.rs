//! Requests an action makes to other places. They leave from here, so they
//! may only go to the public internet and never to anything beside us.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv6Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use base64::prelude::BASE64_STANDARD;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::Mutex;

use crate::error::{ApiError, ApiResult};

/// What one request may send, and get back in all.
const MOST_SENT: usize = 20 * 1024 * 1024;
const MOST_READ: usize = 50 * 1024 * 1024;
const MOST_OPEN: usize = 50;

fn bad(message: impl Into<String>) -> ApiError {
    ApiError::BadRequest(message.into())
}

/// Whether an address is on the internet, and not ours or a machine's own.
pub fn is_public(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(v4) => {
            let [a, b, c, _] = v4.octets();
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_documentation()
                || a == 0
                || a >= 224
                || (a == 100 && (64..128).contains(&b))
                || (a == 192 && b == 0 && c == 0)
                || (a == 198 && (18..20).contains(&b)))
        }
        IpAddr::V6(v6) => match inner(v6) {
            Some(v4) => is_public(v4),
            // Only what's handed out: none of our own networks' ranges.
            None => (v6.segments()[0] & 0xe000) == 0x2000 && v6.segments()[..2] != [0x2001, 0xdb8],
        },
    }
}

/// The older kind of address that some newer ones carry inside.
fn inner(v6: Ipv6Addr) -> Option<IpAddr> {
    let parts = v6.segments();
    let v4 = |a: u16, b: u16| {
        let ([a, b], [c, d]) = (a.to_be_bytes(), b.to_be_bytes());
        Some(IpAddr::from([a, b, c, d]))
    };
    match parts {
        [0, 0, 0, 0, 0, 0 | 0xffff, a, b] => v4(a, b),
        [0x64, 0xff9b, .., a, b] => v4(a, b),
        [0x2002, a, b, ..] => v4(a, b),
        [0x2001, 0, ..] => Some(IpAddr::from([0, 0, 0, 0])),
        _ => None,
    }
}

/// Looks names up, and leaves out the addresses that aren't public.
struct PublicOnly {
    allow_local: bool,
}

impl Resolve for PublicOnly {
    fn resolve(&self, name: Name) -> Resolving {
        let allow_local = self.allow_local;
        Box::pin(async move {
            let found: Vec<SocketAddr> = tokio::net::lookup_host((name.as_str(), 0))
                .await?
                .filter(|one| allow_local || is_public(one.ip()))
                .collect();
            if found.is_empty() {
                return Err(format!("{} has no public address", name.as_str()).into());
            }
            Ok(Box::new(found.into_iter()) as Addrs)
        })
    }
}

pub struct Outside {
    follows: reqwest::Client,
    stays: reqwest::Client,
    allow_local: bool,
}

/// An address written as numbers never goes through the lookup above.
fn check(url: &url::Url, allow_local: bool) -> Result<(), &'static str> {
    if !matches!(url.scheme(), "http" | "https") {
        return Err("fetch takes http and https addresses");
    }
    let address = match url.host() {
        Some(url::Host::Ipv4(v4)) => IpAddr::V4(v4),
        Some(url::Host::Ipv6(v6)) => IpAddr::V6(v6),
        Some(url::Host::Domain(_)) => return Ok(()),
        None => return Err("That address has no host"),
    };
    if allow_local || is_public(address) {
        Ok(())
    } else {
        Err("That address isn't on the public internet")
    }
}

impl Outside {
    pub fn new(allow_local: bool) -> anyhow::Result<Self> {
        let build = |policy| {
            reqwest::Client::builder()
                .redirect(policy)
                .dns_resolver(Arc::new(PublicOnly { allow_local }))
                .no_proxy()
                .connect_timeout(Duration::from_secs(10))
                .build()
        };
        let follow = reqwest::redirect::Policy::custom(move |attempt| {
            if attempt.previous().len() > 20 {
                return attempt.error("too many redirects");
            }
            match check(attempt.url(), allow_local) {
                Ok(()) => attempt.follow(),
                Err(why) => attempt.error(why),
            }
        });
        Ok(Self {
            follows: build(follow)?,
            stays: build(reqwest::redirect::Policy::none())?,
            allow_local,
        })
    }
}

#[derive(Deserialize)]
struct Asked {
    url: String,
    method: String,
    headers: Vec<(String, String)>,
    body: Option<String>,
    redirect: String,
}

struct Open {
    response: reqwest::Response,
    read: usize,
}

/// The answers one action is still reading.
#[derive(Default)]
pub struct Streams {
    last: std::sync::atomic::AtomicU64,
    open: Mutex<HashMap<u64, Arc<Mutex<Open>>>>,
}

fn failed(error: &reqwest::Error) -> ApiError {
    let mut why = error.to_string();
    let mut inside: Option<&dyn std::error::Error> = std::error::Error::source(error);
    while let Some(error) = inside {
        why = error.to_string();
        inside = error.source();
    }
    bad(format!("fetch failed: {why}"))
}

impl Streams {
    pub async fn fetch(&self, outside: &Outside, given: Value) -> ApiResult<Value> {
        let asked: Asked = serde_json::from_value(given).map_err(|error| bad(error.to_string()))?;
        let url: url::Url = asked
            .url
            .parse()
            .map_err(|_| bad("That isn't an address"))?;
        check(&url, outside.allow_local).map_err(bad)?;
        if self.open.lock().await.len() >= MOST_OPEN {
            return Err(bad(format!(
                "At most {MOST_OPEN} requests at once. Read or cancel the answers you have."
            )));
        }
        let client = if asked.redirect == "follow" {
            &outside.follows
        } else {
            &outside.stays
        };
        let method = reqwest::Method::from_bytes(asked.method.as_bytes())
            .map_err(|_| bad("That isn't a method"))?;
        let mut request = client.request(method, url.clone());
        for (name, value) in &asked.headers {
            // Ours to work out, and wrong ones would confuse the other side.
            if !matches!(
                name.as_str(),
                "host" | "content-length" | "connection" | "transfer-encoding"
            ) {
                request = request.header(name, value);
            }
        }
        if let Some(body) = asked.body {
            let body = BASE64_STANDARD.decode(body).map_err(anyhow::Error::from)?;
            if body.len() > MOST_SENT {
                return Err(bad("That's more than the 20 MB a request may send"));
            }
            request = request.body(body);
        }
        let response = request.send().await.map_err(|error| failed(&error))?;
        if asked.redirect == "error" && response.status().is_redirection() {
            return Err(bad("fetch failed: it was sent somewhere else"));
        }
        let headers: Vec<(String, String)> = response
            .headers()
            .iter()
            .map(|(name, value)| {
                let value = String::from_utf8_lossy(value.as_bytes()).into_owned();
                (name.to_string(), value)
            })
            .collect();
        let stream = self.last.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let answer = json!({
            "headers": headers,
            "redirected": *response.url() != url,
            "status": response.status().as_u16(),
            "statusText": response.status().canonical_reason().unwrap_or_default(),
            "stream": stream,
            "url": response.url().as_str(),
        });
        let open = Arc::new(Mutex::new(Open { response, read: 0 }));
        self.open.lock().await.insert(stream, open);
        Ok(answer)
    }

    pub async fn read(&self, given: &Value) -> ApiResult<Value> {
        let stream = given["stream"].as_u64().unwrap_or(u64::MAX);
        let open = self.open.lock().await.get(&stream).cloned();
        let Some(open) = open else {
            return Ok(json!({ "chunk": null }));
        };
        let mut one = open.lock().await;
        let chunk = one.response.chunk().await;
        let Ok(Some(chunk)) = chunk else {
            self.open.lock().await.remove(&stream);
            chunk.map_err(|error| failed(&error))?;
            return Ok(json!({ "chunk": null }));
        };
        one.read += chunk.len();
        if one.read > MOST_READ {
            self.open.lock().await.remove(&stream);
            return Err(bad("That's more than the 50 MB an answer may have"));
        }
        Ok(json!({ "chunk": BASE64_STANDARD.encode(chunk) }))
    }

    pub async fn close(&self, given: &Value) {
        if let Some(stream) = given["stream"].as_u64() {
            self.open.lock().await.remove(&stream);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_internet() {
        for address in [
            "10.0.0.1",
            "127.0.0.1",
            "169.254.169.254",
            "169.254.170.2",
            "172.16.0.9",
            "192.168.1.1",
            "0.0.0.0",
            "100.64.0.1",
            "224.0.0.1",
            "255.255.255.255",
            "198.18.0.1",
            "::1",
            "::",
            "fe80::1",
            "fc00::1",
            "fd00:ec2::254",
            "::ffff:10.0.0.1",
            "::ffff:169.254.169.254",
            "64:ff9b::a00:1",
            "2002:a00:1::",
            "2001:db8::1",
            "2001:0:a::1",
            "ff02::1",
        ] {
            assert!(!is_public(address.parse().unwrap()), "{address}");
        }
        for address in [
            "1.1.1.1",
            "93.184.216.34",
            "2606:4700::1111",
            "::ffff:8.8.8.8",
            "2002:808:808::",
        ] {
            assert!(is_public(address.parse().unwrap()), "{address}");
        }
    }

    #[test]
    fn numbers_in_any_spelling() {
        for url in [
            "http://2130706433/",
            "http://0x7f.1/",
            "http://[::1]/",
            "file:///etc/hosts",
            "http://169.254.170.2/",
        ] {
            assert!(check(&url.parse().unwrap(), false).is_err(), "{url}");
        }
        assert!(check(&"https://example.com/".parse().unwrap(), false).is_ok());
    }
}
