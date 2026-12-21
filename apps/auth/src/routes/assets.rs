//! Static files for the hosted pages, served from the binary.

use std::sync::OnceLock;

use axum::Router;
use axum::extract::Path;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;

use crate::State;

const CSS: &str = include_str!("../../assets/auth.css");
const JS: &str = include_str!("../../assets/auth.js");
const GEIST_LATIN: &[u8] = include_bytes!("../../assets/geist-latin.woff2");
const GEIST_LATIN_EXT: &[u8] = include_bytes!("../../assets/geist-latin-ext.woff2");

/// Changes whenever the stylesheet or script does, so pages can cache them for a year.
pub fn version() -> &'static str {
    static VERSION: OnceLock<String> = OnceLock::new();
    VERSION.get_or_init(|| {
        let digest = crate::crypto::sha256(format!("{CSS}{JS}").as_bytes());
        digest[..5].iter().map(|b| format!("{b:02x}")).collect()
    })
}

pub fn router() -> Router<State> {
    Router::new().route("/_mv/{file}", get(asset))
}

async fn asset(Path(file): Path<String>) -> Response {
    let (body, kind): (&'static [u8], &str) = match file.as_str() {
        "auth.css" => (CSS.as_bytes(), "text/css; charset=utf-8"),
        "auth.js" => (JS.as_bytes(), "text/javascript; charset=utf-8"),
        "geist-latin.woff2" => (GEIST_LATIN, "font/woff2"),
        "geist-latin-ext.woff2" => (GEIST_LATIN_EXT, "font/woff2"),
        _ => return StatusCode::NOT_FOUND.into_response(),
    };
    let mut response = body.into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(kind).expect("content type"),
    );
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=31536000, immutable"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("*"),
    );
    response
}
