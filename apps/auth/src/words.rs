//! The visitor's language. Pages, form errors and emails are written in
//! English, and put into their words on the way out: the app's own wording
//! first, then ours from `assets/words.txt`.

use std::borrow::Cow;
use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, LazyLock};

use axum::body::{Body, to_bytes};
use axum::extract::Request;
use axum::http::{HeaderMap, HeaderValue, header};
use axum::middleware::Next;
use axum::response::Response;
use serde_json::{Value, json};

use crate::apps::App;
use crate::html::esc;

/// Wording by language, then by the English.
pub type Wording = BTreeMap<String, BTreeMap<String, String>>;
type Table = HashMap<&'static str, &'static str>;

const COOKIE: &str = "__mv_lang";

/// What the page's own script says.
const SCRIPT: [&str; 7] = [
    "Something went wrong. Try again.",
    "This browser doesn't support passkeys.",
    "This device already has a passkey for your account.",
    "Show password",
    "Hide password",
    "Copied",
    "Couldn't copy",
];

static OURS: LazyLock<HashMap<&str, Table>> = LazyLock::new(|| {
    let mut lines = include_str!("../assets/words.txt").lines();
    let languages: Vec<&str> = lines.next().unwrap_or_default().split('|').collect();
    let mut tables: HashMap<&str, Table> = HashMap::new();
    for line in lines {
        let said: Vec<&str> = line.split('|').collect();
        for (language, words) in languages.iter().zip(&said).skip(1) {
            tables.entry(language).or_default().insert(said[0], words);
        }
    }
    tables
});

/// One language, as one app says it.
#[derive(Default)]
pub struct Words {
    language: String,
    own: BTreeMap<String, String>,
    /// English with `{names}` in it, longest first so the closest one wins.
    patterns: Vec<(String, String)>,
}

impl Words {
    fn new(language: &str, wording: &Wording) -> Self {
        let own = wording.get(language).cloned().unwrap_or_default();
        let ours = OURS.get(language).into_iter().flatten();
        let mut patterns: Vec<(String, String)> = own
            .iter()
            .map(|(english, said)| (english.clone(), said.clone()))
            .chain(
                ours.filter(|(english, _)| !own.contains_key(**english))
                    .map(|(english, said)| (english.to_string(), said.to_string())),
            )
            .filter(|(english, _)| english.contains('{'))
            .collect();
        patterns.sort_by_key(|(english, _)| std::cmp::Reverse(english.len()));
        Self {
            language: language.into(),
            own,
            patterns,
        }
    }

    fn idle(&self) -> bool {
        self.own.is_empty() && !OURS.contains_key(self.language.as_str())
    }

    pub fn say<'a>(&self, english: &'a str) -> Cow<'a, str> {
        let exact = self.own.get(english).map(String::as_str).or_else(|| {
            let ours = OURS.get(self.language.as_str())?;
            ours.get(english).copied()
        });
        if let Some(said) = exact {
            return Cow::Owned(said.into());
        }
        for (pattern, said) in &self.patterns {
            if let Some(values) = matches(pattern, english) {
                let mut out = said.clone();
                for (name, value) in values {
                    out = out.replace(&format!("{{{name}}}"), value);
                }
                return Cow::Owned(out);
            }
        }
        Cow::Borrowed(english)
    }

    /// Text that may have spaces around it.
    fn say_within(&self, text: &str) -> Option<String> {
        let inner = text.trim();
        if inner.is_empty() {
            return None;
        }
        match self.say(inner) {
            // A page's title: what it is, then whose.
            Cow::Borrowed(_) => {
                let (page, app) = inner.split_once(" · ")?;
                match self.say(page) {
                    Cow::Borrowed(_) => None,
                    Cow::Owned(said) => Some(format!("{said} · {app}")),
                }
            }
            Cow::Owned(said) => Some(text.replacen(inner, &said, 1)),
        }
    }

    /// The text of a page, leaving the markup alone.
    pub fn html(&self, page: &str) -> String {
        let mut out = String::with_capacity(page.len() + page.len() / 4);
        let mut rest = page;
        while let Some(start) = rest.find('<') {
            self.text_into(&rest[..start], &mut out);
            rest = &rest[start..];
            let end = tag_end(rest);
            let (tag, after) = rest.split_at(end);
            self.tag_into(tag, &mut out);
            rest = after;
            // What's inside these isn't words.
            for (open, close) in [("<style", "</style>"), ("<script", "</script>")] {
                if tag.starts_with(open) {
                    let skip = rest.find(close).unwrap_or(rest.len());
                    out.push_str(&rest[..skip]);
                    rest = &rest[skip..];
                }
            }
        }
        self.text_into(rest, &mut out);
        out
    }

    fn text_into(&self, text: &str, out: &mut String) {
        match self.say_within(&unesc(text)) {
            Some(said) => out.push_str(&esc(&said)),
            None => out.push_str(text),
        }
    }

    fn tag_into(&self, tag: &str, out: &mut String) {
        let mut rest = tag;
        loop {
            let found = [" aria-label=\"", " placeholder=\"", " title=\"", " alt=\""]
                .into_iter()
                .filter_map(|name| rest.find(name).map(|at| at + name.len()))
                .min();
            let Some(start) = found else { break };
            let Some(length) = rest[start..].find('"') else {
                break;
            };
            out.push_str(&rest[..start]);
            self.text_into(&rest[start..start + length], out);
            rest = &rest[start + length..];
        }
        out.push_str(rest);
    }

    /// Everything that's said differently, for forms inside the app itself.
    pub fn all(&self) -> BTreeMap<&str, &str> {
        let mut all: BTreeMap<&str, &str> = OURS
            .get(self.language.as_str())
            .into_iter()
            .flatten()
            .map(|(english, said)| (*english, *said))
            .collect();
        all.extend(self.own.iter().map(|(a, b)| (a.as_str(), b.as_str())));
        all
    }
}

/// Where a tag ends: the first `>` outside its quotes.
fn tag_end(tag: &str) -> usize {
    let mut quoted = false;
    for (at, c) in tag.char_indices() {
        match c {
            '"' => quoted = !quoted,
            '>' if !quoted => return at + 1,
            _ => {}
        }
    }
    tag.len()
}

fn unesc(text: &str) -> Cow<'_, str> {
    if !text.contains('&') {
        return Cow::Borrowed(text);
    }
    Cow::Owned(
        text.replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&#39;", "'")
            .replace("&amp;", "&"),
    )
}

/// The parts of `text` where `pattern` has `{names}`.
fn matches<'p, 't>(pattern: &'p str, text: &'t str) -> Option<Vec<(&'p str, &'t str)>> {
    let mut values = Vec::new();
    let (before, mut pattern) = pattern.split_once('{')?;
    let mut text = text.strip_prefix(before)?;
    loop {
        let (name, after) = pattern.split_once('}')?;
        let (fixed, next) = match after.split_once('{') {
            Some((fixed, next)) => (fixed, Some(next)),
            None => (after, None),
        };
        let length = match next {
            Some(_) => text.find(fixed)?,
            None => text.strip_suffix(fixed)?.len(),
        };
        // Names are short. Anything longer is some other sentence.
        if length == 0 || length > 200 {
            return None;
        }
        values.push((name, &text[..length]));
        text = &text[length + fixed.len()..];
        match next {
            Some(next) => pattern = next,
            None => return Some(values),
        }
    }
}

// ---------------------------------------------------------------- requests

#[derive(Default)]
struct Asked {
    languages: Vec<String>,
    words: RefCell<Arc<Words>>,
}

tokio::task_local! {
    static ASKED: Asked;
}

/// The app is known now, and with it which languages it speaks.
pub fn choose(app: &App) {
    let _ = ASKED.try_with(|asked| {
        let wording = &app.settings.wording;
        let language = asked
            .languages
            .iter()
            .find(|language| {
                *language == "en"
                    || OURS.contains_key(language.as_str())
                    || wording.contains_key(language.as_str())
            })
            .map_or("en", String::as_str);
        asked.words.replace(Arc::new(Words::new(language, wording)));
    });
}

/// How to speak to whoever this request is for. English outside of one.
pub fn current() -> Arc<Words> {
    ASKED
        .try_with(|asked| asked.words.borrow().clone())
        .unwrap_or_default()
}

/// `fr-CA` is `fr`. Ours, or whatever two or three letters the app wrote for.
fn primary(tag: &str) -> Option<String> {
    let tag = tag.trim().split(['-', '_']).next()?.to_ascii_lowercase();
    let fits = (2..=3).contains(&tag.len()) && tag.bytes().all(|b| b.is_ascii_lowercase());
    fits.then_some(tag)
}

/// `fr-CA,fr;q=0.9,en;q=0.8`, the ones they'd rather have first.
fn accepted(headers: &HeaderMap) -> Vec<String> {
    let header = headers.get(header::ACCEPT_LANGUAGE);
    let mut found: Vec<(f32, String)> = header
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .split(',')
        .take(20)
        .filter_map(|part| {
            let (tag, rest) = part.split_once(';').unwrap_or((part, ""));
            let weight = rest.trim().strip_prefix("q=");
            let weight = weight.and_then(|q| q.parse().ok()).unwrap_or(1.0);
            primary(tag).map(|tag| (weight, tag))
        })
        .collect();
    found.sort_by(|a, b| b.0.total_cmp(&a.0));
    found.into_iter().map(|(_, tag)| tag).collect()
}

/// Work out the language before the answer is made, and speak it after.
pub async fn speak(request: Request, next: Next) -> Response {
    let query = request.uri().query().unwrap_or_default();
    // The app says which language it's in when it sends someone here.
    let from_app: Vec<String> = url::form_urlencoded::parse(query.as_bytes())
        .find(|(name, _)| name == "ui_locales")
        .map(|(_, tags)| tags.split(' ').filter_map(primary).take(5).collect())
        .unwrap_or_default();
    let cookies = request.headers().get_all(header::COOKIE).iter();
    let kept = cookies
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .find_map(|cookie| cookie.trim().strip_prefix(COOKIE)?.strip_prefix('='))
        .and_then(primary);
    let mut languages = from_app.clone();
    languages.extend(kept);
    languages.extend(accepted(request.headers()));
    let path = request.uri().path();
    let forms = ["/v1/flow/", "/v1/me", "/passkeys/"];
    let api = forms.iter().any(|start| path.starts_with(start));
    let asked = Asked {
        languages,
        words: RefCell::default(),
    };
    let secure = request.headers().get("x-forwarded-proto");
    let secure = secure.is_some_and(|scheme| scheme == "https");
    ASKED
        .scope(asked, async move {
            let mut response = rewritten(next.run(request).await, api).await;
            if let Some(language) = from_app.first() {
                let secure = if secure { "; Secure" } else { "" };
                let cookie = format!("{COOKIE}={language}; Path=/; HttpOnly; SameSite=Lax{secure}");
                if let Ok(cookie) = HeaderValue::from_str(&cookie) {
                    response.headers_mut().append(header::SET_COOKIE, cookie);
                }
            }
            response
        })
        .await
}

async fn rewritten(response: Response, api: bool) -> Response {
    let words = current();
    let kind = response.headers().get(header::CONTENT_TYPE);
    let kind = kind.and_then(|kind| kind.to_str().ok()).unwrap_or_default();
    let page = kind.starts_with("text/html");
    let refusal =
        api && response.status().is_client_error() && kind.starts_with("application/json");
    if words.idle() || !(page || refusal) {
        return response;
    }
    let (mut parts, body) = response.into_parts();
    // Our own pages, already in memory.
    let Ok(bytes) = to_bytes(body, usize::MAX).await else {
        return Response::from_parts(parts, Body::empty());
    };
    let said = if page {
        words.page(&String::from_utf8_lossy(&bytes))
    } else {
        words.error(&bytes)
    };
    parts.headers.remove(header::CONTENT_LENGTH);
    Response::from_parts(parts, said.map_or_else(|| Body::from(bytes), Body::from))
}

impl Words {
    fn page(&self, page: &str) -> Option<String> {
        let script: BTreeMap<&str, Cow<str>> = SCRIPT
            .into_iter()
            .map(|english| (english, self.say(english)))
            .collect();
        // `<` can't end the element early once it's written this way.
        let script = serde_json::to_string(&script).ok()?.replace('<', "\\u003c");
        let language = format!("<html lang=\"{}\"", self.language);
        Some(
            self.html(page)
                .replacen("<html lang=\"en\"", &language, 1)
                .replacen(
                    "</head>",
                    &format!(
                        "<script type=\"application/json\" id=\"words\">{script}</script></head>"
                    ),
                    1,
                ),
        )
    }

    fn error(&self, body: &[u8]) -> Option<String> {
        let mut body: Value = serde_json::from_slice(body).ok()?;
        let error = body.get_mut("error")?;
        let message = match error {
            Value::String(_) => error,
            _ => error.get_mut("message")?,
        };
        let said = self.say(message.as_str()?).into_owned();
        *message = json!(said);
        Some(body.to_string())
    }
}

/// Everything we already say in other languages, for the dashboard.
pub fn ours() -> BTreeMap<&'static str, BTreeMap<&'static str, &'static str>> {
    let sorted = |table: &Table| table.iter().map(|(a, b)| (*a, *b)).collect();
    OURS.iter()
        .map(|(language, table)| (*language, sorted(table)))
        .collect()
}

/// Tidy an app's own wording, or say what's wrong with it.
pub fn check(wording: &mut Wording) -> Option<String> {
    for words in wording.values_mut() {
        words.retain(|english, said| !english.trim().is_empty() && !said.trim().is_empty());
    }
    wording.retain(|_, words| !words.is_empty());
    if wording.len() > 30 || wording.values().any(|words| words.len() > 500) {
        return Some("Use at most 30 languages, with 500 phrases each.".into());
    }
    if let Some(language) = wording
        .keys()
        .find(|language| primary(language).as_deref() != Some(language))
    {
        return Some(format!("{language} isn't a language code, such as fr."));
    }
    let long = |(english, said): (&String, &String)| english.len() > 500 || said.len() > 1000;
    if wording.values().flatten().any(long) {
        return Some("One of those phrases is too long.".into());
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fills_in_names_and_leaves_markup_alone() {
        let words = Words::new("fr", &Wording::new());
        assert_eq!(words.say("Sign in to Acme"), "Connexion à Acme");
        assert_eq!(
            words.say("123456 is your Acme sign-in code"),
            "123456 est votre code de connexion à Acme"
        );
        assert_eq!(words.say("Nobody wrote this"), "Nobody wrote this");
        assert_eq!(
            words.html("<style>Email</style><p title=\"Email\" id=\"Email\"> You&#39;re on the list <b>Email</b></p>"),
            "<style>Email</style><p title=\"E-mail\" id=\"Email\"> Vous êtes sur la liste <b>E-mail</b></p>"
        );
        // A name stays escaped, whatever is in it.
        let page = words.html("<h1>Sign in to &lt;b&gt; &amp; co</h1>");
        assert_eq!(page, "<h1>Connexion à &lt;b&gt; &amp; co</h1>");
    }

    #[test]
    fn an_apps_own_wording_comes_first() {
        let own = |language: &str| {
            let said = BTreeMap::from([("Sign in to {app}".into(), "Hi, {app}".into())]);
            Wording::from([(language.to_string(), said)])
        };
        assert_eq!(
            Words::new("en", &own("en")).say("Sign in to Acme"),
            "Hi, Acme"
        );
        assert_eq!(
            Words::new("nl", &own("nl")).say("Sign in to Acme"),
            "Hi, Acme"
        );
        assert_eq!(
            Words::new("fr", &own("fr")).say("Sign out"),
            "Se déconnecter"
        );
        assert!(Words::new("en", &Wording::new()).idle());
        assert!(check(&mut own("french")).is_some());
        assert!(check(&mut own("fr")).is_none());
    }

    #[test]
    fn every_translation_keeps_its_names() {
        for (language, table) in OURS.iter() {
            for (english, said) in table {
                for name in english.split('{').skip(1).filter_map(|s| s.split_once('}')) {
                    let name = format!("{{{}}}", name.0);
                    assert!(said.contains(&name), "{language}: {said}");
                }
            }
        }
    }
}
