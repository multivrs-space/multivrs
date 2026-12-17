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

pub struct Email {
    pub subject: String,
    pub text: String,
    pub html: String,
}

fn wrap(app_name: &str, body_html: &str) -> String {
    format!(
        "<!doctype html><html><body style=\"margin:0;padding:32px;background:#f6f6f7;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#18181b\">\
         <div style=\"max-width:440px;margin:0 auto;background:#fff;border-radius:12px;padding:32px\">\
         <p style=\"margin:0 0 24px;font-weight:600\">{}</p>{body_html}\
         <p style=\"margin:32px 0 0;font-size:12px;color:#71717a\">If you did not ask for this, you can ignore this email.</p>\
         </div></body></html>",
        esc(app_name)
    )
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
