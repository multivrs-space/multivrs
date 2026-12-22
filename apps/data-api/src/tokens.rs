//! Who a request is from, by the token their sign-in service gave them.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::{Duration, Instant};

use jsonwebtoken::jwk::{AlgorithmParameters, JwkSet};
use jsonwebtoken::{Algorithm, DecodingKey, Validation};
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use serde::Deserialize;
use serde_json::Value;
use tokio::sync::Mutex;
use url::{Host, Url};

use crate::error::{ApiError, ApiResult};

/// How long an issuer's keys are kept.
const KEEP: Duration = Duration::from_secs(600);
/// How often an unknown key may make us ask again.
const AGAIN: Duration = Duration::from_secs(30);
const MOST_BYTES: usize = 256 * 1024;

const INVALID: ApiError = ApiError::Unauthorized("That sign-in isn't valid, or has run out.");

/// Only addresses on the public internet: an issuer is the customer's to
/// choose, and must not lead us to machines only we can reach.
struct PublicOnly;

impl Resolve for PublicOnly {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let found: Vec<SocketAddr> = tokio::net::lookup_host((name.as_str(), 0))
                .await?
                .filter(|address| is_public(address.ip()))
                .collect();
            if found.is_empty() {
                return Err("not a public address".into());
            }
            Ok(Box::new(found.into_iter()) as Addrs)
        })
    }
}

/// For testing on one machine: names like app.localhost are this machine, as
/// browsers have it but most systems don't.
struct WithLocalhost;

impl Resolve for WithLocalhost {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let name = match name.as_str() {
                local if local.ends_with(".localhost") => "localhost",
                other => other,
            };
            let found: Vec<SocketAddr> = tokio::net::lookup_host((name, 0)).await?.collect();
            Ok(Box::new(found.into_iter()) as Addrs)
        })
    }
}

fn is_public(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            !(ip.is_private()
                || ip.is_loopback()
                || ip.is_link_local()
                || ip.is_broadcast()
                || ip.is_documentation()
                || ip.is_multicast()
                || a == 0
                || a >= 240
                || (a == 100 && (64..128).contains(&b))
                || (a == 192 && b == 0 && c == 0)
                || (a == 198 && (b == 18 || b == 19)))
        }
        IpAddr::V6(ip) => {
            if let Some(v4) = ip.to_ipv4() {
                return is_public(IpAddr::V4(v4));
            }
            // 2000::/3 is everything handed out for the internet, less the
            // ranges that carry an IPv4 address inside.
            let [first, second, ..] = ip.segments();
            (first & 0xe000) == 0x2000
                && first != 0x2002
                && !(first == 0x2001 && (second == 0 || second == 0xdb8))
        }
    }
}

struct Keys {
    at: Instant,
    set: Arc<JwkSet>,
}

#[derive(Deserialize)]
struct Discovery {
    issuer: String,
    jwks_uri: String,
}

pub struct Tokens {
    http: reqwest::Client,
    allow_local: bool,
    issuers: Mutex<HashMap<String, Keys>>,
}

impl Tokens {
    pub fn new(allow_local: bool) -> anyhow::Result<Self> {
        let mut http = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .redirect(reqwest::redirect::Policy::none());
        http = if allow_local {
            http.dns_resolver(Arc::new(WithLocalhost))
        } else {
            http.dns_resolver(Arc::new(PublicOnly)).https_only(true)
        };
        Ok(Self {
            http: http.build()?,
            allow_local,
            issuers: Mutex::default(),
        })
    }

    /// What a token says about its person, once it's proven to be from the
    /// issuer, for this audience, and still good.
    pub async fn claims(&self, token: &str, issuer: &str, audience: &str) -> ApiResult<Value> {
        let header = jsonwebtoken::decode_header(token).map_err(|_| INVALID)?;
        let kid = header.kid.ok_or(INVALID)?;
        let set = self.keys(issuer, &kid).await?;
        let jwk = set.find(&kid).ok_or(INVALID)?;
        // The key says which kinds of signature it can make, never the token.
        let allowed: &[Algorithm] = match &jwk.algorithm {
            AlgorithmParameters::EllipticCurve(_) => &[Algorithm::ES256, Algorithm::ES384],
            AlgorithmParameters::RSA(_) => &[Algorithm::RS256, Algorithm::RS384, Algorithm::RS512],
            AlgorithmParameters::OctetKeyPair(_) => &[Algorithm::EdDSA],
            AlgorithmParameters::OctetKey(_) => return Err(INVALID),
        };
        if !allowed.contains(&header.alg) {
            return Err(INVALID);
        }
        let mut validation = Validation::new(header.alg);
        // One Auth app, whichever of its two addresses signed them in. The keys
        // came from the one its owner chose, and are the same at both.
        let twin = other_address(issuer);
        let from: Vec<&str> = std::iter::once(issuer).chain(twin.as_deref()).collect();
        validation.set_issuer(&from);
        validation.set_audience(&[audience]);
        validation.set_required_spec_claims(&["exp", "iss", "aud", "sub"]);
        validation.validate_nbf = true;
        validation.leeway = 10;
        let key = DecodingKey::from_jwk(jwk).map_err(|_| INVALID)?;
        jsonwebtoken::decode::<Value>(token, &key, &validation)
            .map(|data| data.claims)
            .map_err(|_| INVALID)
    }

    async fn keys(&self, issuer: &str, kid: &str) -> ApiResult<Arc<JwkSet>> {
        let mut issuers = self.issuers.lock().await;
        if let Some(keys) = issuers.get(issuer) {
            let age = keys.at.elapsed();
            if age < AGAIN || (age < KEEP && keys.set.find(kid).is_some()) {
                return Ok(keys.set.clone());
            }
        }
        drop(issuers);
        let set = Arc::new(self.fetch(issuer).await.map_err(|error| {
            tracing::info!(%issuer, ?error, "issuer's keys unavailable");
            ApiError::Unavailable(
                "The sign-in service didn't answer, so we can't check who this is.",
            )
        })?);
        issuers = self.issuers.lock().await;
        issuers.retain(|_, keys| keys.at.elapsed() < KEEP);
        let keys = Keys {
            at: Instant::now(),
            set: set.clone(),
        };
        issuers.insert(issuer.to_string(), keys);
        Ok(set)
    }

    async fn fetch(&self, issuer: &str) -> anyhow::Result<JwkSet> {
        let address = format!(
            "{}/.well-known/openid-configuration",
            issuer.trim_end_matches('/')
        );
        let discovery: Discovery = self.get(&address).await?;
        anyhow::ensure!(discovery.issuer == issuer, "answers for another issuer");
        self.get(&discovery.jwks_uri).await
    }

    async fn get<T: serde::de::DeserializeOwned>(&self, address: &str) -> anyhow::Result<T> {
        let url = Url::parse(address)?;
        // An address written as numbers never reaches the resolver above.
        anyhow::ensure!(
            self.allow_local || matches!(url.host(), Some(Host::Domain(_))),
            "not a name"
        );
        let mut response = self.http.get(url).send().await?.error_for_status()?;
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            body.extend_from_slice(&chunk);
            anyhow::ensure!(body.len() <= MOST_BYTES, "too long");
        }
        Ok(serde_json::from_slice(&body)?)
    }
}

/// Auth apps moved from one of our domains to another and answer at both.
fn other_address(issuer: &str) -> Option<String> {
    const NOW: &str = ".auth.multivrs.app";
    const BEFORE: &str = ".auth.multivrs.space";
    let name = issuer.strip_prefix("https://")?;
    let (slug, other) = match name.strip_suffix(NOW) {
        Some(slug) => (slug, BEFORE),
        None => (name.strip_suffix(BEFORE)?, NOW),
    };
    let plain = !slug.is_empty()
        && slug
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    plain.then(|| format!("https://{slug}{other}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_auth_app_has_two_addresses_and_nobody_else_does() {
        let (now, before) = (
            "https://acme.auth.multivrs.app",
            "https://acme.auth.multivrs.space",
        );
        assert_eq!(other_address(now).as_deref(), Some(before));
        assert_eq!(other_address(before).as_deref(), Some(now));
        for issuer in [
            "https://acme.com",
            "http://acme.auth.multivrs.app",
            "https://.auth.multivrs.app",
            "https://evil.com/.auth.multivrs.app",
            "https://a.b.auth.multivrs.app",
        ] {
            assert_eq!(other_address(issuer), None, "{issuer}");
        }
    }

    #[test]
    fn only_public_addresses() {
        for address in [
            "10.0.0.1",
            "127.0.0.1",
            "169.254.169.254",
            "169.254.170.2",
            "172.16.0.1",
            "192.168.1.1",
            "100.64.0.1",
            "0.0.0.0",
            "::1",
            "::",
            "fd00:ec2::254",
            "fe80::1",
            "::ffff:169.254.169.254",
            "2002:a9fe:a9fe::",
            "64:ff9b::a9fe:a9fe",
        ] {
            assert!(!is_public(address.parse().unwrap()), "{address}");
        }
        for address in ["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111"] {
            assert!(is_public(address.parse().unwrap()), "{address}");
        }
    }
}
