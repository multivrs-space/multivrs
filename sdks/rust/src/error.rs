use std::fmt;

use serde_json::Value;

pub type Result<T> = std::result::Result<T, Error>;

/// Something Multivrs refused, or couldn't do.
#[derive(Debug)]
pub struct Error {
    pub message: String,
    /// Zero when there was no answer.
    pub status: u16,
    /// Such as "forbidden", "conflict" or "not_found".
    pub code: String,
    /// What your function's own error came with.
    pub data: Option<Value>,
}

impl Error {
    pub(crate) fn new(status: u16, code: &str, message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            status,
            code: code.into(),
            data: None,
        }
    }

    pub(crate) fn setting(name: &str) -> Self {
        Self::new(
            0,
            "config",
            format!("Set {name}, or put it in multivrs::Config"),
        )
    }

    pub(crate) fn token(message: &str) -> Self {
        Self::new(401, "invalid_token", message)
    }

    /// Refuse an upload, or anything else, in your own words.
    pub fn refuse(message: impl Into<String>) -> Self {
        Self::new(403, "forbidden", message)
    }

    pub fn is_not_found(&self) -> bool {
        self.code == "not_found"
    }

    pub fn is_conflict(&self) -> bool {
        self.code == "conflict"
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for Error {}

impl From<reqwest::Error> for Error {
    fn from(error: reqwest::Error) -> Self {
        // The address can hold what somebody asked for.
        Self::new(0, "unreachable", error.without_url().to_string())
    }
}

impl From<serde_json::Error> for Error {
    fn from(error: serde_json::Error) -> Self {
        Self::new(
            0,
            "unexpected",
            format!("The answer didn't fit your type: {error}"),
        )
    }
}
