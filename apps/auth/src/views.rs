//! Markup for the hosted pages. Plain HTML forms that work without
//! JavaScript; `assets/auth.js` adds the finishing touches.

use axum::response::Html;
use chrono::{DateTime, Utc};

use crate::apps::{App, Layout, SignUpMode, TwoFactor};
use crate::html::{esc, hidden, q};
use crate::passkeys::SavedPasskey;
use crate::providers::Provider;
use crate::routes::assets;
use crate::second_factor::Status;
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

    /// For forms a bot would want: where the app asks for it, the page script
    /// puts a solved puzzle in here before the form goes.
    fn guarded(&self) -> String {
        let proof = if self.app.settings.bot_protection {
            "<input type=\"hidden\" name=\"proof\" data-proof>"
        } else {
            ""
        };
        format!("{}{proof}", self.hidden())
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
    pub fn fingerprint() -> String {
        stroke(
            r#"<path d="M6.5 4.8A9 9 0 0 1 21 12v1.5M3 12a9 9 0 0 1 1-4.1M12 7.5A4.5 4.5 0 0 1 16.5 12c0 3-.3 5.6-1 8M7.5 12A4.5 4.5 0 0 1 9 8.6M12 12c0 3.8-.8 6.7-2 9M7.5 15.5c-.2 1.5-.6 2.9-1.2 4.2"/>"#,
        )
    }
    pub fn at() -> String {
        stroke(
            r#"<circle cx="12" cy="12" r="3.8"/><path d="M15.8 8.5V13a2.6 2.6 0 0 0 5.2 0v-1a9 9 0 1 0-3.6 7.2"/>"#,
        )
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

fn provider_icon(provider: &Provider) -> String {
    match (provider.id(), provider.icon()) {
        ("google", _) => icon::GOOGLE.into(),
        ("github", _) => icon::GITHUB.into(),
        (_, Some(icon)) => format!(
            "<svg viewBox=\"{}\" aria-hidden=\"true\"><path fill=\"{}\" d=\"{}\"/></svg>",
            icon.view_box,
            icon.color.as_deref().unwrap_or("currentColor"),
            icon.path
        ),
        _ => match provider
            .custom()
            .and_then(|custom| custom.icon_url.as_deref())
        {
            Some(url) => format!(
                "<img src=\"{}\" alt=\"\" width=\"18\" height=\"18\" referrerpolicy=\"no-referrer\">",
                esc(url)
            ),
            None => icon::key(),
        },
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
    let css = app
        .and_then(|app| app.settings.branding.custom_css.as_deref())
        // Checked when saved; once more here, where it matters.
        .filter(|css| !css.contains('<'))
        .map(|css| format!("<style>{css}</style>"))
        .unwrap_or_default();
    let v = assets::version();
    Html(format!(
        "<!doctype html><html lang=\"en\"{style}><head><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">\
         <meta name=\"robots\" content=\"noindex\"><meta name=\"referrer\" content=\"strict-origin-when-cross-origin\">\
         <title>{}{name}</title>\
         <link rel=\"preload\" href=\"/_mv/geist-latin.woff2\" as=\"font\" type=\"font/woff2\" crossorigin>\
         <link rel=\"stylesheet\" href=\"/_mv/auth.css?v={v}\"><script src=\"/_mv/auth.js?v={v}\" defer></script>\
         {css}</head><body{body_class}>{body}</body></html>",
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
    // Development pages always say so, so nobody mistakes them for the live ones.
    let development = if app.is_development() {
        "<span class=\"development\">Development</span>"
    } else {
        ""
    };
    if app.settings.branding.hide_badge {
        return match development {
            "" => String::new(),
            label => format!("<footer class=\"foot rise\" style=\"--i:4\">{label}</footer>"),
        };
    }
    format!(
        "<footer class=\"foot rise\" style=\"--i:4\">{development}<a class=\"secured\" href=\"https://multivrs.space\" target=\"_blank\" rel=\"noopener\">\
         Secured by {} <strong>Multivrs</strong></a></footer>",
        icon::MULTIVRS
    )
}

/// "Back to website", when the app says where that is.
fn home_link(app: &App) -> String {
    match app.settings.branding.home_url.as_deref() {
        Some(url) if url.starts_with("https://") => format!(
            "<a class=\"home\" href=\"{}\">{}<span>Back to website</span></a>",
            esc(url),
            icon::arrow()
        ),
        _ => String::new(),
    }
}

/// The app's own picture, or folds of light drawn from its colour.
fn artwork(app: &App) -> String {
    match app.settings.branding.image_url.as_deref() {
        Some(url) if url.starts_with("https://") => format!(
            "<img class=\"photo\" src=\"{}\" alt=\"\" referrerpolicy=\"no-referrer\">",
            esc(url)
        ),
        _ => "<div class=\"folds\" aria-hidden=\"true\"></div>".to_string(),
    }
}

/// Put a sign-in page's form into the layout the app chose.
fn laid_out(app: &App, shell: &str) -> String {
    let home = home_link(app);
    let branding = &app.settings.branding;
    match branding.layout {
        Layout::Centered => format!("{home}{shell}"),
        Layout::Cover => format!(
            "<div class=\"cover\"><div class=\"art\">{}</div>{home}{shell}</div>",
            artwork(app)
        ),
        Layout::Split => {
            let line = |tag: &str, text: Option<&str>| {
                text.map(|text| format!("<p class=\"{tag}\">{}</p>", esc(text)))
                    .unwrap_or_default()
            };
            format!(
                "<div class=\"split\"><aside class=\"art\">{}\
                 <div class=\"art-top\"><div class=\"who\">{}<span>{}</span></div>{home}</div>\
                 <div class=\"pitch\">{}{}</div></aside>\
                 <div class=\"side\">{home}{shell}</div></div>",
                artwork(app),
                mark(app),
                esc(app.display_name()),
                line("headline", branding.headline.as_deref()),
                line("tagline", branding.tagline.as_deref()),
            )
        }
    }
}

/// What every sign-in page shares: header on the page, actions in the panel,
/// a line under it, and the footer, in the app's layout.
fn auth_page(app: &App, title: &str, head: &str, panel: &str, after: &str) -> Html<String> {
    document(
        Some(app),
        title,
        &laid_out(
            app,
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

/// What people type first when signing in.
fn identifier_field(app: &App, value: &str, autofocus: bool) -> String {
    let methods = &app.settings.methods;
    let passkeys = if methods.passkey { " webauthn" } else { "" };
    let (label, kind, complete, example) = if methods.username {
        ("Email or username", "text", "username", "")
    } else {
        ("Email address", "email", "email", "you@example.com")
    };
    format!(
        "<div class=\"field\"><label for=\"email\">{label}</label>\
         <input id=\"email\" name=\"email\" type=\"{kind}\" autocomplete=\"{complete}{passkeys}\" spellcheck=\"false\" \
         autocapitalize=\"none\" placeholder=\"{example}\" required value=\"{}\"{}></div>",
        esc(value),
        if autofocus { " autofocus" } else { "" }
    )
}

fn username_field(value: &str) -> String {
    format!(
        "<div class=\"field\"><label for=\"username\">Username</label>\
         <input id=\"username\" name=\"username\" type=\"text\" autocomplete=\"username\" spellcheck=\"false\" autocapitalize=\"none\" \
         minlength=\"3\" maxlength=\"30\" required value=\"{}\"></div>",
        esc(value)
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
    let enabled = Provider::on(&ctx.app.settings);
    if enabled.is_empty() {
        return String::new();
    }
    // Side by side there's only room for the name.
    let short = enabled.len() > 1;
    let buttons: String = enabled
        .iter()
        .map(|provider| {
            let name = esc(provider.label());
            let label = if short { name } else { format!("Continue with {name}") };
            let tag = if last_used == Some(provider.id()) { "<span class=\"tag\">Last used</span>" } else { "" };
            format!(
                "<a class=\"provider\" href=\"/oauth/{}/start?return_to={}{}\">{}<span>{label}</span>{tag}<span class=\"spinner\" aria-hidden=\"true\"></span></a>",
                provider.id(),
                ctx.back(),
                if link { "&amp;link=1" } else { "" },
                provider_icon(provider),
            )
        })
        .collect();
    format!(
        "<div class=\"providers{}\">{buttons}</div>",
        if short { " two" } else { "" }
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
    let paused = app.paused_notice();
    let notice = notice.or(paused.as_deref());
    let mut panel = format!("{}{}{social}", error_banner(error), notice_banner(notice));
    let email_label = if methods.email_link {
        "Email me a sign-in link"
    } else {
        "Email me a sign-in code"
    };
    if methods.password || methods.emails() {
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
            ctx.guarded(),
            identifier_field(app, email, social.is_empty() && email.is_empty())
        );
        // One "Last used" tag covers codes and links: they share a button.
        let email_tag = format!("{}{}", last_tag("email_code"), last_tag("email_link"));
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
            if methods.emails() {
                form.push_str(&format!(
                    "<button class=\"text-button\" type=\"submit\" formaction=\"/sign-in/code\" style=\"position:relative\">{}<span>{email_label} instead</span>{email_tag}<span class=\"spinner\" aria-hidden=\"true\"></span></button>",
                    icon::mail(),
                ));
            }
        } else {
            form.push_str(&format!(
                "<div style=\"position:relative\">{}{email_tag}</div>",
                primary(email_label),
            ));
        }
        form.push_str("</form>");
        panel.push_str(&form);
    }
    if methods.passkey {
        panel.push_str(&passkey_button(ctx, last_used == Some("passkey")));
    }
    panel.push_str(&guest_button(ctx));
    panel.push_str(&legal_note(app));
    auth_page(
        app,
        "Sign in",
        &heading(
            app,
            &format!("Sign in to {}", app.display_name()),
            "Welcome back. Choose how you'd like to continue.",
        ),
        &panel,
        &match app.settings.restrictions.mode {
            SignUpMode::Restricted => {
                format!(
                    "New accounts on {} are by invitation.",
                    esc(app.display_name())
                )
            }
            mode => format!(
                "New to {}? <a href=\"/{}?return_to={}\">{}</a>",
                esc(app.display_name()),
                if mode == SignUpMode::Waitlist {
                    "waitlist"
                } else {
                    "sign-up"
                },
                ctx.back(),
                if mode == SignUpMode::Waitlist {
                    "Join the waitlist"
                } else {
                    "Create an account"
                }
            ),
        },
    )
}

/// Needs the page script, which shows it where the browser has passkeys.
fn passkey_button(ctx: &Ctx, last_used: bool) -> String {
    format!(
        "<div class=\"passkey\" data-passkey-sign-in data-csrf=\"{}\" data-return-to=\"{}\" hidden>\
         <div class=\"banner error\" role=\"alert\" hidden>{}<span></span></div>\
         <button class=\"text-button\" type=\"button\" style=\"position:relative\">{}<span>Use a passkey</span>{}<span class=\"spinner\" aria-hidden=\"true\"></span></button></div>",
        esc(ctx.csrf),
        esc(ctx.return_to),
        icon::alert(),
        icon::fingerprint(),
        if last_used {
            "<span class=\"tag\">Last used</span>"
        } else {
            ""
        },
    )
}

/// "Continue as guest", for apps that let people look around first.
fn guest_button(ctx: &Ctx) -> String {
    if !ctx.app.settings.methods.guest {
        return String::new();
    }
    format!(
        "<form method=\"post\" action=\"/sign-in/guest\" class=\"guest\">{}\
         <button class=\"text-button\" type=\"submit\" style=\"position:relative\"><span>Continue as a guest</span><span class=\"spinner\" aria-hidden=\"true\"></span></button></form>",
        ctx.guarded()
    )
}

/// The app's terms and privacy policy, as links in a sentence.
fn legal_links(app: &App) -> Option<String> {
    let legal = &app.settings.legal;
    let links: Vec<String> = [
        (&legal.terms_url, "Terms of Service"),
        (&legal.privacy_url, "Privacy Policy"),
    ]
    .into_iter()
    .filter_map(|(url, name)| {
        let url = url.as_deref()?;
        Some(format!(
            "<a href=\"{}\" target=\"_blank\" rel=\"noopener\">{name}</a>",
            esc(url)
        ))
    })
    .collect();
    (!links.is_empty()).then(|| links.join(" and "))
}

fn legal_note(app: &App) -> String {
    match legal_links(app) {
        Some(links) => format!("<p class=\"legal\">By continuing you agree to our {links}.</p>"),
        None => String::new(),
    }
}

fn terms_box(app: &App) -> String {
    match legal_links(app) {
        Some(links) if app.settings.legal.required => format!(
            "<label class=\"check\"><input type=\"checkbox\" name=\"accepts_terms\" value=\"1\" required><span>I agree to the {links}</span></label>"
        ),
        _ => String::new(),
    }
}

/// For people who got in some other way than the sign-up form.
pub fn terms(ctx: &Ctx) -> Html<String> {
    let app = ctx.app;
    let title = "Before you continue";
    auth_page(
        app,
        title,
        &heading(
            app,
            title,
            &format!(
                "{} asks everyone to agree to this first.",
                esc(app.display_name())
            ),
        ),
        &format!(
            "<form method=\"post\" action=\"/account/terms\">{}{}{}</form>",
            ctx.hidden(),
            terms_box(app),
            primary("Continue")
        ),
        &format!(
            "Not you? <a href=\"/sign-in?fresh=1&amp;return_to={}\">Use a different account</a>",
            ctx.back()
        ),
    )
}

// ------------------------------------------------------------------ sign up

/// What someone typed, to put back when the form returns with an error.
#[derive(Clone, Copy, Default)]
pub struct SignUpFields<'a> {
    pub email: &'a str,
    pub name: &'a str,
    pub username: &'a str,
    /// They came from an invitation.
    pub invited: bool,
}

pub fn sign_up(
    ctx: &Ctx,
    SignUpFields {
        email,
        name,
        username,
        invited,
    }: SignUpFields,
    error: Option<&str>,
) -> Html<String> {
    let app = ctx.app;
    let methods = &app.settings.methods;
    let social = providers(ctx, None, false);
    let paused = app.paused_notice();
    let mut panel = format!(
        "{}{}{social}",
        error_banner(error),
        notice_banner(paused.as_deref())
    );
    if (methods.password || methods.emails()) && !social.is_empty() {
        panel.push_str("<div class=\"divider\">or</div>");
    }
    if methods.password {
        let min = app.settings.password.min_length.max(8);
        panel.push_str(&format!(
            "<form method=\"post\" action=\"/sign-up\">{}\
             <div class=\"field\"><label for=\"name\">Name <span class=\"optional\">(optional)</span></label>\
             <input id=\"name\" name=\"name\" type=\"text\" autocomplete=\"name\" maxlength=\"100\" value=\"{}\"></div>\
             {}{}{}{}{}</form>",
            ctx.guarded(),
            esc(name),
            if methods.username {
                username_field(username)
            } else {
                String::new()
            },
            email_field(email, false),
            new_password_field("password", "password", "Password", min),
            terms_box(app),
            primary("Create account"),
        ));
    } else if methods.emails() {
        panel.push_str(&format!(
            "<form method=\"post\" action=\"/sign-in/code\">{}{}{}</form>",
            ctx.guarded(),
            email_field(email, social.is_empty()),
            primary(if methods.email_link {
                "Email me a link"
            } else {
                "Email me a code"
            })
        ));
    }
    panel.push_str(&guest_button(ctx));
    // The box above says it already, for those who have to tick one.
    if !(methods.password && app.settings.legal.required) {
        panel.push_str(&legal_note(app));
    }
    auth_page(
        app,
        "Create your account",
        &heading(
            app,
            "Create your account",
            &if invited {
                format!(
                    "You're invited to {}. Use the address the invitation came to.",
                    esc(app.display_name())
                )
            } else {
                format!(
                    "Get started with {} in under a minute.",
                    esc(app.display_name())
                )
            },
        ),
        &panel,
        &format!(
            "Already have an account? <a href=\"/sign-in?return_to={}\">Sign in</a>",
            ctx.back()
        ),
    )
}

// --------------------------------------------------------------- waitlist

pub fn waitlist(ctx: &Ctx, error: Option<&str>) -> Html<String> {
    let app = ctx.app;
    let name = esc(app.display_name());
    auth_page(
        app,
        "Join the waitlist",
        &heading(
            app,
            "Join the waitlist",
            &format!(
                "{name} is letting people in a few at a time. We'll email you when it's your turn."
            ),
        ),
        &format!(
            "{}<form method=\"post\" action=\"/waitlist\">{}{}{}</form>",
            error_banner(error),
            ctx.guarded(),
            email_field("", true),
            primary("Join the waitlist")
        ),
        &format!(
            "Already have an account? <a href=\"/sign-in?return_to={}\">Sign in</a>",
            ctx.back()
        ),
    )
}

pub fn waitlist_joined(ctx: &Ctx) -> Html<String> {
    let app = ctx.app;
    auth_page(
        app,
        "You're on the list",
        &badge_heading(
            &icon::check(),
            "You're on the list",
            &format!(
                "We'll email you when you can create your {} account. Already have one, or an invitation? Check your inbox now.",
                esc(app.display_name())
            ),
        ),
        &format!(
            "<a class=\"button primary\" href=\"/sign-in?return_to={}\"><span>Back to sign in</span>{}</a>",
            ctx.back(),
            icon::arrow()
        ),
        "",
    )
}

// ------------------------------------------------------------------ codes

#[derive(Clone, Copy)]
pub enum CodeFor {
    SignIn,
    VerifyEmail,
    ChangeEmail,
    /// For an account from a provider that vouched for no address.
    Provider,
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
    let methods = &ctx.app.settings.methods;
    let by_link = methods.email_link && matches!(kind, CodeFor::SignIn | CodeFor::VerifyEmail);
    // With codes off, the email holds only a link and there's nothing to type.
    let by_code = methods.email_code || !matches!(kind, CodeFor::SignIn);
    let (title, action, resend, lede) = match kind {
        CodeFor::SignIn if !by_code => (
            "Check your email",
            "",
            "/sign-in/code",
            format!(
                "Open the link we sent to <strong>{}</strong> to sign in. It works once, for 10 minutes.",
                esc(email)
            ),
        ),
        CodeFor::SignIn if by_link => (
            "Check your email",
            "/sign-in/code/verify",
            "/sign-in/code",
            format!(
                "Open the link we sent to <strong>{}</strong>, or enter the six-digit code here.",
                esc(email)
            ),
        ),
        CodeFor::VerifyEmail if by_link => (
            "Verify your email",
            "/verify-email",
            "/verify-email/resend",
            format!(
                "Open the link we sent to <strong>{}</strong> in this browser, or enter the six-digit code here.",
                esc(email)
            ),
        ),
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
        CodeFor::Provider => (
            "Verify your email",
            "/sign-in/email/code",
            "/sign-in/email",
            format!(
                "Enter the six-digit code we sent to <strong>{}</strong> to confirm it's yours.",
                esc(email)
            ),
        ),
        CodeFor::ChangeEmail => (
            "Check your new email",
            "/account/email/verify",
            "/account/email/resend",
            format!(
                "Enter the six-digit code we sent to <strong>{}</strong>. Your email changes as soon as you do.",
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
    let entry = if by_code {
        format!(
            "<form method=\"post\" action=\"{action}\">{}{}{}{}</form>",
            ctx.hidden(),
            hidden("email", email),
            otp_field(true, error.is_some()),
            primary("Continue"),
        )
    } else {
        String::new()
    };
    let panel = format!(
        "{}{}{entry}\
         <form method=\"post\" action=\"{resend}\"{}>{}{}\
         <button class=\"text-button\" type=\"submit\" data-countdown=\"{countdown}\"><span data-label>Send a new {}</span><span class=\"spinner\" aria-hidden=\"true\"></span></button></form>",
        error_banner(error),
        notice_banner(notice),
        if by_code {
            " style=\"margin-top:10px\""
        } else {
            ""
        },
        if matches!(kind, CodeFor::SignIn) {
            ctx.guarded()
        } else {
            ctx.hidden()
        },
        hidden("email", email),
        if by_link { "email" } else { "code" },
    );
    let footer = match kind {
        CodeFor::ChangeEmail => {
            "Changed your mind? <a href=\"/account\">Back to your account</a>".to_string()
        }
        CodeFor::Provider => {
            "Wrong address? <a href=\"/sign-in/email\">Use a different email</a>".to_string()
        }
        _ => format!(
            "Wrong address? <a href=\"/sign-in?fresh=1&amp;return_to={}\">Use a different email</a>",
            ctx.back()
        ),
    };
    auth_page(
        ctx.app,
        title,
        &badge_heading(&icon::mail(), title, &lede),
        &panel,
        &footer,
    )
}

/// After a provider that gave no address we can trust.
pub fn provider_email(ctx: &Ctx, provider: &str, email: &str, error: Option<&str>) -> Html<String> {
    let title = "One more thing";
    auth_page(
        ctx.app,
        title,
        &badge_heading(
            &icon::mail(),
            title,
            &format!(
                "{} didn't share a verified email address. Enter yours and we'll send a code to confirm it.",
                esc(provider)
            ),
        ),
        &format!(
            "{}<form method=\"post\" action=\"/sign-in/email\">{}{}{}</form>",
            error_banner(error),
            ctx.hidden(),
            email_field(email, true),
            primary("Continue")
        ),
        &format!(
            "Already have an account? <a href=\"/sign-in?fresh=1&amp;return_to={}\">Sign in another way</a>",
            ctx.back()
        ),
    )
}

// ------------------------------------------------------------------ emailed links

pub enum LinkPage<'a> {
    /// Expired, used, or never ours.
    Gone,
    /// Fine, but only in the browser that asked for it.
    WrongBrowser { has_code: bool },
    Ready {
        token: &'a str,
        email: &'a str,
        verifies: bool,
        /// Opened where it was asked for, so continue without a press.
        at_once: bool,
    },
}

pub fn link(ctx: &Ctx, page: LinkPage) -> Html<String> {
    let app = ctx.app;
    let start_again = format!(
        "<a class=\"button primary\" href=\"/sign-in\"><span>Back to sign in</span>{}</a>",
        icon::arrow()
    );
    match page {
        LinkPage::Gone => auth_page(
            app,
            "Link expired",
            &badge_heading(
                &icon::link_broken(),
                "This link has expired",
                "Links work once, for 10 minutes. Ask for a new one and open the latest email.",
            ),
            &start_again,
            "",
        ),
        LinkPage::WrongBrowser { has_code } => auth_page(
            app,
            "Open it where you started",
            &badge_heading(
                &icon::laptop(),
                "Open this where you started",
                if has_code {
                    "This link only works in the browser that asked for it. Open it there, or type the code from the same email into that page."
                } else {
                    "This link only works in the browser that asked for it. Open the email there instead."
                },
            ),
            &start_again,
            "",
        ),
        LinkPage::Ready {
            token,
            email,
            verifies,
            at_once,
        } => {
            let (title, lede, button) = if verifies {
                (
                    "Verify your email".to_string(),
                    format!("Confirm <strong>{}</strong> is yours.", esc(email)),
                    "Verify email",
                )
            } else {
                (
                    format!("Sign in to {}", app.display_name()),
                    format!("You'll be signed in as <strong>{}</strong>.", esc(email)),
                    "Sign in",
                )
            };
            auth_page(
                app,
                &title,
                &badge_heading(&icon::mail(), &title, &lede),
                &format!(
                    "<form method=\"post\" action=\"/sign-in/link\"{}>{}{}{}</form>",
                    if at_once { " data-at-once" } else { "" },
                    hidden("csrf", ctx.csrf),
                    hidden("token", token),
                    primary(button)
                ),
                "Didn't ask for this? You can close this page.",
            )
        }
    }
}

// ------------------------------------------------------------------ two-factor

pub fn second_step(ctx: &Ctx, backup: bool, error: Option<&str>) -> Html<String> {
    let (lede, field, other) = if backup {
        (
            "Enter one of the backup codes you saved. Each works once.",
            "<div class=\"field\"><label for=\"code\">Backup code</label>\
             <input id=\"code\" name=\"code\" type=\"text\" class=\"mono\" autocomplete=\"off\" autocapitalize=\"none\" spellcheck=\"false\" \
             placeholder=\"abcde-fghjk\" maxlength=\"20\" required autofocus></div>"
                .to_string(),
            "<a class=\"text-button\" href=\"/sign-in/two-factor\">Use your authenticator app</a>",
        )
    } else {
        (
            "Enter the six-digit code from your authenticator app.",
            otp_field(true, error.is_some()),
            "<a class=\"text-button\" href=\"/sign-in/two-factor?backup=1\">Use a backup code</a>",
        )
    };
    let panel = format!(
        "{}<form method=\"post\" action=\"/sign-in/two-factor\">{}{}{field}{}</form><div class=\"stacked\">{other}{}</div>",
        error_banner(error),
        hidden("csrf", ctx.csrf),
        if backup {
            hidden("backup", "1")
        } else {
            String::new()
        },
        primary("Continue"),
        if ctx.app.settings.methods.passkey {
            passkey_button(ctx, false)
        } else {
            String::new()
        },
    );
    auth_page(
        ctx.app,
        "One more step",
        &badge_heading(&icon::shield(), "One more step", lede),
        &panel,
        &format!(
            "Not you? <a href=\"/sign-in?fresh=1&amp;return_to={}\">Use a different account</a>",
            ctx.back()
        ),
    )
}

/// A QR code as SVG, or nothing for content too long to fit in one.
pub fn qr_svg(content: &str) -> String {
    let Ok(code) = qrcode::QrCode::with_error_correction_level(content, qrcode::EcLevel::L) else {
        return String::new();
    };
    let svg = code
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(200, 200)
        .dark_color(qrcode::render::svg::Color("#0a0a0c"))
        .light_color(qrcode::render::svg::Color("#ffffff"))
        .build();
    // Drop the XML header, which has no place inside a page.
    let start = svg.find("<svg").unwrap_or(0);
    svg[start..].to_string()
}

fn qr_code(content: &str) -> String {
    format!(
        "<div class=\"qr\" role=\"img\" aria-label=\"QR code for your authenticator app\">{}</div>",
        qr_svg(content)
    )
}

/// Asked from inside the app: say whose account it's for before leaving.
pub fn connect(ctx: &Ctx, provider: &Provider, token: &str, who: &str) -> Html<String> {
    let label = esc(provider.label());
    let title = format!("Connect {}", provider.label());
    auth_page(
        ctx.app,
        &title,
        &heading(
            ctx.app,
            &title,
            &format!(
                "Your {label} account will sign in to <strong>{}</strong> on {}.",
                esc(who),
                esc(ctx.app.display_name())
            ),
        ),
        &format!(
            "<form method=\"post\" action=\"/account/connect\">{}{}{}</form>",
            hidden("csrf", ctx.csrf),
            hidden("token", token),
            primary(&format!("Continue with {label}"))
        ),
        "Not your account? Close this page.",
    )
}

pub fn two_factor_set_up(ctx: &Ctx, url: &str, secret: &str, error: Option<&str>) -> Html<String> {
    let spaced = secret
        .as_bytes()
        .chunks(4)
        .map(|part| String::from_utf8_lossy(part).into_owned())
        .collect::<Vec<_>>()
        .join(" ");
    let panel = format!(
        "{}{}<details class=\"by-hand\"><summary>Can't scan it?</summary><p>Add an account by hand with this key:</p>\
         <code>{spaced}</code><button class=\"button small quiet\" type=\"button\" data-copy=\"{secret}\"><span>Copy key</span></button></details>\
         <form method=\"post\" action=\"/account/two-factor/confirm\">{}\
         <div class=\"field\"><span class=\"label\">Then enter the code it shows</span>{}</div>{}</form>",
        error_banner(error),
        qr_code(url),
        ctx.hidden(),
        otp_field(true, error.is_some()),
        primary("Turn on two-factor"),
    );
    let required = ctx.app.settings.two_factor == TwoFactor::Required;
    auth_page(
        ctx.app,
        "Set up two-factor",
        &badge_heading(
            &icon::shield(),
            "Set up two-factor",
            &if required {
                format!(
                    "{} asks everyone for a second step. Scan this with an authenticator app, such as the one in your phone's password manager.",
                    esc(ctx.app.display_name())
                )
            } else {
                "Scan this with an authenticator app, such as the one in your phone's password manager."
                    .to_string()
            },
        ),
        &panel,
        if required {
            ""
        } else {
            "Changed your mind? <a href=\"/account\">Back to your account</a>"
        },
    )
}

/// Shown once, straight after they're made.
pub fn backup_codes(ctx: &Ctx, codes: &[String], first: bool) -> Html<String> {
    let app = ctx.app.display_name();
    let file = format!(
        "{app} backup codes\n\nEach one signs you in once, if you lose your authenticator app.\n\n{}\n",
        codes.join("\n")
    );
    let encoded = q(&file).replace('+', "%20");
    let panel = format!(
        "<ul class=\"codes\">{}</ul>\
         <div class=\"pair\"><button class=\"button quiet\" type=\"button\" data-copy=\"{}\"><span>Copy</span></button>\
         <a class=\"button quiet\" download=\"backup-codes.txt\" href=\"data:text/plain;charset=utf-8,{encoded}\">Download</a></div>\
         <a class=\"button primary\" href=\"{}\"><span>I've saved them</span>{}</a>",
        codes
            .iter()
            .map(|code| format!("<li>{}</li>", esc(code)))
            .collect::<String>(),
        esc(&codes.join("\n")),
        esc(ctx.return_to),
        icon::arrow(),
    );
    auth_page(
        ctx.app,
        "Save your backup codes",
        &badge_heading(
            &icon::key(),
            if first {
                "Two-factor is on. Save these codes"
            } else {
                "Your new backup codes"
            },
            if first {
                "If you lose your phone, each one signs you in once. We can't show them again."
            } else {
                "The old ones no longer work. Each of these signs you in once, and we can't show them again."
            },
        ),
        &panel,
        "",
    )
}

// ------------------------------------------------------------------ passwords

pub fn forgot(ctx: &Ctx, email: &str, error: Option<&str>) -> Html<String> {
    let panel = format!(
        "{}<form method=\"post\" action=\"/forgot-password\">{}{}{}</form>",
        error_banner(error),
        ctx.guarded(),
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
    pub passkeys: &'a [SavedPasskey],
    /// Set when two-factor is on.
    pub two_factor: Option<&'a Status>,
    pub current_session: &'a str,
    /// Signed in moments ago, so changes that need that can go ahead.
    pub recent: bool,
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

fn passkey_row(csrf: &str, passkeys: &[SavedPasskey], add: String) -> String {
    let saved: String = passkeys
        .iter()
        .map(|passkey| {
            format!(
                "<li><div class=\"grow\"><div>{}</div><div class=\"sub\">Added {}{}</div></div>{}</li>",
                esc(&passkey.name),
                passkey.created_at.format("%-d %b %Y"),
                passkey
                    .last_used_at
                    .map(|when| format!(" · used {}", ago(when).to_lowercase()))
                    .unwrap_or_default(),
                small_post(
                    &format!("/account/passkeys/{}/remove", esc(&passkey.id)),
                    csrf,
                    "Remove",
                    "quiet"
                ),
            )
        })
        .collect();
    format!(
        "<details class=\"fold\"><summary class=\"row\"><div class=\"glyph\">{}</div><div class=\"grow\"><div class=\"title\">Passkeys</div>\
         <div class=\"sub\">{}</div></div><span class=\"button small quiet\">{}</span></summary>\
         <div class=\"fold-body\">{}{add}</div></details>",
        icon::fingerprint(),
        match passkeys.len() {
            0 => "Sign in with your fingerprint, face or device PIN.".to_string(),
            1 => "1 passkey".to_string(),
            count => format!("{count} passkeys"),
        },
        if passkeys.is_empty() { "Add" } else { "Manage" },
        if saved.is_empty() {
            String::new()
        } else {
            format!("<ul class=\"saved\">{saved}</ul>")
        },
    )
}

/// On its own, since it guards every way in. Hidden when the app doesn't use
/// it, unless this person already has it on.
fn two_factor_card(
    app: &App,
    csrf: &str,
    status: Option<&Status>,
    proof: impl Fn(&str) -> Option<String>,
    again: impl Fn(&str) -> String,
) -> String {
    let setting = app.settings.two_factor;
    let form = |action: &str, label: &str, class: &str, id: &str, what: &str| {
        proof(id).map_or_else(
            || again(what),
            |proof| {
                format!(
                    "<form method=\"post\" action=\"{action}\">{}{proof}<div class=\"actions\">\
                     <button class=\"button small {class}\" type=\"submit\"><span>{label}</span><span class=\"spinner\" aria-hidden=\"true\"></span></button></div></form>",
                    hidden("csrf", csrf)
                )
            },
        )
    };
    let rows = match status {
        None if setting == TwoFactor::Off => return String::new(),
        None => format!(
            "<details class=\"fold\"><summary class=\"row\"><div class=\"glyph\">{}</div><div class=\"grow\"><div class=\"title\">Authenticator app</div>\
             <div class=\"sub\">Off. Asks for a code from your phone as well.</div></div><span class=\"button small quiet\">Turn on</span></summary>\
             <div class=\"fold-body\"><p class=\"fold-note\">You'll scan a QR code, then save ten backup codes. Your other devices are signed out.</p>{}</div></details>",
            icon::shield(),
            form(
                "/account/two-factor",
                "Set up",
                "primary",
                "two_factor_password",
                "turn on two-factor"
            ),
        ),
        Some(status) => {
            let off = if setting == TwoFactor::Required {
                format!(
                    "<p class=\"fold-note\">{} asks everyone for a second step, so this stays on.</p>",
                    esc(app.display_name())
                )
            } else {
                form(
                    "/account/two-factor/off",
                    "Turn off two-factor",
                    "danger-button",
                    "two_factor_off_password",
                    "turn off two-factor",
                )
            };
            format!(
                "<details class=\"fold\"><summary class=\"row\"><div class=\"glyph\">{}</div><div class=\"grow\"><div class=\"title\">Authenticator app<span class=\"pill good\">{}On</span></div>\
                 <div class=\"sub\">Since {}</div></div><span class=\"button small quiet\">Manage</span></summary><div class=\"fold-body\">{off}</div></details>\
                 <details class=\"fold\"><summary class=\"row\"><div class=\"glyph\">{}</div><div class=\"grow\"><div class=\"title\">Backup codes{}</div>\
                 <div class=\"sub\">{} of 10 left, for when you don't have your phone.</div></div><span class=\"button small quiet\">New codes</span></summary>\
                 <div class=\"fold-body\"><p class=\"fold-note\">New codes replace the ones you saved before.</p>{}</div></details>",
                icon::shield(),
                icon::tick(),
                status.on_since.format("%-d %b %Y"),
                icon::key(),
                if status.codes_left < 4 {
                    "<span class=\"pill warn\">Running low</span>"
                } else {
                    ""
                },
                status.codes_left,
                form(
                    "/account/two-factor/codes",
                    "Make new codes",
                    "primary",
                    "codes_password",
                    "make new backup codes"
                ),
            )
        }
    };
    format!(
        "<section class=\"card rise\" style=\"--i:3\"><div class=\"card-head\"><h2>Two-factor</h2><p>A second step, so a stolen password isn't enough.</p></div>\
         <div class=\"rows\" style=\"padding-top:8px\">{rows}</div></section>"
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
    let asks_password = has_password && app.settings.methods.password;
    let again = |what: &str| {
        format!(
            "<p class=\"fold-note\">For your safety, sign in again before you {what}.</p>\
             <div class=\"actions\"><a class=\"button small primary\" href=\"/sign-in?fresh=1&amp;return_to=%2Faccount\">Sign in again</a></div>"
        )
    };
    let change_email = if asks_password || view.recent {
        format!(
            "<form method=\"post\" action=\"/account/email\">{}\
             <div class=\"field\"><label for=\"new_email\">New email address</label><input id=\"new_email\" name=\"email\" type=\"email\" autocomplete=\"email\" maxlength=\"254\" required></div>{}\
             <div class=\"actions\"><button class=\"button small primary\" type=\"submit\"><span>Send a code</span><span class=\"spinner\" aria-hidden=\"true\"></span></button></div></form>",
            hidden("csrf", csrf),
            if asks_password {
                format!(
                    "<div class=\"field\"><label for=\"email_password\">Current password</label>{}</div>",
                    password_input(
                        "email_password",
                        "current_password",
                        "current-password",
                        "required"
                    )
                )
            } else {
                String::new()
            }
        )
    } else {
        again("change your email")
    };
    rows.push_str(&format!(
        "<details class=\"fold\"><summary class=\"row\"><div class=\"glyph\">{}</div><div class=\"grow\"><div class=\"title\">Email{}</div>\
         <div class=\"sub\">{}</div></div><span class=\"button small quiet\">Change</span></summary>\
         <div class=\"fold-body\">{change_email}</div></details>",
        icon::mail(),
        match (app.settings.methods.email_code, app.settings.methods.email_link) {
            (_, true) => "<span class=\"pill plain\">Sign-in links on</span>",
            (true, false) => "<span class=\"pill plain\">Sign-in codes on</span>",
            _ => "",
        },
        esc(email),
    ));
    if app.settings.methods.username {
        let current = user.username.as_deref();
        rows.push_str(&format!(
            "<details class=\"fold\"><summary class=\"row\"><div class=\"glyph\">{}</div><div class=\"grow\"><div class=\"title\">Username</div>\
             <div class=\"sub\">{}</div></div><span class=\"button small quiet\">{}</span></summary>\
             <div class=\"fold-body\"><form method=\"post\" action=\"/account/username\">{}{}\
             <div class=\"actions\"><button class=\"button small primary\" type=\"submit\"><span>Save username</span><span class=\"spinner\" aria-hidden=\"true\"></span></button></div></form></div></details>",
            icon::at(),
            current.map_or_else(|| "Not set. Pick one to sign in with.".to_string(), esc),
            if current.is_some() { "Change" } else { "Set" },
            hidden("csrf", csrf),
            username_field(current.unwrap_or("")),
        ));
    }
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
        let form = if has_password || view.recent {
            format!(
                "<form method=\"post\" action=\"/account/password\">{}{form}\
                 <div class=\"actions\"><button class=\"button small primary\" type=\"submit\"><span>Save password</span><span class=\"spinner\" aria-hidden=\"true\"></span></button></div></form>",
                hidden("csrf", csrf)
            )
        } else {
            again("set a password")
        };
        rows.push_str(&format!(
            "<details class=\"fold\"><summary class=\"row\"><div class=\"glyph\">{}</div><div class=\"grow\"><div class=\"title\">Password</div>\
             <div class=\"sub\">{}</div></div><span class=\"button small quiet\">{}</span></summary>\
             <div class=\"fold-body\">{form}</div></details>",
            icon::lock(),
            if has_password { "Set. Changing it signs out your other devices." } else { "Not set. Add one to sign in without a code." },
            if has_password { "Change" } else { "Set" },
        ));
    }
    // Asked for by changes that could lock the owner out. Nothing more is
    // needed from someone who signed in moments ago.
    let proof = |id: &str| {
        if view.recent {
            Some(String::new())
        } else if asks_password {
            Some(format!(
                "<div class=\"field\"><label for=\"{id}\">Current password</label>{}</div>",
                password_input(id, "current_password", "current-password", "required")
            ))
        } else {
            None
        }
    };
    if app.settings.methods.passkey {
        rows.push_str(&passkey_row(
            csrf,
            view.passkeys,
            proof("passkey_password").map_or_else(
                || again("add a passkey"),
                |proof| {
                    format!(
                        "<form data-passkey-add>{}<div class=\"banner error\" role=\"alert\" hidden>{}<span></span></div>{proof}\
                         <div class=\"actions\"><button class=\"button small primary\" type=\"submit\"><span>Add a passkey</span><span class=\"spinner\" aria-hidden=\"true\"></span></button></div></form>",
                        hidden("csrf", csrf),
                        icon::alert(),
                    )
                },
            ),
        ));
    }
    for identity in view.identities.iter().filter(|i| i.kind != "password") {
        let provider = Provider::find(&app.settings, &identity.kind);
        rows.push_str(&format!(
            "<div class=\"row\"><div class=\"glyph\">{}</div><div class=\"grow\"><div class=\"title\">{}<span class=\"pill good\">{}Connected</span></div><div class=\"sub\">{}</div></div>{}</div>",
            provider.as_ref().map(provider_icon).unwrap_or_default(),
            esc(provider.as_ref().map_or("Account", Provider::label)),
            icon::tick(),
            esc(identity.email.as_deref().unwrap_or("")),
            small_post(&format!("/account/identities/{}/unlink", esc(&identity.id)), csrf, "Disconnect", "quiet"),
        ));
    }
    for provider in Provider::on(&app.settings) {
        if view.identities.iter().any(|i| i.kind == provider.id()) {
            continue;
        }
        rows.push_str(&format!(
            "<div class=\"row\"><div class=\"glyph\">{}</div><div class=\"grow\"><div class=\"title\">{}</div><div class=\"sub\">Not connected</div></div>\
             <a class=\"button small quiet\" href=\"/oauth/{}/start?link=1&amp;return_to=%2Faccount\">Connect</a></div>",
            provider_icon(&provider),
            esc(provider.label()),
            provider.id()
        ));
    }
    let security = format!(
        "<section class=\"card rise\" style=\"--i:2\"><div class=\"card-head\"><h2>Sign-in methods</h2><p>The ways you can get into your account.</p></div>\
         <div class=\"rows\" style=\"padding-top:8px\">{rows}</div></section>"
    );

    let two_factor = two_factor_card(app, csrf, view.two_factor, proof, again);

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
         {profile}{security}{two_factor}{devices}{danger}</main>{}</div>",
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
