//! Emails in the app's own words: plain text with `{{app}}`, `{{code}}` and
//! `{{button}}` in it, laid out like ours.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::{Email, button, wrap_with};
use crate::apps::App;
use crate::html::esc;

/// The ones an app can write itself, and whether each has a code.
pub const KINDS: [&str; 5] = [
    "sign_in",
    "verify_email",
    "reset_password",
    "change_email",
    "invitation",
];

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Emails {
    /// Who emails say they're from. The app's name on its own mail server.
    pub from_name: Option<String>,
    pub reply_to: Option<String>,
    pub templates: BTreeMap<String, Template>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Template {
    pub subject: String,
    pub body: String,
}

impl Emails {
    /// Tidy these, or say what's wrong.
    pub fn check(&mut self) -> Option<String> {
        for text in [&mut self.from_name, &mut self.reply_to] {
            *text = text
                .take()
                .map(|text| text.trim().to_string())
                .filter(|text| !text.is_empty());
        }
        let odd = |name: &String| name.len() > 80 || name.chars().any(char::is_control);
        if self.from_name.as_ref().is_some_and(odd) {
            return Some("Use a sender name of up to 80 characters.".into());
        }
        if let Some(address) = &self.reply_to {
            let Some(address) = crate::users::normalize_email(address) else {
                return Some("Enter a valid reply-to address.".into());
            };
            self.reply_to = Some(address);
        }
        self.templates.retain(|_, template| {
            !(template.subject.trim().is_empty() && template.body.trim().is_empty())
        });
        for (kind, template) in &self.templates {
            if !KINDS.contains(&kind.as_str()) {
                return Some(format!("There is no {kind} email."));
            }
            let subject = template.subject.trim();
            if subject.is_empty() || subject.len() > 200 || subject.chars().any(char::is_control) {
                return Some("Give each email a subject of up to 200 characters.".into());
            }
            if template.body.trim().is_empty() || template.body.len() > 5000 {
                return Some("Write each email's text, up to 5,000 characters.".into());
            }
            let has = |name: &str| template.body.contains(name);
            let missing = match kind.as_str() {
                "invitation" => !has("{{button}}"),
                "sign_in" | "verify_email" => !has("{{code}}") && !has("{{button}}"),
                _ => !has("{{code}}"),
            };
            if missing {
                let needed = match kind.as_str() {
                    "invitation" => "{{button}}",
                    _ => "{{code}}",
                };
                return Some(format!("Put {needed} where people need it in each email."));
            }
        }
        None
    }
}

/// The app's own version of one of our emails, if it wrote one.
pub fn own(app: &App, email: &Email) -> Option<Email> {
    let template = app.settings.emails.templates.get(email.kind)?;
    let code = email.code.as_deref();
    let fill = |text: &str| {
        text.replace("{{app}}", app.display_name())
            .replace("{{code}}", code.unwrap_or_default())
            .trim()
            .to_string()
    };
    let (mut text, mut html) = (String::new(), String::new());
    let add_code = |text: &mut String, html: &mut String| {
        if let Some(code) = code {
            text.push_str(&format!("{code}\n\n"));
            html.push_str(&format!(
                "<p style=\"margin:0 0 16px;font-size:32px;font-weight:700;letter-spacing:6px\">{code}</p>"
            ));
        }
    };
    let add_button = |text: &mut String, html: &mut String| {
        if let Some((label, link)) = &email.button {
            text.push_str(&format!("{}\n\n", link.url));
            html.push_str(&button(link, label));
        }
    };
    let body = template.body.replace("\r\n", "\n");
    let (mut coded, mut linked) = (false, false);
    for part in body.split("\n\n").map(str::trim) {
        match part {
            "" => {}
            "{{code}}" => {
                coded = true;
                add_code(&mut text, &mut html);
            }
            "{{button}}" => {
                linked = true;
                add_button(&mut text, &mut html);
            }
            _ => {
                coded |= part.contains("{{code}}");
                let said = fill(&part.replace("{{button}}", ""));
                if !said.is_empty() {
                    text.push_str(&format!("{said}\n\n"));
                    let said = esc(&said).replace('\n', "<br>");
                    html.push_str(&format!("<p style=\"margin:0 0 16px\">{said}</p>"));
                }
                if part.contains("{{button}}") {
                    linked = true;
                    add_button(&mut text, &mut html);
                }
            }
        }
    }
    // The app may have been set to send only one of these when this was
    // written. Nobody should get an email with no way in.
    if !(coded && code.is_some() || linked && email.button.is_some()) {
        add_button(&mut text, &mut html);
        add_code(&mut text, &mut html);
    }
    Some(Email {
        subject: fill(&template.subject),
        text: text.trim_end().into(),
        html: wrap_with(app.display_name(), &html, ""),
        ..email.clone()
    })
}
