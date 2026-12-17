//! Markup for the hosted pages. Plain HTML forms that work without
//! JavaScript; `assets/auth.js` adds the finishing touches.

use axum::response::Html;
use chrono::{DateTime, Utc};

use crate::apps::App;
use crate::html::{esc, hidden, q};
use crate::providers::Provider;
use crate::routes::assets;
use crate::sessions::Session;
use crate::users::{Identity, User};

/// What every hosted page needs to know.
pub struct Ctx<'a> {
    pub app: &'a App,
    pub csrf: &'a str,
    pub return_to: &'a str,
}

impl Ctx<'_> {
    fn hidden(&self) -> String {
        format!(
            "{}{}",
            hidden("csrf", self.csrf),
            hidden("return_to", self.return_to)
        )
    }

    fn back(&self) -> String {
        esc(&q(self.return_to))
    }
}

// ------------------------------------------------------------------ icons

pub mod icon {
    pub const GOOGLE: &str = r##"<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.76h3.56c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.56-2.76c-.99.66-2.25 1.06-3.72 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23z"/><path fill="#FBBC05" d="M5.84 14.11A6.6 6.6 0 0 1 5.49 12c0-.73.13-1.44.35-2.11V7.05H2.18A11 11 0 0 0 1 12c0 1.78.43 3.45 1.18 4.95l3.66-2.84z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1A11 11 0 0 0 2.18 7.05l3.66 2.84C6.71 7.31 9.14 5.38 12 5.38z"/></svg>"##;
    pub const GITHUB: &str = r#"<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.34c-2.23.48-2.7-1.07-2.7-1.07-.36-.92-.89-1.17-.89-1.17-.73-.5.05-.49.05-.49.81.06 1.23.83 1.23.83.72 1.23 1.88.87 2.34.67.07-.52.28-.87.51-1.07-1.78-.2-3.65-.89-3.65-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.28.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8 8 0 0 0 8 0z"/></svg>"#;

    fn stroke(paths: &str) -> String {
        format!(
            "<svg viewBox=\"0 0 24 24\" width=\"18\" height=\"18\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\">{paths}</svg>"
        )
    }
    pub fn arrow() -> String {
        stroke(r#"<path d="M5 12h14M13 6l6 6-6 6"/>"#).replace("<svg ", "<svg class=\"arrow\" ")
    }
    pub fn mail() -> String {
        stroke(r#"<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m4 7 8 6 8-6"/>"#)
    }
    pub fn key() -> String {
        stroke(r#"<circle cx="8" cy="15" r="4"/><path d="m11 12 8-8M16 7l3 3M14 9l2 2"/>"#)
    }
    pub fn lock() -> String {
        stroke(
            r#"<rect x="4" y="10.5" width="16" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>"#,
        )
    }
    pub fn eye() -> String {
        stroke(r#"<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>"#)
            .replace("<svg ", "<svg class=\"show\" ")
    }
    pub fn eye_off() -> String {
        stroke(r#"<path d="M10.6 5.6A9.8 9.8 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.3 3.1M6.5 6.9C3.9 8.6 2.5 12 2.5 12S6 18.5 12 18.5a9.3 9.3 0 0 0 4.7-1.3M3 3l18 18M9.9 9.9a3 3 0 0 0 4.2 4.2"/>"#)
            .replace("<svg ", "<svg class=\"hide\" ")
    }
    pub fn alert() -> String {
        stroke(r#"<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5h.01"/>"#)
    }
    pub fn check() -> String {
        stroke(r#"<circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.8 2.7L16 9.5"/>"#)
    }
    pub fn tick() -> String {
        stroke(r#"<path d="m5 12.5 4.5 4.5L19 7.5"/>"#)
    }
    pub fn laptop() -> String {
        stroke(r#"<rect x="4" y="5" width="16" height="11" rx="2"/><path d="M2 19h20"/>"#)
    }
    pub fn phone() -> String {
        stroke(r#"<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>"#)
    }
    pub fn trash() -> String {
        stroke(
            r#"<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>"#,
        )
    }
    pub fn shield() -> String {
        stroke(
            r#"<path d="M12 3 4.5 6v5.5c0 4.5 3.2 8.3 7.5 9.5 4.3-1.2 7.5-5 7.5-9.5V6z"/><path d="m9 12 2.2 2.2L15.5 10"/>"#,
        )
    }
    pub fn signout() -> String {
        stroke(r#"<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l-4-4 4-4M6 12h10"/>"#)
    }
    pub fn link_broken() -> String {
        stroke(
            r#"<path d="M9.5 14.5 14.5 9.5M8 11l-2 2a3.5 3.5 0 0 0 5 5l2-2M16 13l2-2a3.5 3.5 0 0 0-5-5l-2 2"/>"#,
        )
    }
    pub const MULTIVRS: &str = r#"<svg viewBox="0 0 100 100" width="13" height="13" aria-hidden="true"><path d="M14 78 L38 26 L50 52 L62 26 L86 78" fill="none" stroke="currentColor" stroke-width="13" stroke-linejoin="round" stroke-linecap="round"/></svg>"#;
}

fn provider_icon(provider: Provider) -> &'static str {
    match provider {
        Provider::Google => icon::GOOGLE,
        Provider::GitHub => icon::GITHUB,
    }
}

// ------------------------------------------------------------------ layout

fn document(app: Option<&App>, title: &str, body: &str) -> Html<String> {
    let body_class = if body.contains("class=\"banner error\"") {
        " class=\"again\""
    } else {
        ""
    };
    let (style, name) = match app {
        Some(app) => (
            format!(
                " style=\"--brand:{};--brand-ink:{}\"",
                app.brand_color(),
                app.brand_ink()
            ),
            format!(" · {}", esc(app.display_name())),
        ),
        None => (String::new(), String::new()),
    };
    let v = assets::version();
    Html(format!(
        "<!doctype html><html lang=\"en\"{style}><head><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">\
         <meta name=\"robots\" content=\"noindex\"><meta name=\"referrer\" content=\"strict-origin-when-cross-origin\">\
         <title>{}{name}</title>\
         <link rel=\"preload\" href=\"/_mv/geist-latin.woff2\" as=\"font\" type=\"font/woff2\" crossorigin>\
         <link rel=\"stylesheet\" href=\"/_mv/auth.css?v={v}\"><script src=\"/_mv/auth.js?v={v}\" defer></script>\
         </head><body{body_class}>{body}</body></html>",
        esc(title)
    ))
}

fn mark(app: &App) -> String {
    match app.settings.branding.logo_url.as_deref() {
        Some(url) if url.starts_with("https://") => {
            format!(
                "<img class=\"mark\" src=\"{}\" alt=\"{}\" width=\"44\" height=\"44\">",
                esc(url),
                esc(app.display_name())
            )
        }
        _ => format!(
            "<div class=\"mark\" aria-hidden=\"true\">{}</div>",
            esc(&app
                .display_name()
                .chars()
                .next()
                .unwrap_or('A')
                .to_uppercase()
                .to_string())
        ),
    }
}

fn secured(app: &App) -> String {
    if app.settings.branding.hide_badge {
        return String::new();
    }
    format!(
        "<footer class=\"foot rise\" style=\"--i:4\"><a class=\"secured\" href=\"https://multivrs.space\" target=\"_blank\" rel=\"noopener\">\
         Secured by {} <strong>Multivrs</strong></a></footer>",
        icon::MULTIVRS
    )
}

/// The centred layout every sign-in page shares: header on the page,
/// actions in the panel, a line under it, and the footer.
fn auth_page(app: &App, title: &str, head: &str, panel: &str, after: &str) -> Html<String> {
    document(
        Some(app),
        title,
        &format!(
            "<div class=\"shell\"><main class=\"stack\">\
             <header class=\"head rise\" style=\"--i:0\">{head}</header>\
             <section class=\"panel rise\" style=\"--i:1\">{panel}</section>\
             {}</main>{}</div>",
            if after.is_empty() {
                String::new()
            } else {
                format!("<p class=\"after rise\" style=\"--i:2\">{after}</p>")
            },
            secured(app)
        ),
    )
}

fn heading(app: &App, title: &str, lede: &str) -> String {
    format!(
        "{}<h1>{}</h1><p class=\"lede\">{lede}</p>",
        mark(app),
        esc(title)
    )
}

fn badge_heading(glyph: &str, title: &str, lede: &str) -> String {
    format!(
        "<div class=\"icon-badge\" aria-hidden=\"true\">{glyph}</div><h1>{}</h1><p class=\"lede\">{lede}</p>",
        esc(title)
    )
}

pub fn error_banner(message: Option<&str>) -> String {
    message
        .map(|m| {
            format!(
                "<div class=\"banner error\" role=\"alert\">{}<span>{}</span></div>",
                icon::alert(),
                esc(m)
            )
        })
        .unwrap_or_default()
}

pub fn notice_banner(message: Option<&str>) -> String {
    message
        .map(|m| {
            format!(
                "<div class=\"banner notice\" role=\"status\">{}<span>{}</span></div>",
                icon::check(),
                esc(m)
            )
        })
        .unwrap_or_default()
}

fn primary(label: &str) -> String {
    format!(
        "<button class=\"button primary\" type=\"submit\"><span>{}</span>{}<span class=\"spinner\" aria-hidden=\"true\"></span></button>",
        esc(label),
        icon::arrow()
    )
}

fn email_field(value: &str, autofocus: bool) -> String {
    format!(
        "<div class=\"field\"><label for=\"email\">Email address</label>\
         <input id=\"email\" name=\"email\" type=\"email\" autocomplete=\"email\" inputmode=\"email\" spellcheck=\"false\" \
         autocapitalize=\"none\" placeholder=\"you@example.com\" required value=\"{}\"{}></div>",
        esc(value),
        if autofocus { " autofocus" } else { "" }
    )
}

fn password_input(id: &str, name: &str, autocomplete: &str, extra: &str) -> String {
    format!(
        "<div class=\"secret\"><input id=\"{id}\" name=\"{name}\" type=\"password\" autocomplete=\"{autocomplete}\" {extra}>\
         <button class=\"reveal\" type=\"button\" data-reveal=\"{id}\" aria-pressed=\"false\" aria-label=\"Show password\">{}{}</button></div>",
        icon::eye(),
        icon::eye_off()
    )
}

/// A new password with its length rule and a strength meter.
fn new_password_field(id: &str, name: &str, label: &str, min: usize) -> String {
    format!(
        "<div class=\"field\"><label for=\"{id}\">{label}</label>{}\
         <div class=\"meter\" data-meter=\"{id}\" data-min=\"{min}\" data-score=\"0\" aria-hidden=\"true\"><i></i><i></i><i></i><i></i></div>\
         <ul class=\"rules\"><li data-rule-for=\"{id}\">At least {min} characters</li><li>Checked against known breaches</li></ul></div>",
        password_input(
            id,
            name,
            "new-password",
            &format!("minlength=\"{min}\" required")
        )
    )
}

fn providers(ctx: &Ctx, last_used: Option<&str>, link: bool) -> String {
    let enabled: Vec<Provider> = Provider::ALL
        .into_iter()
        .filter(|p| p.enabled(ctx.app))
        .collect();
    if enabled.is_empty() {
        return String::new();
    }
    let two = enabled.len() == 2;
    let buttons: String = enabled
        .iter()
        .map(|provider| {
            let label = if two { provider.label().to_string() } else { format!("Continue with {}", provider.label()) };
            let tag = if last_used == Some(provider.as_str()) { "<span class=\"tag\">Last used</span>" } else { "" };
            format!(
                "<a class=\"provider\" href=\"/oauth/{}/start?return_to={}{}\">{}<span>{label}</span>{tag}<span class=\"spinner\" aria-hidden=\"true\"></span></a>",
                provider.as_str(),
                ctx.back(),
                if link { "&amp;link=1" } else { "" },
                provider_icon(*provider),
            )
        })
        .collect();
    format!(
        "<div class=\"providers{}\">{buttons}</div>",
        if two { " two" } else { "" }
    )
}

// ------------------------------------------------------------------ sign in

pub fn sign_in(
    ctx: &Ctx,
    email: &str,
    error: Option<&str>,
    notice: Option<&str>,
    last_used: Option<&str>,
) -> Html<String> {
    let app = ctx.app;
    let methods = &app.settings.methods;
    let social = providers(ctx, last_used, false);
    let mut panel = format!("{}{}{social}", error_banner(error), notice_banner(notice));
    if methods.password || methods.email_code {
        if !social.is_empty() {
            panel.push_str("<div class=\"divider\">or</div>");
        }
        let last_tag = |method: &str| {
            if last_used == Some(method) {
                "<span class=\"tag\">Last used</span>"
            } else {
                ""
            }
        };
        let mut form = format!(
            "<form method=\"post\" action=\"{}\" novalidate>{}{}",
            if methods.password {
                "/sign-in"
            } else {
                "/sign-in/code"
            },
            ctx.hidden(),
            email_field(email, social.is_empty() && email.is_empty())
        );
        if methods.password {
            form.push_str(&format!(
                "<div class=\"field\"><div class=\"label-row\"><label for=\"password\">Password</label>\
                 <a href=\"/forgot-password?return_to={}\">Forgot password?</a></div>{}</div>\
                 <div style=\"position:relative\">{}{}</div>",
                ctx.back(),
                password_input(
                    "password",
                    "password",
                    "current-password",
                    if email.is_empty() { "" } else { "autofocus" }
                ),
                primary("Continue"),
                last_tag("password"),
            ));
            if methods.email_code {
                form.push_str(&format!(
                    "<button class=\"text-button\" type=\"submit\" formaction=\"/sign-in/code\" style=\"position:relative\">{}<span>Email me a sign-in code instead</span>{}<span class=\"spinner\" aria-hidden=\"true\"></span></button>",
                    icon::mail(),
                    last_tag("email_code"),
                ));
            }
        } else {
            form.push_str(&format!(
                "<div style=\"position:relative\">{}{}</div>",
                primary("Email me a sign-in code"),
                last_tag("email_code")
            ));
        }
        form.push_str("</form>");
        panel.push_str(&form);
    }
    auth_page(
        app,
        "Sign in",
        &heading(
            app,
            &format!("Sign in to {}", app.display_name()),
            "Welcome back. Choose how you'd like to continue.",
        ),
        &panel,
        &format!(
            "New to {}? <a href=\"/sign-up?return_to={}\">Create an account</a>",
            esc(app.display_name()),
            ctx.back()
        ),
    )
}

// ------------------------------------------------------------------ sign up

pub fn sign_up(ctx: &Ctx, email: &str, name: &str, error: Option<&str>) -> Html<String> {
    let app = ctx.app;
    let methods = &app.settings.methods;
    let social = providers(ctx, None, false);
    let mut panel = format!("{}{social}", error_banner(error));
    if (methods.password || methods.email_code) && !social.is_empty() {
        panel.push_str("<div class=\"divider\">or</div>");
    }
    if methods.password {
        let min = app.settings.password.min_length.max(8);
        panel.push_str(&format!(
            "<form method=\"post\" action=\"/sign-up\">{}\
             <div class=\"field\"><label for=\"name\">Name <span class=\"optional\">(optional)</span></label>\
             <input id=\"name\" name=\"name\" type=\"text\" autocomplete=\"name\" maxlength=\"100\" value=\"{}\"></div>\
             {}{}{}</form>",
            ctx.hidden(),
            esc(name),
            email_field(email, false),
            new_password_field("password", "password", "Password", min),
            primary("Create account"),
        ));
    } else if methods.email_code {
        panel.push_str(&format!(
            "<form method=\"post\" action=\"/sign-in/code\">{}{}{}</form>",
            ctx.hidden(),
            email_field(email, social.is_empty()),
            primary("Email me a code")
        ));
    }
    auth_page(
        app,
        "Create your account",
        &heading(
            app,
            "Create your account",
            &format!(
                "Get started with {} in under a minute.",
                esc(app.display_name())
            ),
        ),
        &panel,
        &format!(
            "Already have an account? <a href=\"/sign-in?return_to={}\">Sign in</a>",
            ctx.back()
        ),
    )
}

// ------------------------------------------------------------------ codes

#[derive(Clone, Copy)]
pub enum CodeFor {
    SignIn,
    VerifyEmail,
}

fn otp_field(autosubmit: bool, invalid: bool) -> String {
    format!(
        "<div class=\"otp\" data-otp=\"{}\"{}><label class=\"visually-hidden\" for=\"code\">Six-digit code</label>\
         <input id=\"code\" name=\"code\" inputmode=\"numeric\" autocomplete=\"one-time-code\" pattern=\"[0-9 ]*\" maxlength=\"7\" required autofocus>\
         <div class=\"otp-slots\" aria-hidden=\"true\"><div class=\"slot\"></div><div class=\"slot\"></div><div class=\"slot\"></div>\
         <div class=\"otp-dash\"></div><div class=\"slot\"></div><div class=\"slot\"></div><div class=\"slot\"></div></div></div>",
        if autosubmit { "submit" } else { "manual" },
        if invalid { " data-invalid=\"1\"" } else { "" }
    )
}

pub fn code(
    ctx: &Ctx,
    kind: CodeFor,
    email: &str,
    error: Option<&str>,
    notice: Option<&str>,
) -> Html<String> {
    let (title, action, resend, lede) = match kind {
        CodeFor::SignIn => (
            "Check your email",
            "/sign-in/code/verify",
            "/sign-in/code",
            format!(
                "Enter the six-digit code we sent to <strong>{}</strong> to sign in.",
                esc(email)
            ),
        ),
        CodeFor::VerifyEmail => (
            "Verify your email",
            "/verify-email",
            "/verify-email/resend",
            format!(
                "Enter the six-digit code we sent to <strong>{}</strong> to confirm it's yours.",
                esc(email)
            ),
        ),
    };
    // A fresh page means a code just went out; wait out the resend cooldown.
    let countdown = if notice.is_none() && error.is_none() {
        "30"
    } else {
        "0"
    };
    let panel = format!(
        "{}{}<form method=\"post\" action=\"{action}\">{}{}{}{}</form>\
         <form method=\"post\" action=\"{resend}\" style=\"margin-top:10px\">{}{}\
         <button class=\"text-button\" type=\"submit\" data-countdown=\"{countdown}\"><span data-label>Send a new code</span><span class=\"spinner\" aria-hidden=\"true\"></span></button></form>",
        error_banner(error),
        notice_banner(notice),
        ctx.hidden(),
        hidden("email", email),
        otp_field(true, error.is_some()),
        primary("Continue"),
        ctx.hidden(),
        hidden("email", email),
    );
    auth_page(
        ctx.app,
        title,
        &badge_heading(&icon::mail(), title, &lede),
        &panel,
        &format!(
            "Wrong address? <a href=\"/sign-in?fresh=1&amp;return_to={}\">Use a different email</a>",
            ctx.back()
        ),
    )
}

// ------------------------------------------------------------------ passwords

pub fn forgot(ctx: &Ctx, email: &str, error: Option<&str>) -> Html<String> {
    let panel = format!(
        "{}<form method=\"post\" action=\"/forgot-password\">{}{}{}</form>",
        error_banner(error),
        ctx.hidden(),
        email_field(email, true),
        primary("Send reset code")
    );
    auth_page(
        ctx.app,
        "Reset your password",
        &badge_heading(
            &icon::key(),
            "Reset your password",
            "Enter your email and we'll send you a code to choose a new password.",
        ),
        &panel,
        &format!(
            "Remembered it? <a href=\"/sign-in?return_to={}\">Back to sign in</a>",
            ctx.back()
        ),
    )
}

pub fn reset(ctx: &Ctx, email: &str, error: Option<&str>) -> Html<String> {
    let min = ctx.app.settings.password.min_length.max(8);
    let panel = format!(
        "{}<form method=\"post\" action=\"/reset-password\">{}{}\
         <div class=\"field\"><span class=\"label\">Reset code</span>{}</div>{}{}</form>",
        error_banner(error),
        ctx.hidden(),
        hidden("email", email),
        otp_field(false, error.is_some()),
        new_password_field("password", "password", "New password", min),
        primary("Reset password"),
    );
    auth_page(
        ctx.app,
        "Choose a new password",
        &badge_heading(
            &icon::lock(),
            "Choose a new password",
            &format!(
                "If <strong>{}</strong> has an account, a reset code is on its way.",
                esc(email)
            ),
        ),
        &panel,
        &format!(
            "No code? <a href=\"/forgot-password?return_to={}\">Send another</a>",
            ctx.back()
        ),
    )
}

// ------------------------------------------------------------------ account

pub struct AccountView<'a> {
    pub user: &'a User,
    pub identities: &'a [Identity],
    pub sessions: &'a [Session],
    pub current_session: &'a str,
    pub error: Option<&'a str>,
    pub notice: Option<&'a str>,
}

fn initials(user: &User) -> String {
    let source = user
        .name
        .as_deref()
        .filter(|n| !n.trim().is_empty())
        .or(user.email.as_deref())
        .unwrap_or("?");
    let mut letters: String = source
        .split(|c: char| c.is_whitespace() || c == '@' || c == '.')
        .filter(|part| !part.is_empty())
        .take(2)
        .filter_map(|part| part.chars().next())
        .collect();
    if user.name.as_deref().is_none_or(|n| n.trim().is_empty()) {
        letters.truncate(1);
    }
    letters.to_uppercase()
}

pub fn ago(when: DateTime<Utc>) -> String {
    let seconds = (Utc::now() - when).num_seconds().max(0);
    match seconds {
        0..=119 => "Active now".into(),
        120..=3599 => format!("{} minutes ago", seconds / 60),
        3600..=7199 => "1 hour ago".into(),
        7200..=86_399 => format!("{} hours ago", seconds / 3600),
        86_400..=172_799 => "Yesterday".into(),
        172_800..=604_799 => format!("{} days ago", seconds / 86_400),
        _ => when.format("%-d %b %Y").to_string(),
    }
}

pub struct Device {
    pub name: String,
    pub mobile: bool,
}

pub fn device(user_agent: Option<&str>) -> Device {
    let ua = user_agent.unwrap_or("");
    let browser = if ua.contains("Edg/") {
        "Edge"
    } else if ua.contains("Firefox/") {
        "Firefox"
    } else if ua.contains("Chrome/") {
        "Chrome"
    } else if ua.contains("Safari/") {
        "Safari"
    } else {
        "Browser"
    };
    let (system, mobile) = if ua.contains("iPhone") {
        (" on iPhone", true)
    } else if ua.contains("iPad") {
        (" on iPad", true)
    } else if ua.contains("Android") {
        (" on Android", true)
    } else if ua.contains("Mac OS X") {
        (" on macOS", false)
    } else if ua.contains("Windows") {
        (" on Windows", false)
    } else if ua.contains("Linux") {
        (" on Linux", false)
    } else {
        ("", false)
    };
    Device {
        name: format!("{browser}{system}"),
        mobile,
    }
}

fn small_post(action: &str, csrf: &str, label: &str, class: &str) -> String {
    format!(
        "<form method=\"post\" action=\"{action}\">{}<button class=\"button small {class}\" type=\"submit\"><span>{}</span><span class=\"spinner\" aria-hidden=\"true\"></span></button></form>",
        hidden("csrf", csrf),
        esc(label)
    )
}

pub fn account(app: &App, csrf: &str, view: AccountView) -> Html<String> {
    let user = view.user;
    let display = user
        .name
        .as_deref()
        .filter(|n| !n.trim().is_empty())
        .unwrap_or("Your account");
    let email = user.email.as_deref().unwrap_or("");
    let avatar = match user.image_url.as_deref() {
        Some(url) if url.starts_with("https://") => {
            format!(
                "<img class=\"avatar\" src=\"{}\" alt=\"\" width=\"64\" height=\"64\" referrerpolicy=\"no-referrer\">",
                esc(url)
            )
        }
        _ => format!(
            "<div class=\"avatar\" aria-hidden=\"true\">{}</div>",
            esc(&initials(user))
        ),
    };
    let verified = if user.email_verified {
        format!(
            "<span class=\"pill good\" data-verified=\"true\">{}Verified</span>",
            icon::tick()
        )
    } else {
        "<span class=\"pill warn\" data-verified=\"false\">Not verified</span>".to_string()
    };

    // Profile
    let profile = format!(
        "<section class=\"card rise\" style=\"--i:1\"><div class=\"card-head\"><h2>Profile</h2><p>How you appear in {}.</p></div>\
         <div class=\"card-body\"><form method=\"post\" action=\"/account/profile\">{}\
         <div class=\"grid-2\"><div class=\"field\"><label for=\"name\">Name</label><input id=\"name\" name=\"name\" type=\"text\" autocomplete=\"name\" maxlength=\"100\" value=\"{}\"></div>\
         <div class=\"field\"><label for=\"image_url\">Picture URL <span class=\"optional\">(optional)</span></label><input id=\"image_url\" name=\"image_url\" type=\"url\" placeholder=\"https://\" value=\"{}\"></div></div>\
         <div class=\"actions\"><button class=\"button small primary\" type=\"submit\"><span>Save changes</span><span class=\"spinner\" aria-hidden=\"true\"></span></button></div></form></div></section>",
        esc(app.display_name()),
        hidden("csrf", csrf),
        esc(user.name.as_deref().unwrap_or("")),
        esc(user.image_url.as_deref().unwrap_or("")),
    );

    // Sign-in methods
    let has_password = view.identities.iter().any(|i| i.kind == "password");
    let mut rows = String::new();
    rows.push_str(&format!(
        "<div class=\"row\"><div class=\"glyph\">{}</div><div class=\"grow\"><div class=\"title\">Email</div><div class=\"sub\">{}</div></div>{}</div>",
        icon::mail(),
        esc(email),
        if app.settings.methods.email_code { "<span class=\"pill plain\">Sign-in codes on</span>" } else { "" }
    ));
    if app.settings.methods.password {
        let form = if has_password {
            format!(
                "<div class=\"field\"><label for=\"current_password\">Current password</label>{}</div>{}",
                password_input(
                    "current_password",
                    "current_password",
                    "current-password",
                    "required"
                ),
                new_password_field(
                    "new_password",
                    "new_password",
                    "New password",
                    app.settings.password.min_length.max(8)
                )
            )
        } else {
            new_password_field(
                "new_password",
                "new_password",
                "New password",
                app.settings.password.min_length.max(8),
            )
        };
        rows.push_str(&format!(
            "<details class=\"fold\"><summary class=\"row\"><div class=\"glyph\">{}</div><div class=\"grow\"><div class=\"title\">Password</div>\
             <div class=\"sub\">{}</div></div><span class=\"button small quiet\">{}</span></summary>\
             <div class=\"fold-body\"><form method=\"post\" action=\"/account/password\">{}{form}\
             <div class=\"actions\"><button class=\"button small primary\" type=\"submit\"><span>Save password</span><span class=\"spinner\" aria-hidden=\"true\"></span></button></div></form></div></details>",
            icon::lock(),
            if has_password { "Set. Changing it signs out your other devices." } else { "Not set. Add one to sign in without a code." },
            if has_password { "Change" } else { "Set" },
            hidden("csrf", csrf),
        ));
    }
    for identity in view.identities.iter().filter(|i| i.kind != "password") {
        let provider = Provider::parse(&identity.kind);
        rows.push_str(&format!(
            "<div class=\"row\"><div class=\"glyph\">{}</div><div class=\"grow\"><div class=\"title\">{}<span class=\"pill good\">{}Connected</span></div><div class=\"sub\">{}</div></div>{}</div>",
            provider.map(provider_icon).unwrap_or(""),
            provider.map(Provider::label).unwrap_or("Account"),
            icon::tick(),
            esc(identity.email.as_deref().unwrap_or("")),
            small_post(&format!("/account/identities/{}/unlink", esc(&identity.id)), csrf, "Disconnect", "quiet"),
        ));
    }
    for provider in Provider::ALL.into_iter().filter(|p| p.enabled(app)) {
        if view.identities.iter().any(|i| i.kind == provider.as_str()) {
            continue;
        }
        rows.push_str(&format!(
            "<div class=\"row\"><div class=\"glyph\">{}</div><div class=\"grow\"><div class=\"title\">{}</div><div class=\"sub\">Not connected</div></div>\
             <a class=\"button small quiet\" href=\"/oauth/{}/start?link=1&amp;return_to=%2Faccount\">Connect</a></div>",
            provider_icon(provider),
            provider.label(),
            provider.as_str()
        ));
    }
    let security = format!(
        "<section class=\"card rise\" style=\"--i:2\"><div class=\"card-head\"><h2>Sign-in methods</h2><p>The ways you can get into your account.</p></div>\
         <div class=\"rows\" style=\"padding-top:8px\">{rows}</div></section>"
    );

    // Devices
    let mut devices = String::new();
    for session in view.sessions {
        let this = session.id == view.current_session;
        let device = device(session.user_agent.as_deref());
        devices.push_str(&format!(
            "<div class=\"row\"><div class=\"glyph\">{}</div><div class=\"grow\"><div class=\"title\">{}{}</div><div class=\"sub\">{}{}</div></div>{}</div>",
            if device.mobile { icon::phone() } else { icon::laptop() },
            esc(&device.name),
            if this { "<span class=\"pill plain\">This device</span>" } else { "" },
            if this { "Active now".to_string() } else { ago(session.last_active_at) },
            session.ip.as_deref().map(|ip| format!(" · {}", esc(ip))).unwrap_or_default(),
            if this {
                String::new()
            } else {
                small_post(&format!("/account/sessions/{}/revoke", esc(&session.id)), csrf, "Sign out", "quiet")
            }
        ));
    }
    let others = if view.sessions.len() > 1 {
        format!(
            "<div class=\"card-body\" style=\"border-top:1px solid var(--line);padding-top:16px\"><div class=\"actions\">{}</div></div>",
            small_post(
                "/account/sessions/revoke-others",
                csrf,
                "Sign out of all other devices",
                "quiet"
            )
        )
    } else {
        String::new()
    };
    let devices = format!(
        "<section class=\"card rise\" style=\"--i:3\"><div class=\"card-head\"><h2>Devices</h2><p>Where you're signed in right now.</p></div>\
         <div class=\"rows\" style=\"padding-top:8px\">{devices}</div>{others}</section>"
    );

    // Delete
    let danger = format!(
        "<section class=\"card danger-zone rise\" style=\"--i:4\"><details class=\"fold\"><summary class=\"row\"><div class=\"glyph\">{}</div>\
         <div class=\"grow\"><div class=\"title\">Delete account</div><div class=\"sub\">Permanently remove your account and everything in it.</div></div>\
         <span class=\"button small quiet\">Delete…</span></summary>\
         <div class=\"fold-body\"><form method=\"post\" action=\"/account/delete\">{}\
         <div class=\"field\"><label for=\"confirm\">Type <strong>delete</strong> to confirm</label><input id=\"confirm\" name=\"confirm\" type=\"text\" autocomplete=\"off\" spellcheck=\"false\" required></div>\
         <div class=\"actions\"><button class=\"button small danger-button\" type=\"submit\" data-confirm=\"confirm\"><span>Delete my account</span><span class=\"spinner\" aria-hidden=\"true\"></span></button></div></form></div></details></section>",
        icon::trash(),
        hidden("csrf", csrf),
    );

    let body = format!(
        "<div class=\"account-shell\"><header class=\"topbar rise\" style=\"--i:0\"><div class=\"who\">{}<span>{}</span></div>\
         <form method=\"post\" action=\"/sign-out\">{}<button class=\"button small quiet\" type=\"submit\">{}<span>Sign out</span><span class=\"spinner\" aria-hidden=\"true\"></span></button></form></header>\
         <main class=\"account\">{}{}\
         <div class=\"profile rise\" style=\"--i:0\">{avatar}<div><h1>{}</h1><div class=\"meta\"><span>{}</span>{verified}</div></div></div>\
         {profile}{security}{devices}{danger}</main>{}</div>",
        mark(app),
        esc(app.display_name()),
        hidden("csrf", csrf),
        icon::signout(),
        error_banner(view.error),
        notice_banner(view.notice),
        esc(display),
        esc(email),
        secured(app),
    );
    document(Some(app), "Your account", &body)
}

/// A page for a problem the user cannot fix from here.
pub fn problem(title: &str, message: &str) -> Html<String> {
    document(
        None,
        title,
        &format!(
            "<div class=\"shell\"><main class=\"stack\"><header class=\"head rise\">\
             <div class=\"icon-badge\" aria-hidden=\"true\">{}</div><h1>{}</h1><p class=\"lede\">{}</p></header></main></div>",
            icon::shield(),
            esc(title),
            esc(message)
        ),
    )
}
