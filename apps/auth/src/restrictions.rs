use crate::apps::{AppSettings, SignUpMode};

/// Short list of throwaway-inbox domains; extended over time.
const DISPOSABLE_DOMAINS: &[&str] = &[
    "10minutemail.com",
    "20minutemail.com",
    "33mail.com",
    "discard.email",
    "dispostable.com",
    "emailondeck.com",
    "fakeinbox.com",
    "getairmail.com",
    "getnada.com",
    "guerrillamail.com",
    "guerrillamail.net",
    "guerrillamailblock.com",
    "inboxkitten.com",
    "maildrop.cc",
    "mailinator.com",
    "mailnesia.com",
    "mintemail.com",
    "mohmal.com",
    "mytemp.email",
    "sharklasers.com",
    "spamgourmet.com",
    "temp-mail.org",
    "tempail.com",
    "tempmail.dev",
    "tempmailo.com",
    "tempr.email",
    "throwawaymail.com",
    "trashmail.com",
    "yopmail.com",
];

fn domain(email: &str) -> &str {
    email
        .rsplit_once('@')
        .map(|(_, domain)| domain)
        .unwrap_or("")
}

/// An entry matches an exact address, or a whole domain written `@domain`.
fn listed(list: &[String], email: &str) -> bool {
    let domain = domain(email);
    list.iter().any(|entry| {
        let entry = entry.trim().to_ascii_lowercase();
        match entry.strip_prefix('@') {
            Some(listed_domain) => {
                domain == listed_domain || domain.ends_with(&format!(".{listed_domain}"))
            }
            None => entry == email,
        }
    })
}

/// Why an address may not sign up, if it may not.
pub fn sign_up_refusal(settings: &AppSettings, email: &str) -> Option<&'static str> {
    let rules = &settings.restrictions;
    if listed(&rules.blocklist, email) {
        return Some("This email address can't be used to sign up.");
    }
    if rules.block_disposable_emails && DISPOSABLE_DOMAINS.contains(&domain(email)) {
        return Some("Use a permanent email address, not a temporary one.");
    }
    if rules.mode == SignUpMode::Restricted && !listed(&rules.allowlist, email) {
        return Some("Sign-ups are invitation-only for this app.");
    }
    None
}

/// Length rules, then an optional breach lookup that sends only the first
/// five characters of the password's SHA-1 (the k-anonymity range API).
pub async fn password_refusal(
    settings: &AppSettings,
    http: &reqwest::Client,
    leaked_check_on: bool,
    range_url: &str,
    password: &str,
) -> Option<String> {
    let min = settings.password.min_length.max(8);
    if password.chars().count() < min {
        return Some(format!("Use at least {min} characters."));
    }
    if password.len() > 256 {
        return Some("Use at most 256 characters.".into());
    }
    if !(leaked_check_on && settings.password.check_leaked) {
        return None;
    }
    let digest = sha1_hex(password.as_bytes());
    let (prefix, suffix) = digest.split_at(5);
    let response = http
        .get(format!("{range_url}/{prefix}"))
        .header("Add-Padding", "true")
        .timeout(std::time::Duration::from_secs(3))
        .send()
        .await;
    // Fail open: an outage of the lookup must not stop people signing up.
    let Ok(body) = (match response {
        Ok(response) if response.status().is_success() => response.text().await,
        _ => return None,
    }) else {
        return None;
    };
    let leaked = body.lines().any(|line| {
        line.split_once(':')
            .is_some_and(|(hash, count)| hash.eq_ignore_ascii_case(suffix) && count.trim() != "0")
    });
    leaked.then(|| "This password has appeared in a data breach. Choose a different one.".into())
}

/// SHA-1, only for the breach lookup's protocol; never used to store anything.
fn sha1_hex(input: &[u8]) -> String {
    let mut h: [u32; 5] = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0];
    let mut message = input.to_vec();
    let bit_len = (input.len() as u64).wrapping_mul(8);
    message.push(0x80);
    while message.len() % 64 != 56 {
        message.push(0);
    }
    message.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in message.chunks(64) {
        let mut w = [0u32; 80];
        for (i, word) in chunk.chunks(4).enumerate() {
            w[i] = u32::from_be_bytes([word[0], word[1], word[2], word[3]]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (i, word) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | (!b & d), 0x5A827999),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDC),
                _ => (b ^ c ^ d, 0xCA62C1D6),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(*word);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        for (slot, value) in h.iter_mut().zip([a, b, c, d, e]) {
            *slot = slot.wrapping_add(value);
        }
    }
    h.iter().map(|word| format!("{word:08X}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha1_matches_known_value() {
        assert_eq!(
            sha1_hex(b"password"),
            "5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8"
        );
        assert_eq!(sha1_hex(b""), "DA39A3EE5E6B4B0D3255BFEF95601890AFD80709");
    }

    #[test]
    fn lists_match_addresses_and_domains() {
        let list = vec!["@corp.com".to_string(), "pat@x.io".to_string()];
        assert!(listed(&list, "a@corp.com"));
        assert!(listed(&list, "a@eu.corp.com"));
        assert!(!listed(&list, "a@notcorp.com"));
        assert!(listed(&list, "pat@x.io"));
        assert!(!listed(&list, "sam@x.io"));
    }

    #[test]
    fn restricted_mode_needs_the_allowlist() {
        let mut settings = AppSettings::default();
        settings.restrictions.mode = SignUpMode::Restricted;
        settings.restrictions.allowlist = vec!["@team.dev".into()];
        assert!(sign_up_refusal(&settings, "a@team.dev").is_none());
        assert!(sign_up_refusal(&settings, "a@other.dev").is_some());
        assert!(sign_up_refusal(&AppSettings::default(), "x@mailinator.com").is_some());
    }
}
