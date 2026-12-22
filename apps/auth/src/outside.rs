//! Calls to addresses customers choose: webhooks and their own sign-in
//! providers. Those must only ever reach the public internet, never machines
//! that just happen to be reachable from here.

use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use url::{Host, Url};

/// Resolves names, keeping only public addresses. Checked as we connect, so
/// a name can't pass a check and then point somewhere else.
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

pub fn is_public(address: IpAddr) -> bool {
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

/// A client for customers' addresses. Redirects are answers, not directions.
pub fn client(allow_local: bool) -> reqwest::Result<reqwest::Client> {
    let builder = reqwest::Client::builder()
        .user_agent("multivrs-auth")
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none());
    if allow_local {
        builder.build()
    } else {
        builder
            .https_only(true)
            .no_proxy()
            .dns_resolver(Arc::new(PublicOnly))
            .build()
    }
}

/// Whether we may call this address. Names are checked again on connecting;
/// a bare IP address never reaches the resolver, so it is refused here.
pub fn url_ok(address: &str, allow_local: bool) -> bool {
    let Ok(url) = Url::parse(address) else {
        return false;
    };
    if address.len() > 2000 || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    if allow_local && url.scheme() == "http" {
        return url.host().is_some();
    }
    url.scheme() == "https"
        && match url.host() {
            Some(Host::Domain(name)) => name.contains('.') && !name.ends_with(".localhost"),
            _ => false,
        }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_public_names_over_https() {
        assert!(url_ok("https://example.com/hooks?x=1", false));
        for bad in [
            "http://example.com",
            "https://localhost/x",
            "https://app.localhost",
            "https://127.0.0.1",
            "https://[::1]/",
            "https://2130706433/",
            "https://169.254.169.254/latest",
            "https://user:pass@example.com",
            "ftp://example.com",
            "nope",
        ] {
            assert!(!url_ok(bad, false), "{bad}");
        }
        assert!(url_ok("http://127.0.0.1:9000/x", true));
    }

    #[test]
    fn private_addresses_are_not_public() {
        for address in [
            "10.0.0.1",
            "172.16.0.1",
            "169.254.169.254",
            "100.64.0.1",
            "::1",
            "fd00::1",
            "::ffff:10.0.0.1",
            "2002:a00:1::",
        ] {
            assert!(!is_public(address.parse().unwrap()), "{address}");
        }
        assert!(is_public("1.1.1.1".parse().unwrap()));
        assert!(is_public("2606:4700::1111".parse().unwrap()));
    }
}
