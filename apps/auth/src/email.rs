use anyhow::Context;
use lettre::message::{Mailbox, MultiPart};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};

use crate::apps::App;
use crate::config::EmailConfig;
use crate::html::esc;
use crate::words;

pub mod sender;
pub mod template;

/// Sends the codes and notices Auth emails. SMTP covers the production relay
/// and the local test inbox alike; `log` prints instead, for development.
#[derive(Clone)]
pub enum Mailer {
    Log,
    Smtp {
        transport: Box<AsyncSmtpTransport<Tokio1Executor>>,
        from: Mailbox,
    },
}

impl Mailer {
    pub fn from_config(config: &EmailConfig) -> anyhow::Result<Self> {
        if config.transport == "log" {
            return Ok(Self::Log);
        }
        let transport = Box::new(
            AsyncSmtpTransport::<Tokio1Executor>::from_url(&config.transport)
                .context("AUTH_EMAIL_TRANSPORT is not a valid SMTP URL")?
                .build(),
        );
        Ok(Self::Smtp {
            transport,
            from: config
                .from
                .parse()
                .context("AUTH_EMAIL_FROM is not a mailbox")?,
        })
    }

    /// From the app's name where it set one, but always our address.
    pub async fn send(&self, app: &App, to: &str, email: &Email) -> anyhow::Result<()> {
        match self {
            Self::Log => {
                tracing::info!(
                    to,
                    subject = email.subject,
                    body = email.text,
                    "email (log transport)"
                );
                Ok(())
            }
            Self::Smtp { transport, from } => {
                let mut from = from.clone();
                if let Some(name) = &app.settings.emails.from_name {
                    from.name = Some(name.clone());
                }
                transport
                    .send(compose(app, from, to, email)?)
                    .await
                    .context("smtp send")?;
                Ok(())
            }
        }
    }
}

fn compose(app: &App, from: Mailbox, to: &str, email: &Email) -> anyhow::Result<Message> {
    let mut message = Message::builder()
        .from(from)
        .to(to.parse().context("recipient is not a mailbox")?)
        .subject(&email.subject);
    if let Some(address) = &app.settings.emails.reply_to {
        message = message.reply_to(address.parse().context("reply-to is not a mailbox")?);
    }
    Ok(message.multipart(MultiPart::alternative_plain_html(
        email.text.clone(),
        email.html.clone(),
    ))?)
}

/// Send an app's email and count it, for the plan's monthly emails.
pub async fn send(
    state: &crate::State,
    app: &App,
    to: &str,
    message: &Email,
) -> anyhow::Result<()> {
    if app.is_test_address(to) {
        return Ok(());
    }
    let message = template::own(app, message).unwrap_or_else(|| message.said());
    if let Some(sender) = sender::find(&state.db, &app.id).await? {
        match sender::send(state, app, &sender, to, &message).await {
            // Their server, their bill: not one of the plan's.
            Ok(()) => return Ok(()),
            // Nobody should be locked out because of it.
            Err(error) => {
                tracing::warn!(?error, app = app.id, "own mail server refused");
                sender::failed(&state.db, &app.id, &error).await;
            }
        }
    }
    state.mailer.send(app, to, &message).await?;
    let counted = sqlx::query(
        "INSERT INTO email_counts (app_id, day, sent) VALUES ($1, current_date, 1) \
         ON CONFLICT (app_id, day) DO UPDATE SET sent = email_counts.sent + 1",
    )
    .bind(&app.id)
    .execute(&state.db)
    .await;
    if let Err(error) = counted {
        tracing::warn!(?error, "email not counted");
    }
    Ok(())
}

#[derive(Clone, Default)]
pub struct Email {
    pub subject: String,
    pub text: String,
    pub html: String,
    /// Which of the ones an app can write itself, or nothing.
    pub kind: &'static str,
    pub code: Option<String>,
    pub button: Option<(&'static str, Link)>,
}

impl Email {
    /// In the reader's language.
    fn said(&self) -> Self {
        let words = words::current();
        let text: Vec<_> = self.text.split('\n').map(|line| words.say(line)).collect();
        Self {
            subject: words.say(&self.subject).into_owned(),
            text: text.join("\n"),
            html: words.html(&self.html),
            ..self.clone()
        }
    }
}

/// To join an organization in the app, whether or not they have an account.
pub fn organization_invitation(app_name: &str, organization: &str, link: Link) -> Email {
    let line = format!(
        "You've been invited to join {organization} on {app_name}. Use this button to sign in or create your account with this email address."
    );
    Email {
        subject: format!("Join {organization} on {app_name}"),
        text: format!("{line}\n\n{}", link.url),
        html: wrap_with(
            app_name,
            &format!(
                "<p style=\"margin:0 0 20px\">{}</p>{}",
                esc(&line),
                button(&link, "Accept invitation")
            ),
            "If you weren't expecting this, you can ignore this email.",
        ),
        ..Default::default()
    }
}

/// To see that an app's own mail server works.
pub fn test(app_name: &str) -> Email {
    let line = format!("Emails from {app_name} now come from this address.");
    Email {
        subject: format!("{app_name} can send email"),
        text: line.clone(),
        html: wrap_with(
            app_name,
            &format!("<p style=\"margin:0\">{}</p>", esc(&line)),
            "",
        ),
        ..Email::default()
    }
}

fn wrap(app_name: &str, body_html: &str) -> String {
    wrap_with(
        app_name,
        body_html,
        "If you did not ask for this, you can ignore this email.",
    )
}

fn wrap_with(app_name: &str, body_html: &str, footer: &str) -> String {
    format!(
        "<!doctype html><html><body style=\"margin:0;padding:32px;background:#f6f6f7;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#18181b\">\
         <div style=\"max-width:440px;margin:0 auto;background:#fff;border-radius:12px;padding:32px\">\
         <p style=\"margin:0 0 24px;font-weight:600\">{}</p>{body_html}\
         <p style=\"margin:32px 0 0;font-size:12px;color:#71717a\">{}</p>\
         </div></body></html>",
        esc(app_name),
        esc(footer)
    )
}

/// A button that opens `url`, in the app's colour.
#[derive(Clone)]
pub struct Link {
    pub url: String,
    pub color: String,
    pub ink: String,
}

fn button(link: &Link, label: &str) -> String {
    format!(
        "<p style=\"margin:0 0 16px\"><a href=\"{}\" style=\"display:inline-block;padding:12px 22px;border-radius:10px;\
         background:{};color:{};font-weight:600;text-decoration:none\">{label}</a></p>",
        esc(&link.url),
        esc(&link.color),
        esc(&link.ink)
    )
}

/// Sent when an app lets someone in. `asked` when they were on its waitlist.
pub fn invitation(app_name: &str, asked: bool, link: Link) -> Email {
    let (subject, line) = if asked {
        (
            format!("Your {app_name} account is ready to create"),
            format!(
                "You asked to join {app_name}, and now you can. Use this button to create your account with this email address."
            ),
        )
    } else {
        (
            format!("You're invited to {app_name}"),
            format!(
                "You've been invited to join {app_name}. Use this button to create your account with this email address."
            ),
        )
    };
    Email {
        subject,
        text: format!("{line}\n\n{}", link.url),
        html: wrap_with(
            app_name,
            &format!(
                "<p style=\"margin:0 0 20px\">{}</p>{}",
                esc(&line),
                button(&link, "Create your account")
            ),
            "If you weren't expecting this, you can ignore this email.",
        ),
        kind: "invitation",
        code: None,
        button: Some(("Create your account", link)),
    }
}

/// An email with a link, and the code beside it when there is one.
pub fn link(app_name: &str, verifies: bool, link: Link, code: Option<&str>) -> Email {
    let (what, label, line) = if verifies {
        (
            "verification",
            "Verify email",
            "Use this button to verify your email address. It only works in the browser you signed up in.",
        )
    } else {
        ("sign-in", "Sign in", "Use this button to sign in.")
    };
    let subject = match code {
        Some(code) => format!("{code} is your {app_name} {what} code"),
        None => format!("Your {app_name} sign-in link"),
    };
    let (code_text, code_html) = code
        .map(|code| {
            (
                format!("\n\nOr enter this code: {code}"),
                format!(
                    "<p style=\"margin:24px 0 8px;color:#52525b\">Or enter this code:</p>\
                     <p style=\"margin:0 0 16px;font-size:28px;font-weight:700;letter-spacing:6px\">{code}</p>"
                ),
            )
        })
        .unwrap_or_default();
    Email {
        subject,
        text: format!(
            "{line}\n\n{}{code_text}\n\nIt works once, for the next 10 minutes.",
            link.url
        ),
        html: wrap(
            app_name,
            &format!(
                "<p style=\"margin:0 0 20px\">{line}</p>{}{code_html}\
                 <p style=\"margin:0;color:#52525b\">It works once, for the next 10 minutes.</p>",
                button(&link, label)
            ),
        ),
        kind: if verifies { "verify_email" } else { "sign_in" },
        code: code.map(Into::into),
        button: Some((label, link)),
    }
}

/// Sent after a change to how someone signs in, so one they didn't make
/// never goes unseen. Both read on into "on your … account".
pub fn security_change(app_name: &str, subject: &str, what: &str) -> Email {
    let line = format!("{what} on your {app_name} account.");
    let footer = format!("If this wasn't you, contact {app_name} straight away.");
    Email {
        subject: format!("{subject} on your {app_name} account"),
        text: format!("{line}\n\n{footer}"),
        html: wrap_with(
            app_name,
            &format!("<p style=\"margin:0\">{}</p>", esc(&line)),
            &footer,
        ),
        ..Email::default()
    }
}

pub fn code(app_name: &str, purpose: &str, code: &str) -> Email {
    let (kind, subject, line) = match purpose {
        "verify_email" | "provider_email" => (
            "verify_email",
            format!("{code} is your {app_name} verification code"),
            "Use this code to verify your email address.",
        ),
        "reset_password" => (
            "reset_password",
            format!("{code} is your {app_name} password reset code"),
            "Use this code to reset your password.",
        ),
        "change_email" => (
            "change_email",
            format!("{code} is your {app_name} email change code"),
            "Use this code to make this your account's email address.",
        ),
        _ => (
            "sign_in",
            format!("{code} is your {app_name} sign-in code"),
            "Use this code to sign in.",
        ),
    };
    Email {
        text: format!("{line}\n\n{code}\n\nIt expires in 10 minutes."),
        html: wrap(
            app_name,
            &format!(
                "<p style=\"margin:0 0 16px\">{line}</p>\
                 <p style=\"margin:0 0 16px;font-size:32px;font-weight:700;letter-spacing:6px\">{code}</p>\
                 <p style=\"margin:0;color:#52525b\">It expires in 10 minutes.</p>"
            ),
        ),
        subject,
        kind,
        code: Some(code.into()),
        button: None,
    }
}

/// Sent when someone tries to sign up with an address that already has an
/// account, so the page itself never reveals whether it exists.
pub fn already_registered(app_name: &str) -> Email {
    let line = "Someone tried to create an account with this email address, but you already have one. Sign in instead, or reset your password if you have forgotten it.";
    Email {
        subject: format!("You already have a {app_name} account"),
        text: line.to_string(),
        html: wrap(app_name, &format!("<p style=\"margin:0\">{line}</p>")),
        ..Email::default()
    }
}

/// Sent when someone tries to move their account to an address another account
/// already uses. The page they see doesn't say so.
pub fn address_in_use(app_name: &str) -> Email {
    let line = "Someone tried to move their account to this email address, but you already have an account with it. Nothing was changed. If it was you, sign in to this account and delete it, or change its email, then try again.";
    Email {
        subject: format!("This address already has a {app_name} account"),
        text: line.to_string(),
        html: wrap(app_name, &format!("<p style=\"margin:0\">{line}</p>")),
        ..Email::default()
    }
}

/// `pat@example.com` as `p•••@example.com`: enough to recognise it.
fn masked(email: &str) -> String {
    match email.split_once('@') {
        Some((local, domain)) => format!(
            "{}•••@{domain}",
            local.chars().next().map(String::from).unwrap_or_default()
        ),
        None => "a new address".into(),
    }
}

/// Sent to the old address after a change, so a takeover never goes unseen.
pub fn email_changed(app_name: &str, new_email: &str) -> Email {
    let line = format!(
        "The email address on your {app_name} account was changed to {}. You can't sign in with this address any more.",
        masked(new_email)
    );
    let footer = format!("If this wasn't you, contact {app_name} straight away.");
    Email {
        subject: format!("Your {app_name} email address was changed"),
        text: format!("{line}\n\n{footer}"),
        html: wrap_with(
            app_name,
            &format!("<p style=\"margin:0\">{}</p>", esc(&line)),
            &footer,
        ),
        ..Email::default()
    }
}
