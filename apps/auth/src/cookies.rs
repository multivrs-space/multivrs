//! Our cookies, locked to the host that set them.
//!
//! Customers' own sites live beside their Auth addresses, on the same domain,
//! and any of them can set a cookie for all of it. Browsers only accept a
//! `__Host-` name from the host itself, so that's what ours are called on the
//! way out, and the only ones listened to on the way in.

use axum::extract::{Request, State as AxState};
use axum::http::{HeaderMap, HeaderValue, header};
use axum::middleware::Next;
use axum::response::Response;

use crate::State;

const INSIDE: &str = "__mv_";
const OUTSIDE: &str = "__Host-mv_";

pub async fn lock(AxState(state): AxState<State>, mut request: Request, next: Next) -> Response {
    // Browsers want https for these. Nobody else has sites on the old domains,
    // so people signed in there stay that way.
    let host = request.headers().get(header::HOST);
    let before = host
        .and_then(|host| state.config.slug_from_host(host.to_str().ok()?))
        .is_some_and(|(_, base)| base != state.config.base_domain);
    if !state.config.cookie_secure || before {
        return next.run(request).await;
    }
    read(request.headers_mut());
    let mut response = next.run(request).await;
    write(response.headers_mut());
    response
}

fn read(headers: &mut HeaderMap) {
    let kept: Vec<String> = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .map(str::trim)
        .filter(|cookie| !cookie.starts_with(INSIDE))
        .map(|cookie| match cookie.strip_prefix(OUTSIDE) {
            Some(rest) => format!("{INSIDE}{rest}"),
            None => cookie.to_string(),
        })
        .collect();
    headers.remove(header::COOKIE);
    if let Ok(value) = HeaderValue::from_str(&kept.join("; ")) {
        headers.insert(header::COOKIE, value);
    }
}

fn write(headers: &mut HeaderMap) {
    let set: Vec<HeaderValue> = headers
        .get_all(header::SET_COOKIE)
        .iter()
        .cloned()
        .collect();
    headers.remove(header::SET_COOKIE);
    for value in set {
        let locked = value.to_str().ok().and_then(|cookie| {
            let mut parts = cookie.strip_prefix(INSIDE)?.split(';').map(str::trim);
            let mut locked = format!("{OUTSIDE}{}; Path=/; Secure", parts.next()?);
            for part in parts {
                let name = part.split('=').next()?.to_ascii_lowercase();
                if !matches!(&*name, "path" | "secure" | "domain") {
                    locked.push_str("; ");
                    locked.push_str(part);
                }
            }
            HeaderValue::from_str(&locked).ok()
        });
        headers.append(header::SET_COOKIE, locked.unwrap_or(value));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_neighbours_cookies_are_ignored() {
        let mut headers = HeaderMap::new();
        let sent = "__mv_csrf=planted; __Host-mv_csrf=ours; other=1";
        headers.append(header::COOKIE, HeaderValue::from_static(sent));
        headers.append(
            header::COOKIE,
            HeaderValue::from_static("__mv_session=theirs"),
        );
        read(&mut headers);
        assert_eq!(headers[header::COOKIE], "__mv_csrf=ours; other=1");
        assert_eq!(headers.get_all(header::COOKIE).iter().count(), 1);
    }

    #[test]
    fn ours_are_set_the_way_browsers_ask() {
        let mut headers = HeaderMap::new();
        for cookie in [
            "__mv_oauth=a; HttpOnly; SameSite=Lax; Secure; Path=/oauth; Max-Age=600",
            "__mv_step=; Path=/sign-in; Max-Age=0",
            "other=1; Path=/x",
        ] {
            headers.append(header::SET_COOKIE, HeaderValue::from_static(cookie));
        }
        write(&mut headers);
        let set: Vec<_> = headers.get_all(header::SET_COOKIE).iter().collect();
        assert_eq!(
            set,
            [
                "__Host-mv_oauth=a; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600",
                "__Host-mv_step=; Path=/; Secure; Max-Age=0",
                "other=1; Path=/x",
            ]
        );
    }
}
