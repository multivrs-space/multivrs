use anyhow::Context;
use lettre::message::{Mailbox, MultiPart};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};

use crate::config::EmailConfig;
use crate::html::esc;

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

    pub async fn send(
        &self,
        to: &str,
        subject: &str,
        text: &str,
        html: &str,
    ) -> anyhow::Result<()> {
        match self {
            Self::Log => {
                tracing::info!(to, subject, body = text, "email (log transport)");
                Ok(())
            }
            Self::Smtp { transport, from } => {
                let message = Message::builder()
                    .from(from.clone())
                    .to(to.parse().context("recipient is not a mailbox")?)
                    .subject(subject)
                    .multipart(MultiPart::alternative_plain_html(
                        text.to_string(),
                        html.to_string(),
                    ))?;
                transport.send(message).await.context("smtp send")?;
                Ok(())
            }
        }
    }
}

/// Send an app's email and count it, for the plan's monthly emails.
pub async fn send(
    state: &crate::State,
    app: &crate::apps::App,
    to: &str,
    message: &Email,
) -> anyhow::Result<()> {
    state
        .mailer
        .send(to, &message.subject, &message.text, &message.html)
        .await?;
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

pub struct Email {
    pub subject: String,
    pub text: String,
    pub html: String,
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
pub struct Link<'a> {
    pub url: &'a str,
    pub color: &'a str,
    pub ink: &'a str,
}

fn button(link: &Link, label: &str) -> String {
    format!(
        "<p style=\"margin:0 0 16px\"><a href=\"{}\" style=\"display:inline-block;padding:12px 22px;border-radius:10px;\
         background:{};color:{};font-weight:600;text-decoration:none\">{label}</a></p>",
        esc(link.url),
        link.color,
        link.ink
    )
}

/// Sent when an app lets someone in. `asked` when they were on its waitlist.
pub fn invitation(app_name: &str, asked: bool, link: &Link) -> Email {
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
                button(link, "Create your account")
            ),
            "If you weren't expecting this, you can ignore this email.",
        ),
    }
}

/// An email with a link, and the code beside it when there is one.
pub fn link(app_name: &str, verifies: bool, link: &Link, code: Option<&str>) -> Email {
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
                button(link, label)
            ),
        ),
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
    }
}

pub fn code(app_name: &str, purpose: &str, code: &str) -> Email {
    let (subject, line) = match purpose {
        "verify_email" => (
            format!("{code} is your {app_name} verification code"),
            "Use this code to verify your email address.",
        ),
        "reset_password" => (
            format!("{code} is your {app_name} password reset code"),
            "Use this code to reset your password.",
        ),
        "change_email" => (
            format!("{code} is your {app_name} email change code"),
            "Use this code to make this your account's email address.",
        ),
        _ => (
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
    }
}
