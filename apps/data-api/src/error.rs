use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde_json::json;

#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    #[error("{0}")]
    BadRequest(String),
    #[error("{0}")]
    Unauthorized(&'static str),
    #[error("{0}")]
    Forbidden(String),
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    Conflict(String),
    /// Lost to somebody else's change at the same moment.
    #[error("Someone else was changing this at the same time. Try again.")]
    Again,
    #[error("Too many requests. Slow down.")]
    TooManyRequests,
    #[error("{0}")]
    Unavailable(&'static str),
    /// An error a function threw for whoever called it.
    #[error("{message}")]
    Function {
        code: String,
        message: String,
        data: Option<serde_json::Value>,
    },
    /// A function's mistake. Only its owner is shown what it was.
    #[error("{}", if *shown { message.clone() } else { format!("Something went wrong in {name}.") })]
    Crashed {
        name: String,
        message: String,
        shown: bool,
    },
    #[error(transparent)]
    Internal(#[from] anyhow::Error),
}

pub type ApiResult<T> = Result<T, ApiError>;

impl From<sqlx::Error> for ApiError {
    /// What went wrong in Postgres, as something the caller can act on. The
    /// detail line is left out, as it can quote rows they may not see.
    fn from(error: sqlx::Error) -> Self {
        let sqlx::Error::Database(database) = &error else {
            tracing::warn!(?error, "database unreachable");
            return Self::Unavailable("The database didn't answer. Try again shortly.");
        };
        let code = database.code().unwrap_or_default().to_string();
        let message = database.message().to_string();
        match code.as_str() {
            "42501" => Self::Forbidden("This table's access rules don't allow that.".into()),
            "25006" => Self::Forbidden("The database is read-only right now.".into()),
            "57014" => Self::Unavailable("That took too long. Ask for less, or add an index."),
            "54000" => Self::BadRequest("A value is too long for the index on its field.".into()),
            "40001" | "40P01" => Self::Again,
            "23505" => Self::Conflict(message),
            "28000" | "28P01" | "3D000" => Self::Unavailable("The database isn't running."),
            _ => match code.get(..2) {
                // Bad values, broken constraints, wrong SQL in a rule, and
                // what triggers raise themselves.
                Some("22" | "23" | "42" | "P0") => Self::BadRequest(message),
                Some("53" | "57" | "08") => {
                    Self::Unavailable("The database is busy. Try again shortly.")
                }
                _ => Self::Internal(error.into()),
            },
        }
    }
}

impl ApiError {
    pub fn status(&self) -> StatusCode {
        self.kind().0
    }

    /// For the owner's own eyes.
    pub fn in_full(&self) -> String {
        match self {
            Self::Crashed { message, .. } => message.clone(),
            _ => self.to_string(),
        }
    }

    fn kind(&self) -> (StatusCode, &str) {
        match self {
            Self::BadRequest(_) => (StatusCode::BAD_REQUEST, "bad_request"),
            Self::Unauthorized(_) => (StatusCode::UNAUTHORIZED, "unauthorized"),
            Self::Forbidden(_) => (StatusCode::FORBIDDEN, "forbidden"),
            Self::NotFound(_) => (StatusCode::NOT_FOUND, "not_found"),
            Self::Conflict(_) | Self::Again => (StatusCode::CONFLICT, "conflict"),
            Self::TooManyRequests => (StatusCode::TOO_MANY_REQUESTS, "too_many_requests"),
            Self::Unavailable(_) => (StatusCode::SERVICE_UNAVAILABLE, "unavailable"),
            Self::Function { code, .. } => (
                match code.as_str() {
                    "unauthorized" => StatusCode::UNAUTHORIZED,
                    "forbidden" => StatusCode::FORBIDDEN,
                    "not_found" => StatusCode::NOT_FOUND,
                    "conflict" => StatusCode::CONFLICT,
                    _ => StatusCode::BAD_REQUEST,
                },
                code,
            ),
            Self::Crashed { .. } => (StatusCode::INTERNAL_SERVER_ERROR, "function_failed"),
            Self::Internal(_) => (StatusCode::INTERNAL_SERVER_ERROR, "internal"),
        }
    }

    /// The error as the caller is told it.
    pub fn said(&self) -> serde_json::Value {
        let message = match self {
            Self::Internal(error) => {
                tracing::error!(?error, "internal error");
                "Something went wrong.".to_string()
            }
            _ => self.to_string(),
        };
        let mut said = json!({ "code": self.kind().1, "message": message });
        if let Self::Function {
            data: Some(data), ..
        } = self
        {
            said["data"] = data.clone();
        }
        said
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.kind().0, Json(json!({ "error": self.said() }))).into_response()
    }
}
