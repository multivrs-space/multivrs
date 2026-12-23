use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use anyhow::anyhow;
use argon2::Argon2;
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use hmac::{Hmac, Mac};
use rand::rngs::OsRng;
use rand::{Rng, RngCore};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use unicode_normalization::UnicodeNormalization;

/// A random URL-safe token with `bytes` bytes of entropy.
pub fn random_token(bytes: usize) -> String {
    let mut buffer = vec![0u8; bytes];
    OsRng.fill_bytes(&mut buffer);
    URL_SAFE_NO_PAD.encode(buffer)
}

/// A prefixed, time-ordered id such as `user_0193…`.
pub fn new_id(prefix: &str) -> String {
    format!("{prefix}_{}", uuid::Uuid::now_v7().simple())
}

pub fn six_digit_code() -> String {
    format!("{:06}", OsRng.gen_range(0..1_000_000u32))
}

pub fn sha256(input: &[u8]) -> Vec<u8> {
    Sha256::digest(input).to_vec()
}

pub fn sha256_b64(input: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(input))
}

/// Keyed hash for short secrets (six-digit codes), joined with separators so
/// different fields cannot run together.
pub fn keyed_hash(secret: &[u8], parts: &[&str]) -> Vec<u8> {
    let mut mac =
        <Hmac<Sha256> as Mac>::new_from_slice(secret).expect("hmac accepts any key length");
    for part in parts {
        mac.update(part.as_bytes());
        mac.update(&[0x1f]);
    }
    mac.finalize().into_bytes().to_vec()
}

pub fn equal(a: &[u8], b: &[u8]) -> bool {
    a.ct_eq(b).into()
}

/// Argon2id with the crate's defaults (19 MiB, 2 passes), off the async runtime.
pub async fn hash_password(password: String) -> anyhow::Result<String> {
    tokio::task::spawn_blocking(move || {
        let salt = SaltString::generate(&mut OsRng);
        Argon2::default()
            .hash_password(password.as_bytes(), &salt)
            .map(|hash| hash.to_string())
            .map_err(|error| anyhow!("hash password: {error}"))
    })
    .await?
}

/// Check a password against a stored hash. With no hash, checks against a
/// throwaway one, so unknown accounts take as long as known ones.
pub async fn verify_password(password: String, stored: Option<String>) -> anyhow::Result<bool> {
    tokio::task::spawn_blocking(move || {
        let stored = stored.unwrap_or_else(|| DUMMY_HASH.to_string());
        if stored.starts_with("$2") {
            return Ok(bcrypt::verify(password, &stored)?);
        }
        if let Some((salt, key)) = better_auth(&stored) {
            // Its normal form, so an accent typed either way is the same.
            let password: String = password.nfkc().collect();
            let mut made = [0u8; 64];
            let cost = scrypt::Params::new(14, 16, 1, 64).map_err(|error| anyhow!("{error}"))?;
            scrypt::scrypt(password.as_bytes(), salt.as_bytes(), &cost, &mut made)
                .map_err(|error| anyhow!("{error}"))?;
            return Ok(equal(hex(&made).as_bytes(), key.as_bytes()));
        }
        let parsed = PasswordHash::new(&stored).map_err(|error| anyhow!("stored hash: {error}"))?;
        let ok = Argon2::default()
            .verify_password(password.as_bytes(), &parsed)
            .is_ok();
        Ok(ok && stored != DUMMY_HASH)
    })
    .await?
}

/// Better Auth keeps `salt:key`, both in hex, and uses the salt as written.
fn better_auth(stored: &str) -> Option<(&str, &str)> {
    let (salt, key) = stored.split_once(':')?;
    let hex = |text: &str| text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    (salt.len() == 32 && key.len() == 128 && hex(salt) && hex(key)).then_some((salt, key))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Hashed the way we do it, not brought from somewhere else.
pub fn is_ours(stored: &str) -> bool {
    stored.starts_with("$argon2id$v=19$m=19456,t=2,p=1$")
}

/// Whether we can check a password against this, without it costing so much
/// that signing in would slow everyone else down.
pub fn importable(hash: &str) -> Result<(), &'static str> {
    const UNKNOWN: &str = "We can take password hashes made with bcrypt, Argon2 or Better Auth.";
    const HEAVY: &str = "That password hash is set to cost more than we can check.";
    if better_auth(hash).is_some() {
        return Ok(());
    }
    if hash.starts_with("$2") {
        let parts: bcrypt::HashParts = hash.parse().map_err(|_| UNKNOWN)?;
        return (parts.get_cost() <= 14).then_some(()).ok_or(HEAVY);
    }
    let parsed = PasswordHash::new(hash).map_err(|_| UNKNOWN)?;
    if !hash.starts_with("$argon2") || parsed.hash.is_none() || parsed.salt.is_none() {
        return Err(UNKNOWN);
    }
    let cost = argon2::Params::try_from(&parsed).map_err(|_| UNKNOWN)?;
    let light = cost.m_cost() <= 128 * 1024
        && cost.t_cost() <= 10
        && cost.p_cost() <= 8
        && u64::from(cost.m_cost()) * u64::from(cost.t_cost()) <= 256 * 1024;
    light.then_some(()).ok_or(HEAVY)
}

/// An Argon2id hash of a random string, never a real user's.
const DUMMY_HASH: &str = "$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$wWKIMhR9lyDFvRz9YTZweHKfbftvj+qf+YFY4NeBbtA";

/// Encrypt with AES-256-GCM; the output is nonce followed by ciphertext.
pub fn encrypt(key: &[u8; 32], plaintext: &[u8]) -> anyhow::Result<Vec<u8>> {
    let cipher = Aes256Gcm::new(key.into());
    let mut nonce = [0u8; 12];
    OsRng.fill_bytes(&mut nonce);
    let mut output = nonce.to_vec();
    output.extend(
        cipher
            .encrypt(&Nonce::from(nonce), plaintext)
            .map_err(|_| anyhow!("encrypt failed"))?,
    );
    Ok(output)
}

pub fn decrypt(key: &[u8; 32], data: &[u8]) -> anyhow::Result<Vec<u8>> {
    if data.len() < 13 {
        return Err(anyhow!("ciphertext too short"));
    }
    let (nonce, ciphertext) = data.split_at(12);
    let nonce: [u8; 12] = nonce.try_into().expect("split at 12");
    Aes256Gcm::new(key.into())
        .decrypt(&Nonce::from(nonce), ciphertext)
        .map_err(|_| anyhow!("decrypt failed"))
}

/// PKCE S256: base64url(sha256(verifier)).
pub fn pkce_challenge(verifier: &str) -> String {
    sha256_b64(verifier.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn passwords_from_elsewhere() {
        for hash in [
            "4ce905a9c650a1921cfc1ba340ecc14b:c0ca58c1fdddd0df78f0b827891f5c70ac37ed2148c730174131c906dd752e1969ecb3f55a265deae79aa21d21dbd223344035171ec8cf1eae8c472aa3e4c25f",
            "$2b$05$BPdQ3aBsJC0PnnauPS6CwOq0.p0DKIcm50YWxQ5RSNJPyZC0tIuMi",
            "$argon2id$v=19$m=4096,t=2,p=1$yFJUAs6FeU+/UZxOnfUUrgPNcHYvvKhO7n7pjW9xjcw$0W1qL57BFqlpkQbB8nlziGRUfCa64CFp7MBnixf/tNI",
        ] {
            assert_eq!(importable(hash), Ok(()), "{hash}");
            assert!(!is_ours(hash));
            let check = |typed: &str| verify_password(typed.into(), Some(hash.into()));
            assert!(check("tangerine-orbit-42").await.unwrap(), "{hash}");
            assert!(!check("tangerine-orbit-43").await.unwrap(), "{hash}");
        }
        assert!(is_ours(&hash_password("x".into()).await.unwrap()));
        for hash in [
            "plain",
            "",
            "5f4dcc3b5aa765d61d8327deb882cf99",
            "$2b$20$BPdQ3aBsJC0PnnauPS6CwOq0.p0DKIcm50YWxQ5RSNJPyZC0tIuMi",
            "$argon2id$v=19$m=4194304,t=2,p=1$yFJUAs6FeU+/UZxOnfUUrgPNcHYvvKhO7n7pjW9xjcw$0W1qL57BFqlpkQbB8nlziGRUfCa64CFp7MBnixf/tNI",
        ] {
            assert!(importable(hash).is_err(), "{hash}");
        }
    }

    #[test]
    fn encrypt_round_trip() {
        let key = [7u8; 32];
        let sealed = encrypt(&key, b"secret").unwrap();
        assert_eq!(decrypt(&key, &sealed).unwrap(), b"secret");
        assert!(decrypt(&[8u8; 32], &sealed).is_err());
    }

    #[tokio::test]
    async fn passwords_verify_and_dummy_never_matches() {
        let hash = hash_password("correct horse".into()).await.unwrap();
        assert!(
            verify_password("correct horse".into(), Some(hash.clone()))
                .await
                .unwrap()
        );
        assert!(!verify_password("wrong".into(), Some(hash)).await.unwrap());
        assert!(!verify_password("anything".into(), None).await.unwrap());
    }

    #[test]
    fn pkce_matches_rfc_7636_example() {
        assert_eq!(
            pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }
}
