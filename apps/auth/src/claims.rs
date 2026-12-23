//! What an app adds to its tokens: a JSON object whose strings may name parts
//! of the user, such as `{{user.public_metadata.role}}`.

use serde_json::{Map, Value, json};

use crate::apps::{App, TokenTemplate};
use crate::organizations::Membership;
use crate::sessions::Session;
use crate::users::User;

/// Claims that say who the token is from and for. Ours to set.
const RESERVED: [&str; 11] = [
    "act", "iss", "sub", "aud", "sid", "iat", "nbf", "exp", "jti", "guest", "nonce",
];
/// Tokens live in cookies, and browsers stop at 4 KB for all of one.
const MOST_BYTES: usize = 1500;

/// Why these can't be saved, for the developer to read.
pub fn problem(claims: &Map<String, Value>) -> Option<String> {
    if let Some(name) = claims.keys().find(|name| RESERVED.contains(&name.as_str())) {
        return Some(format!("“{name}” is set by us. Use another name."));
    }
    let text = json!(claims).to_string();
    if text.len() > MOST_BYTES {
        return Some("Keep the claims under 1.5 KB: they travel with every request.".into());
    }
    let mut rest = text.as_str();
    while let Some(at) = rest.find("{{") {
        rest = &rest[at + 2..];
        let Some(end) = rest.find("}}") else {
            return Some("A {{ has no }} after it.".into());
        };
        let name = rest[..end].trim();
        if name.starts_with("user.private_metadata") {
            return Some(
                "Private metadata can't go in a token: anyone holding one can read it.".into(),
            );
        }
        if !known(name) {
            return Some(format!("There's nothing called {{{{{name}}}}}."));
        }
        rest = &rest[end + 2..];
    }
    None
}

fn known(name: &str) -> bool {
    matches!(
        name,
        "user.id"
            | "user.email"
            | "user.external_id"
            | "user.email_verified"
            | "user.username"
            | "user.name"
            | "user.image_url"
            | "user.guest"
            | "session.id"
            | "app.id"
            | "org.id"
            | "org.slug"
            | "org.name"
            | "org.role"
    ) || ["user.public_metadata", "user.unsafe_metadata"]
        .iter()
        .any(|start| {
            name.strip_prefix(start)
                .is_some_and(|rest| rest.is_empty() || (rest.len() > 1 && rest.starts_with('.')))
        })
}

fn lookup(
    name: &str,
    app: &App,
    session: &Session,
    user: &User,
    org: Option<&Membership>,
) -> Value {
    match name {
        "session.id" => return json!(session.id),
        "app.id" => return json!(app.id),
        "org.id" => return json!(org.map(|org| &org.id)),
        "org.slug" => return json!(org.map(|org| &org.slug)),
        "org.name" => return json!(org.map(|org| &org.name)),
        "org.role" => return json!(org.map(|org| &org.role)),
        _ if !known(name) => return Value::Null,
        _ => {}
    }
    let all = json!({
        "id": user.id,
        "email": user.email,
        "email_verified": user.email_verified,
        "username": user.username,
        "name": user.name,
        "image_url": user.image_url,
        "guest": user.guest,
        "public_metadata": user.public_metadata,
        "unsafe_metadata": user.unsafe_metadata,
    });
    name.split('.')
        .skip(1)
        .fold(&all, |value, part| &value[part])
        .clone()
}

fn fill(value: &Value, find: &dyn Fn(&str) -> Value) -> Value {
    match value {
        Value::String(text) => {
            // One name and nothing else keeps its type: a number stays one.
            if let Some(name) = text
                .strip_prefix("{{")
                .and_then(|rest| rest.strip_suffix("}}"))
                .filter(|name| !name.contains("{{"))
            {
                return find(name.trim());
            }
            let mut out = String::new();
            let mut rest = text.as_str();
            while let Some((before, after)) = rest.split_once("{{") {
                out.push_str(before);
                let Some((name, after)) = after.split_once("}}") else {
                    break;
                };
                match find(name.trim()) {
                    Value::Null => {}
                    Value::String(text) => out.push_str(&text),
                    other => out.push_str(&other.to_string()),
                }
                rest = after;
            }
            out.push_str(rest);
            Value::String(out)
        }
        Value::Array(items) => items.iter().map(|item| fill(item, find)).collect(),
        Value::Object(map) => map
            .iter()
            .map(|(key, value)| (key.clone(), fill(value, find)))
            .collect::<Map<_, _>>()
            .into(),
        other => other.clone(),
    }
}

/// Put an app's own claims beside ours, never over them.
pub fn add(
    token: &mut Value,
    own: &Map<String, Value>,
    app: &App,
    session: &Session,
    user: &User,
    org: Option<&Membership>,
) {
    let find = |name: &str| lookup(name, app, session, user, org);
    let mut size = 0;
    for (name, template) in own {
        let value = fill(template, &find);
        size += name.len() + value.to_string().len();
        // Metadata can grow after the template was saved. A token too big to
        // keep would sign the person out, so the rest is left behind.
        if size > MOST_BYTES * 2 {
            tracing::warn!(app = app.id, claim = name, "claims too large; left out");
            break;
        }
        if token.get(name).is_none() {
            token[name] = value;
        }
    }
}

/// Why a template for another service's tokens can't be saved.
pub fn template_problem(template: &TokenTemplate) -> Option<String> {
    let named = !template.name.is_empty()
        && template.name.len() <= 40
        && template
            .name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_');
    if !named {
        return Some("Name token templates with lowercase letters, numbers and dashes.".into());
    }
    if !(30..=3600).contains(&template.seconds) {
        return Some("A template's tokens can last from 30 seconds to an hour.".into());
    }
    // Without one, or with ours, it would pass for one of our own tokens and
    // outlive the session it came from.
    let audience = template.audience.trim();
    if audience.is_empty() || audience.len() > 300 || audience.starts_with("app_") {
        return Some("Say which service the token is for, such as its address or name.".into());
    }
    problem(&template.claims)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_keep_their_type_and_text_is_filled_in() {
        let find = |name: &str| match name {
            "user.name" => json!("Pat"),
            "user.public_metadata.level" => json!(7),
            _ => Value::Null,
        };
        let made = fill(
            &json!({ "level": "{{user.public_metadata.level}}", "hi": "Hello {{ user.name }}, {{user.public_metadata.level}}!", "deep": ["{{user.email}}", 1] }),
            &find,
        );
        assert_eq!(
            made,
            json!({ "level": 7, "hi": "Hello Pat, 7!", "deep": [null, 1] })
        );
    }

    #[test]
    fn what_cant_be_a_claim() {
        let refused = |claims: Value| problem(claims.as_object().unwrap()).is_some();
        assert!(refused(json!({ "sub": "someone-else" })));
        assert!(refused(json!({ "x": "{{user.private_metadata.plan}}" })));
        assert!(refused(json!({ "x": "{{user.password}}" })));
        assert!(refused(json!({ "x": "{{user.name" })));
        assert!(refused(json!({ "x": "a".repeat(2000) })));
        assert!(!refused(
            json!({ "role": "{{user.public_metadata.role}}", "n": 1 })
        ));
    }
}
