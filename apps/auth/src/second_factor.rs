//! Two-factor: six-digit codes from an authenticator app (RFC 6238) and
//! single-use backup codes.

use chrono::{DateTime, Utc};
use hmac::{Hmac, Mac};
use rand::Rng;
use rand::rngs::OsRng;
use sha1::Sha1;
use sqlx::{PgPool, Postgres, Transaction};

use crate::{State, crypto};

pub const STEP_SECONDS: i64 = 30;
/// Wrong codes allowed in a window. Kept in the database, so it holds however
/// many copies of the service run and however often a sign-in is restarted.
const MAX_FAILURES: i32 = 10;
const BACKUP_CODES: usize = 10;
/// No letters or digits that read alike.
const BACKUP_ALPHABET: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";
const BACKUP_LENGTH: usize = 10;

/// The code an authenticator app shows during one 30-second step.
pub fn code_at(secret: &[u8], step: i64) -> String {
    let mut mac = <Hmac<Sha1> as Mac>::new_from_slice(secret).expect("hmac accepts any key length");
    mac.update(&step.to_be_bytes());
    let digest = mac.finalize().into_bytes();
    let offset = usize::from(digest[19] & 0x0f);
    let number = u32::from_be_bytes([
        digest[offset] & 0x7f,
        digest[offset + 1],
        digest[offset + 2],
        digest[offset + 3],
    ]);
    format!("{:06}", number % 1_000_000)
}

/// The step a code belongs to, allowing a clock 30 seconds out either way.
/// Steps up to `last_step` are spent.
fn matching_step(secret: &[u8], code: &str, now: i64, last_step: i64) -> Option<i64> {
    let current = now / STEP_SECONDS;
    (current - 1..=current + 1)
        .filter(|step| *step > last_step)
        .find(|step| crypto::equal(code_at(secret, *step).as_bytes(), code.as_bytes()))
}

/// The secret as people type it into an authenticator app.
pub fn base32(bytes: &[u8]) -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let mut out = String::new();
    let (mut buffer, mut bits) = (0u32, 0u32);
    for byte in bytes {
        buffer = (buffer << 8) | u32::from(*byte);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(char::from(ALPHABET[(buffer >> bits) as usize & 31]));
        }
    }
    if bits > 0 {
        out.push(char::from(ALPHABET[(buffer << (5 - bits)) as usize & 31]));
    }
    out
}

/// A key as someone would type it, spaces and all.
pub fn from_base32(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let (mut buffer, mut bits) = (0u32, 0u32);
    for c in text.chars().filter(|c| !matches!(c, ' ' | '-' | '=')) {
        let value = match c.to_ascii_uppercase() {
            c @ 'A'..='Z' => c as u32 - 'A' as u32,
            c @ '2'..='7' => c as u32 - '2' as u32 + 26,
            _ => return None,
        };
        buffer = (buffer << 5) | value;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push((buffer >> bits) as u8);
            buffer &= (1 << bits) - 1;
        }
    }
    Some(out)
}

/// What the QR code holds. Six digits every 30 seconds is the default, so
/// leaving it unsaid keeps the code easy to scan.
pub fn otpauth_url(app_name: &str, account: &str, secret: &[u8]) -> String {
    let encode = |value: &str| {
        url::form_urlencoded::byte_serialize(value.as_bytes())
            .collect::<String>()
            .replace('+', "%20")
    };
    format!(
        "otpauth://totp/{}:{}?secret={}&issuer={}",
        encode(app_name),
        encode(account),
        base32(secret),
        encode(app_name)
    )
}

/// `abcde-fghjk`, easier to copy from paper.
fn dashed(code: &str) -> String {
    let (left, right) = code.split_at(BACKUP_LENGTH / 2);
    format!("{left}-{right}")
}

fn backup_hash(state: &State, app_id: &str, user_id: &str, code: &str) -> Vec<u8> {
    crypto::keyed_hash(
        &state.config.code_secret,
        &[app_id, "backup_code", user_id, code],
    )
}

/// Replace every backup code; returns the new ones, readable only now.
async fn replace_backup_codes(
    state: &State,
    tx: &mut Transaction<'_, Postgres>,
    app_id: &str,
    user_id: &str,
) -> anyhow::Result<Vec<String>> {
    sqlx::query("DELETE FROM backup_codes WHERE app_id = $1 AND user_id = $2")
        .bind(app_id)
        .bind(user_id)
        .execute(&mut **tx)
        .await?;
    let codes: Vec<String> = (0..BACKUP_CODES)
        .map(|_| {
            (0..BACKUP_LENGTH)
                .map(|_| char::from(BACKUP_ALPHABET[OsRng.gen_range(0..BACKUP_ALPHABET.len())]))
                .collect()
        })
        .collect();
    for code in &codes {
        sqlx::query("INSERT INTO backup_codes (app_id, user_id, code_hash) VALUES ($1, $2, $3)")
            .bind(app_id)
            .bind(user_id)
            .bind(backup_hash(state, app_id, user_id, code))
            .execute(&mut **tx)
            .await?;
    }
    Ok(codes.iter().map(|code| dashed(code)).collect())
}

pub struct Status {
    pub on_since: DateTime<Utc>,
    pub codes_left: i64,
}

/// Set when the user has two-factor on.
pub async fn status(db: &PgPool, app_id: &str, user_id: &str) -> sqlx::Result<Option<Status>> {
    let row: Option<(DateTime<Utc>, i64)> = sqlx::query_as(
        "SELECT f.confirmed_at, (SELECT count(*) FROM backup_codes b WHERE b.user_id = f.user_id AND b.used_at IS NULL) \
         FROM totp_factors f WHERE f.app_id = $1 AND f.user_id = $2 AND f.confirmed_at IS NOT NULL",
    )
    .bind(app_id)
    .bind(user_id)
    .fetch_optional(db)
    .await?;
    Ok(row.map(|(on_since, codes_left)| Status {
        on_since,
        codes_left,
    }))
}

/// Start setting up, or pick up a set-up begun in the last half hour, so
/// reloading the page keeps the QR code someone has already scanned.
/// None when two-factor is already on.
pub async fn begin(state: &State, app_id: &str, user_id: &str) -> anyhow::Result<Option<Vec<u8>>> {
    let mut fresh = vec![0u8; 20];
    OsRng.fill(&mut fresh[..]);
    let sealed = crypto::encrypt(&state.config.encryption_key, &fresh)?;
    sqlx::query(
        "INSERT INTO totp_factors (user_id, app_id, secret_enc) VALUES ($1, $2, $3) \
         ON CONFLICT (user_id) DO UPDATE SET secret_enc = EXCLUDED.secret_enc, created_at = now(), last_step = 0 \
         WHERE totp_factors.confirmed_at IS NULL AND totp_factors.created_at < now() - interval '30 minutes'",
    )
    .bind(user_id)
    .bind(app_id)
    .bind(sealed)
    .execute(&state.db)
    .await?;
    unconfirmed(state, app_id, user_id).await
}

async fn unconfirmed(
    state: &State,
    app_id: &str,
    user_id: &str,
) -> anyhow::Result<Option<Vec<u8>>> {
    let row: Option<(Vec<u8>,)> = sqlx::query_as(
        "SELECT secret_enc FROM totp_factors WHERE app_id = $1 AND user_id = $2 AND confirmed_at IS NULL",
    )
    .bind(app_id)
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?;
    row.map(|(sealed,)| crypto::decrypt(&state.config.encryption_key, &sealed))
        .transpose()
}

/// Turn two-factor on with a first code from the app. Returns the backup
/// codes, or None when the code is wrong.
pub async fn confirm(
    state: &State,
    app_id: &str,
    user_id: &str,
    code: &str,
) -> anyhow::Result<Option<Vec<String>>> {
    let Some(secret) = unconfirmed(state, app_id, user_id).await? else {
        return Ok(None);
    };
    let Some(step) = matching_step(&secret, &digits(code), Utc::now().timestamp(), 0) else {
        return Ok(None);
    };
    let mut tx = state.db.begin().await?;
    let turned_on = sqlx::query(
        "UPDATE totp_factors SET confirmed_at = now(), last_step = $3, failures = 0 \
         WHERE app_id = $1 AND user_id = $2 AND confirmed_at IS NULL",
    )
    .bind(app_id)
    .bind(user_id)
    .bind(step)
    .execute(&mut *tx)
    .await?
    .rows_affected()
        == 1;
    if !turned_on {
        return Ok(None);
    }
    let codes = replace_backup_codes(state, &mut tx, app_id, user_id).await?;
    tx.commit().await?;
    Ok(Some(codes))
}

/// A fresh set of backup codes. None when two-factor is off.
pub async fn new_backup_codes(
    state: &State,
    app_id: &str,
    user_id: &str,
) -> anyhow::Result<Option<Vec<String>>> {
    if status(&state.db, app_id, user_id).await?.is_none() {
        return Ok(None);
    }
    let mut tx = state.db.begin().await?;
    let codes = replace_backup_codes(state, &mut tx, app_id, user_id).await?;
    tx.commit().await?;
    Ok(Some(codes))
}

/// Turn two-factor off and forget its codes. False when it wasn't on.
pub async fn turn_off(
    tx: &mut Transaction<'_, Postgres>,
    app_id: &str,
    user_id: &str,
) -> sqlx::Result<bool> {
    sqlx::query("DELETE FROM backup_codes WHERE app_id = $1 AND user_id = $2")
        .bind(app_id)
        .bind(user_id)
        .execute(&mut **tx)
        .await?;
    let was_on: Option<(bool,)> = sqlx::query_as(
        "DELETE FROM totp_factors WHERE app_id = $1 AND user_id = $2 RETURNING confirmed_at IS NOT NULL",
    )
    .bind(app_id)
    .bind(user_id)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(was_on.is_some_and(|(on,)| on))
}

fn digits(code: &str) -> String {
    code.chars().filter(char::is_ascii_digit).collect()
}

#[derive(Debug, PartialEq, Eq)]
pub enum Checked {
    App,
    Backup,
    Wrong,
    /// Too many wrong codes lately.
    Locked,
}

/// Check a second factor: a code from the app, or a backup code.
pub async fn check(
    state: &State,
    app_id: &str,
    user_id: &str,
    code: &str,
    backup: bool,
) -> anyhow::Result<Checked> {
    let mut tx = state.db.begin().await?;
    let row: Option<(Vec<u8>, i64, bool)> = sqlx::query_as(&format!(
        "SELECT secret_enc, last_step, failures >= {MAX_FAILURES} AND failures_since > now() - interval '15 minutes' \
         FROM totp_factors WHERE app_id = $1 AND user_id = $2 AND confirmed_at IS NOT NULL FOR UPDATE"
    ))
    .bind(app_id)
    .bind(user_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((sealed, last_step, locked)) = row else {
        return Ok(Checked::Wrong);
    };
    if locked {
        return Ok(Checked::Locked);
    }
    let step = if backup {
        let typed: String = code
            .chars()
            .filter(char::is_ascii_alphanumeric)
            .map(|c| c.to_ascii_lowercase())
            .collect();
        let used = sqlx::query(
            "UPDATE backup_codes SET used_at = now() WHERE app_id = $1 AND user_id = $2 AND code_hash = $3 AND used_at IS NULL",
        )
        .bind(app_id)
        .bind(user_id)
        .bind(backup_hash(state, app_id, user_id, &typed))
        .execute(&mut *tx)
        .await?
        .rows_affected();
        (used == 1).then_some(last_step)
    } else {
        let secret = crypto::decrypt(&state.config.encryption_key, &sealed)?;
        matching_step(&secret, &digits(code), Utc::now().timestamp(), last_step)
    };
    let Some(step) = step else {
        sqlx::query(
            "UPDATE totp_factors SET \
             failures = CASE WHEN failures_since > now() - interval '15 minutes' THEN failures + 1 ELSE 1 END, \
             failures_since = CASE WHEN failures_since > now() - interval '15 minutes' AND failures > 0 THEN failures_since ELSE now() END \
             WHERE user_id = $1",
        )
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        return Ok(Checked::Wrong);
    };
    sqlx::query("UPDATE totp_factors SET last_step = $2, failures = 0 WHERE user_id = $1")
        .bind(user_id)
        .bind(step)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(if backup {
        Checked::Backup
    } else {
        Checked::App
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const RFC_SECRET: &[u8] = b"12345678901234567890";

    #[test]
    fn codes_match_rfc_6238() {
        // The RFC's SHA-1 examples, last six of their eight digits.
        for (time, code) in [
            (59, "287082"),
            (1_111_111_109, "081804"),
            (1_234_567_890, "005924"),
            (20_000_000_000, "353130"),
        ] {
            assert_eq!(code_at(RFC_SECRET, time / STEP_SECONDS), code);
        }
    }

    #[test]
    fn a_code_works_once_and_only_around_its_time() {
        let now = 1_234_567_890;
        let step = now / STEP_SECONDS;
        assert_eq!(matching_step(RFC_SECRET, "005924", now, 0), Some(step));
        assert_eq!(matching_step(RFC_SECRET, "005924", now + 30, 0), Some(step));
        assert_eq!(matching_step(RFC_SECRET, "005924", now + 90, 0), None);
        assert_eq!(matching_step(RFC_SECRET, "005924", now, step), None);
        assert_eq!(matching_step(RFC_SECRET, "", now, 0), None);
    }

    #[test]
    fn base32_matches_rfc_4648() {
        assert_eq!(base32(b"foobar"), "MZXW6YTBOI");
        assert_eq!(base32(b"fooba"), "MZXW6YTB");
    }
}
