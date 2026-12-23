//! For axum. Take [`SignedIn`] in a handler, and anyone else gets a 401:
//!
//! ```ignore
//! async fn orders(SignedIn(person): SignedIn, State(multivrs): State<Multivrs>) { … }
//! ```
//!
//! Your state has to be a [`Multivrs`], or have one (`impl FromRef`).

use std::convert::Infallible;

use axum_core::extract::{FromRef, FromRequestParts};
use axum_core::response::{IntoResponse, Response};
use http::StatusCode;
use http::header::{AUTHORIZATION, WWW_AUTHENTICATE};
use http::request::Parts;

use crate::{Claims, Multivrs};

/// Whoever is signed in.
pub struct SignedIn(pub Claims);

/// Whoever is signed in, or nobody.
pub struct MaybeSignedIn(pub Option<Claims>);

async fn find(parts: &Parts, multivrs: &Multivrs) -> crate::Result<Option<Claims>> {
    let header = parts
        .headers
        .get(AUTHORIZATION)
        .and_then(|value| value.to_str().ok());
    multivrs.auth()?.from_header(header).await
}

impl<S> FromRequestParts<S> for SignedIn
where
    Multivrs: FromRef<S>,
    S: Send + Sync,
{
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Response> {
        match find(parts, &Multivrs::from_ref(state)).await {
            Ok(Some(claims)) => Ok(Self(claims)),
            Ok(None) => {
                let ask = [(WWW_AUTHENTICATE, "Bearer")];
                Err((StatusCode::UNAUTHORIZED, ask, "Sign in first").into_response())
            }
            Err(_) => Err(StatusCode::SERVICE_UNAVAILABLE.into_response()),
        }
    }
}

impl<S> FromRequestParts<S> for MaybeSignedIn
where
    Multivrs: FromRef<S>,
    S: Send + Sync,
{
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Infallible> {
        Ok(Self(
            find(parts, &Multivrs::from_ref(state)).await.ok().flatten(),
        ))
    }
}
