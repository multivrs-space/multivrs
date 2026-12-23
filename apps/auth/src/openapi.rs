//! The server API written down as OpenAPI 3.1, for tools that make clients
//! or requests from it. Kept beside the routes; a test compares the two.

use std::sync::LazyLock;

use axum::Router;
use axum::http::header;
use axum::response::IntoResponse;
use axum::routing::get;
use serde_json::{Map, Value, json};

use crate::State;

pub fn router() -> Router<State> {
    Router::new().route("/v1/openapi.json", get(served))
}

async fn served() -> impl IntoResponse {
    static TEXT: LazyLock<String> = LazyLock::new(|| document().to_string());
    (
        [
            (header::CONTENT_TYPE, "application/json"),
            (header::CACHE_CONTROL, "public, max-age=3600"),
            (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
        ],
        TEXT.as_str(),
    )
}

/// One thing the API does.
struct Op {
    method: &'static str,
    path: &'static str,
    /// What generated clients call it.
    id: &'static str,
    tag: &'static str,
    says: &'static str,
    query: &'static [(&'static str, &'static str, &'static str)],
    takes: Option<Value>,
    /// The status, and the name of what comes back.
    gives: (u16, Option<Value>),
}

fn schema(name: &str) -> Value {
    json!({ "$ref": format!("#/components/schemas/{name}") })
}

fn list_of(name: &str) -> Value {
    object(
        &[("data", json!({ "type": "array", "items": schema(name) }))],
        &["data"],
    )
}

fn page_of(name: &str) -> Value {
    let rows = json!({ "type": "array", "items": schema(name) });
    object(
        &[("data", rows), ("total", json!({ "type": "integer" }))],
        &["data", "total"],
    )
}

fn object(fields: &[(&str, Value)], required: &[&str]) -> Value {
    let fields: Map<String, Value> = fields
        .iter()
        .map(|(name, kind)| (name.to_string(), kind.clone()))
        .collect();
    json!({ "type": "object", "properties": fields, "required": required })
}

fn text(says: &str) -> Value {
    json!({ "type": "string", "description": says })
}

fn maybe(says: &str) -> Value {
    json!({ "type": ["string", "null"], "description": says })
}

fn whole(says: &str) -> Value {
    json!({ "type": "integer", "description": says })
}

fn yes_no(says: &str) -> Value {
    json!({ "type": "boolean", "description": says })
}

fn moment(says: &str) -> Value {
    json!({ "type": ["string", "null"], "format": "date-time", "description": says })
}

fn metadata(says: &str) -> Value {
    json!({ "type": "object", "additionalProperties": true, "description": says })
}

fn choice(of: &[&str], says: &str) -> Value {
    json!({ "type": "string", "enum": of, "description": says })
}

fn schemas() -> Value {
    let public = || metadata("Anyone signed in can read it. Up to 8 KB.");
    let private = || metadata("Only your server can read it. Up to 8 KB.");
    let own = || metadata("The user can change it from the app. Up to 8 KB.");
    let team = [
        ("id", text("")),
        ("slug", text("What tokens call it. Never changes.")),
        ("name", text("")),
        ("members", whole("How many people are in it.")),
        ("created_at", moment("")),
    ];
    let imported = [
        (
            "external_id",
            text("Their id where they came from. Up to 200 characters."),
        ),
        ("email", text("")),
        (
            "email_verified",
            yes_no("True only when the last service had proof of it."),
        ),
        ("username", text("")),
        ("name", text("")),
        ("image_url", text("An https address.")),
        ("public_metadata", public()),
        ("private_metadata", private()),
        ("unsafe_metadata", own()),
        ("created_at", moment("When they first signed up.")),
        (
            "password_hash",
            text("Made with bcrypt, Argon2 or Better Auth."),
        ),
        (
            "totp_secret",
            text("An authenticator app's key, in base32."),
        ),
        (
            "identities",
            json!({ "type": "array", "items": object(
            &[
                ("provider", text("Such as google or github.")),
                ("subject", text("The provider's own id for them.")),
                ("email", text("")),
            ],
            &["provider", "subject"],
        ) }),
        ),
        ("banned", yes_no("")),
    ];
    json!({
        "Error": object(&[("error", object(
            &[("code", text("Stays the same; check for this one.")), ("message", text("For a person to read."))],
            &["code", "message"],
        ))], &["error"]),
        "User": object(&[
            ("id", text("")),
            ("external_id", maybe("Your own id for them, from before they came here.")),
            ("email", maybe("")),
            ("email_verified", yes_no("")),
            ("username", maybe("")),
            ("name", maybe("")),
            ("image_url", maybe("")),
            ("public_metadata", public()),
            ("private_metadata", private()),
            ("unsafe_metadata", own()),
            ("banned", yes_no("")),
            ("guest", yes_no("Using the app without an account, for now.")),
            ("legal_accepted_at", moment("When they agreed to your terms.")),
            ("created_at", moment("")),
            ("updated_at", moment("")),
            ("last_active_at", moment("")),
            ("last_sign_in_at", moment("")),
        ], &["id", "email_verified", "banned", "guest", "created_at"]),
        "ImportedUser": object(&imported, &[]),
        "Session": object(&[
            ("id", text("")),
            ("user_id", text("")),
            ("user_agent", maybe("")),
            ("ip", maybe("")),
            ("created_at", moment("")),
            ("last_active_at", moment("")),
            ("expires_at", moment("")),
            ("two_factor", yes_no("They passed a second step, or used a passkey.")),
            ("organization_id", maybe("The organization they're working in.")),
            ("actor", maybe("Who it really is, when someone is acting as the user.")),
        ], &["id", "user_id", "created_at", "expires_at", "two_factor"]),
        "SignInLink": object(&[
            ("url", text("Opens your sign-in page, once.")),
            ("token", text("The same thing for your own page to use.")),
            ("expires_in", whole("Seconds until it stops working.")),
            ("session_minutes", whole("When acting as the user: how long that lasts.")),
        ], &["url", "token", "expires_in"]),
        "Organization": object(&[
            ("id", text("")),
            ("slug", text("")),
            ("name", text("")),
            ("image_url", maybe("")),
            ("public_metadata", public()),
            ("private_metadata", private()),
            ("members", whole("How many people are in it.")),
            ("created_by", maybe("The id of the user who made it.")),
            ("created_at", moment("")),
            ("updated_at", moment("")),
        ], &["id", "slug", "name", "members"]),
        "Member": object(&[
            ("user_id", text("")),
            ("email", maybe("")),
            ("name", maybe("")),
            ("image_url", maybe("")),
            ("role", text("")),
            ("teams", json!({ "type": "array", "items": { "type": "string" }, "description": "The short names of the teams they're in." })),
            ("joined_at", moment("")),
        ], &["user_id", "role"]),
        "Membership": json!({ "type": "object", "description": "An organization, and the user's role in it.", "additionalProperties": true }),
        "Invitation": object(&[
            ("id", text("")),
            ("organization_id", text("")),
            ("organization_name", text("")),
            ("email", text("")),
            ("role", text("")),
            ("sent_at", moment("")),
            ("expires_at", moment("")),
        ], &["id", "email", "role"]),
        "EmailDomain": object(&[
            ("id", text("")),
            ("domain", text("")),
            ("mode", choice(&["join", "suggest"], "Whether people join by themselves or are offered to.")),
            ("role", text("What people who join this way get.")),
            ("verified_at", moment("Nobody joins until it's verified.")),
            ("created_at", moment("")),
            ("record", json!({ "type": ["object", "null"], "description": "The DNS record that proves the domain.", "properties": {
                "type": { "type": "string" }, "name": { "type": "string" }, "value": { "type": "string" },
            } })),
        ], &["id", "domain", "mode", "role"]),
        "Team": object(&team, &["id", "slug", "name", "members"]),
    })
}

#[rustfmt::skip]
fn operations() -> Vec<Op> {
    const USER: &str = "/v1/users/{user}";
    const LIMIT: (&str, &str, &str) = ("limit", "integer", "How many to return.");
    const OFFSET: (&str, &str, &str) = ("offset", "integer", "How many to skip.");
    let op = |method, path, id, tag, says, takes, gives| Op { method, path, id, tag, says, query: &[], takes, gives };
    let one = |name: &str| (200, Some(schema(name)));
    let made = |name: &str| (201, Some(schema(name)));
    let rows = |name: &str| (200, Some(list_of(name)));
    const NOTHING: (u16, Option<Value>) = (204, None);
    let details = || [
        ("name", text("")), ("slug", text("")), ("image_url", text("An https address.")),
        ("public_metadata", metadata("")), ("private_metadata", metadata("")),
    ];
    let role = || ("role", text("admin, member, or a role you made."));
    let link = || ("return_to", text("Where it leads: a path on your site, or an address your app allows."));
    let mode = || ("mode", choice(&["join", "suggest"], "suggest unless told otherwise."));
    let mut new = details().to_vec();
    new.push(("created_by", text("A user's id. They become its admin.")));
    let result = object(&[
        ("created", json!({ "type": "array", "items": object(&[
            ("index", whole("Which one in your list, from 0.")), ("id", text("Their id here.")), ("external_id", maybe("")),
        ], &["index", "id"]) })),
        ("skipped", json!({ "type": "array", "items": object(&[
            ("index", whole("Which one in your list, from 0.")), ("reason", text("")),
            ("email", json!({})), ("external_id", json!({})),
        ], &["index", "reason"]) })),
    ], &["created", "skipped"]);
    let mut all = vec![
        Op { query: &[
            ("limit", "integer", "Up to 500; 50 unless told otherwise."), ("offset", "integer", "How many to skip."),
            ("email", "string", "Only addresses that contain this."), ("external_id", "string", "Only the user with this id of yours."),
        ], ..op("get", "/v1/users", "listUsers", "Users", "List users", None, (200, Some(page_of("User")))) },
        op("post", "/v1/users/import", "importUsers", "Users", "Bring over up to 100 users from another service, with their passwords. No emails or webhooks are sent.",
            Some(object(&[("users", json!({ "type": "array", "minItems": 1, "maxItems": 100, "items": schema("ImportedUser") }))], &["users"])), (200, Some(result))),
        op("get", USER, "getUser", "Users", "Get a user, and the ways they sign in", None, one("User")),
        op("patch", USER, "updateUser", "Users", "Change a user", Some(object(&[
            ("external_id", maybe("Your own id for them.")), ("username", text("")), ("name", maybe("")), ("image_url", maybe("")),
            ("public_metadata", metadata("Replaces what's there.")), ("private_metadata", metadata("Replaces what's there.")),
            ("unsafe_metadata", metadata("Replaces what's there.")),
        ], &[])), one("User")),
        op("delete", USER, "deleteUser", "Users", "Delete a user for good", None, NOTHING),
        op("get", "/v1/users/{user}/sessions", "listUserSessions", "Users", "List where a user is signed in", None, rows("Session")),
        op("get", "/v1/users/{user}/organizations", "listUserOrganizations", "Users", "List the organizations a user is in", None, rows("Membership")),
        op("post", "/v1/users/{user}/sign-in-tokens", "createSignInToken", "Users", "Make a link that signs a user in, once",
            Some(object(&[("expires_in_minutes", whole("Up to 43200, which is 30 days. A day unless told otherwise.")), link()], &[])), one("SignInLink")),
        op("post", "/v1/users/{user}/act-as", "actAsUser", "Users", "Make a link that signs one of your own people in as this user. They can look, and change nothing of the user's account.",
            Some(object(&[("actor", text("Who is doing it: your own id or name for them.")),
                ("session_minutes", whole("Up to 480. An hour unless told otherwise.")), link()], &["actor"])), one("SignInLink")),
        op("get", "/v1/sessions/{session}", "getSession", "Sessions", "Get a session that's still live", None, one("Session")),
        op("post", "/v1/sessions/{session}/revoke", "revokeSession", "Sessions", "Sign a session out", None, NOTHING),
    ];
    let org = "Organizations";
    all.extend([
        Op { query: const { &[("query", "string", "Part of a name."), LIMIT, OFFSET] },
            ..op("get", "/v1/organizations", "listOrganizations", org, "List organizations", None, (200, Some(page_of("Organization")))) },
        op("post", "/v1/organizations", "createOrganization", org, "Make an organization", Some(object(&new, &["name"])), made("Organization")),
        op("get", "/v1/organizations/{org}", "getOrganization", org, "Get an organization by its id or short name", None, one("Organization")),
        op("patch", "/v1/organizations/{org}", "updateOrganization", org, "Change an organization", Some(object(&details(), &[])), one("Organization")),
        op("delete", "/v1/organizations/{org}", "deleteOrganization", org, "Delete an organization for good", None, NOTHING),
        Op { query: const { &[("query", "string", "Part of a name or address."), LIMIT, OFFSET] }, ..op("get", "/v1/organizations/{org}/members", "listMembers", org, "List the people in an organization", None, (200, Some(page_of("Member")))) },
        op("post", "/v1/organizations/{org}/members", "addMember", org, "Add a user", Some(object(&[("user_id", text("")), role()], &["user_id"])), NOTHING),
        op("patch", "/v1/organizations/{org}/members/{user}", "updateMember", org, "Change someone's role", Some(object(&[role()], &["role"])), NOTHING),
        op("delete", "/v1/organizations/{org}/members/{user}", "removeMember", org, "Take someone out", None, NOTHING),
        op("get", "/v1/organizations/{org}/invitations", "listInvitations", org, "List invitations nobody has answered", None, rows("Invitation")),
        op("post", "/v1/organizations/{org}/invitations", "invite", org, "Invite people by email",
            Some(object(&[("emails", json!({ "type": "array", "items": { "type": "string" } })), role()], &["emails"])),
            (200, Some(json!({ "type": "object", "additionalProperties": true })))),
        op("delete", "/v1/organizations/{org}/invitations/{invitation}", "removeInvitation", org, "Take back an invitation", None, NOTHING),
        op("get", "/v1/organizations/{org}/domains", "listDomains", org, "List an organization's email domains", None, rows("EmailDomain")),
        op("post", "/v1/organizations/{org}/domains", "addDomain", org, "Add an email domain. The answer holds the DNS record that proves it.",
            Some(object(&[("domain", text("Such as acme.com.")), mode(), role()], &["domain"])), made("EmailDomain")),
        op("patch", "/v1/organizations/{org}/domains/{domain}", "updateDomain", org, "Change what happens for an email domain", Some(object(&[mode(), role()], &[])), one("EmailDomain")),
        op("delete", "/v1/organizations/{org}/domains/{domain}", "removeDomain", org, "Remove an email domain. People who joined stay.", None, NOTHING),
        op("post", "/v1/organizations/{org}/domains/{domain}/verify", "verifyDomain", org, "Look for the domain's DNS record", None, one("EmailDomain")),
        op("get", "/v1/organizations/{org}/teams", "listTeams", org, "List teams", None, rows("Team")),
        op("post", "/v1/organizations/{org}/teams", "createTeam", org, "Make a team",
            Some(object(&[("name", text("")), ("slug", text("What tokens call it. Made from the name when left out, and never changes."))], &["name"])), made("Team")),
        op("patch", "/v1/organizations/{org}/teams/{team}", "updateTeam", org, "Rename a team", Some(object(&[("name", text(""))], &["name"])), one("Team")),
        op("delete", "/v1/organizations/{org}/teams/{team}", "deleteTeam", org, "Delete a team. Its people stay in the organization.", None, NOTHING),
        op("put", "/v1/organizations/{org}/teams/{team}/members/{user}", "addTeamMember", org, "Put someone in a team", None, NOTHING),
        op("delete", "/v1/organizations/{org}/teams/{team}/members/{user}", "removeTeamMember", org, "Take someone out of a team", None, NOTHING),
    ]);
    all
}

fn document() -> Value {
    let mut paths: Map<String, Value> = Map::new();
    let error = |says: &str| json!({ "description": says, "content": { "application/json": { "schema": schema("Error") } } });
    for op in operations() {
        let named = op
            .path
            .split('{')
            .skip(1)
            .filter_map(|rest| rest.split('}').next());
        let mut takes: Vec<Value> = named
            .map(|name| {
                json!({ "name": name, "in": "path", "required": true, "schema": { "type": "string" } })
            })
            .collect();
        takes.extend(op.query.iter().map(|(name, kind, says)| {
            json!({ "name": name, "in": "query", "description": says, "schema": { "type": kind } })
        }));
        let mut answer = json!({ "description": "Done" });
        if let Some(body) = op.gives.1 {
            answer["content"] = json!({ "application/json": { "schema": body } });
        }
        let mut described = json!({
            "operationId": op.id,
            "tags": [op.tag],
            "summary": op.says,
            "parameters": takes,
            "responses": {
                "400": error("Something in the request isn't right."),
                "401": error("The secret key is missing or wrong."),
                "404": error("There's no such thing in this app."),
            },
        });
        described["responses"][op.gives.0.to_string()] = answer;
        if let Some(body) = op.takes {
            described["requestBody"] =
                json!({ "required": true, "content": { "application/json": { "schema": body } } });
        }
        let at = paths.entry(op.path).or_insert_with(|| json!({}));
        at[op.method] = described;
    }
    json!({
        "openapi": "3.1.0",
        "info": {
            "title": "Multivrs Auth",
            "version": "1",
            "description": "Read and manage your app's users, sessions and organizations from your server.",
        },
        "servers": [{
            "url": "https://{app}.auth.multivrs.app",
            "description": "Your app's Auth address. Your own domain works too.",
            "variables": { "app": { "default": "your-app" } },
        }],
        "security": [{ "secretKey": [] }],
        "paths": paths,
        "components": {
            "securitySchemes": { "secretKey": {
                "type": "http",
                "scheme": "bearer",
                "description": "Your app's secret key, which starts with sk_. Only ever on your server.",
            } },
            "schemas": schemas(),
        },
    })
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use super::*;

    /// Every path of the server API is written down, and nothing else is.
    #[test]
    fn says_what_the_routes_do() {
        let tidy = |path: &str| -> String {
            let parts = path.split('/');
            let tidied = parts.map(|part| if part.starts_with('{') { "{}" } else { part });
            tidied.collect::<Vec<_>>().join("/")
        };
        let mut real = BTreeSet::new();
        let sources = [
            include_str!("routes/server.rs"),
            include_str!("routes/organizations.rs"),
            include_str!("routes/groups.rs"),
        ];
        for source in sources {
            let start = source.find("pub fn router()").unwrap();
            let router = &source[start..start + source[start..].find("\n}").unwrap()];
            for text in router.split('"').skip(1).step_by(2) {
                let path = text
                    .replace("{{", "{")
                    .replace("}}", "}")
                    .replace("{base}", "/v1/organizations")
                    .replace("{one}", "/v1/organizations/{org}");
                if path.starts_with("/v1/") {
                    real.insert(tidy(&path));
                }
            }
        }
        real.insert("/v1/organizations".into());
        let written: BTreeSet<String> = operations().iter().map(|op| tidy(op.path)).collect();
        assert_eq!(real, written);
    }

    #[test]
    fn every_name_in_it_means_something() {
        let document = document();
        let text = document.to_string();
        for name in text.split("#/components/schemas/").skip(1) {
            let name = name.split('"').next().unwrap();
            assert!(
                document["components"]["schemas"][name].is_object(),
                "{name}"
            );
        }
        let all = operations();
        let ids: BTreeSet<_> = all.iter().map(|op| op.id).collect();
        assert_eq!(ids.len(), all.len());
    }
}
