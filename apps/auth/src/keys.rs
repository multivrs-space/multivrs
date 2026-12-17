//! ES256 signing keys and JWTs. Each app has its own keys: "current" signs,
//! "next" is already published so rotation never signs anyone out, and
//! "retiring" stays published until the tokens it signed have expired.

use anyhow::{Context, anyhow};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use p256::ecdsa::signature::{Signer, Verifier};
use p256::ecdsa::{Signature, SigningKey, VerifyingKey};
use p256::elliptic_curve::rand_core::OsRng;
use serde_json::{Value, json};
use sqlx::{PgPool, Postgres, Transaction};

use crate::crypto;

/// How long a retired key stays in the JWKS. Far longer than any token.
const RETIRING_GRACE_HOURS: i64 = 24;

pub struct NewKey {
    pub kid: String,
    pub public_jwk: Value,
    pub private_key_enc: Vec<u8>,
}

pub fn generate(encryption_key: &[u8; 32]) -> anyhow::Result<NewKey> {
    let signing = SigningKey::random(&mut OsRng);
    let point = signing.verifying_key().to_encoded_point(false);
    let x = URL_SAFE_NO_PAD.encode(point.x().context("public key x")?);
    let y = URL_SAFE_NO_PAD.encode(point.y().context("public key y")?);
    let kid = format!("key_{}", crypto::random_token(12));
    Ok(NewKey {
        public_jwk: json!({ "kty": "EC", "crv": "P-256", "x": x, "y": y, "kid": kid, "alg": "ES256", "use": "sig" }),
        private_key_enc: crypto::encrypt(encryption_key, &signing.to_bytes())?,
        kid,
    })
}

async fn insert(
    tx: &mut Transaction<'_, Postgres>,
    app_id: &str,
    state: &str,
    key: &NewKey,
) -> anyhow::Result<()> {
    sqlx::query("INSERT INTO signing_keys (kid, app_id, state, public_jwk, private_key_enc) VALUES ($1, $2, $3, $4, $5)")
        .bind(&key.kid)
        .bind(app_id)
        .bind(state)
        .bind(&key.public_jwk)
        .bind(&key.private_key_enc)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// A new app starts with a current key and a published next key.
pub async fn create_initial(
    tx: &mut Transaction<'_, Postgres>,
    app_id: &str,
    encryption_key: &[u8; 32],
) -> anyhow::Result<()> {
    insert(tx, app_id, "current", &generate(encryption_key)?).await?;
    insert(tx, app_id, "next", &generate(encryption_key)?).await?;
    Ok(())
}

/// Promote next to current, retire current, and publish a fresh next key.
pub async fn rotate(
    db: &PgPool,
    app_id: &str,
    encryption_key: &[u8; 32],
) -> anyhow::Result<String> {
    let mut tx = db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(app_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE signing_keys SET state = 'retiring', retired_at = now() WHERE app_id = $1 AND state = 'current'")
        .bind(app_id)
        .execute(&mut *tx)
        .await?;
    let promoted: Option<(String,)> = sqlx::query_as(
        "UPDATE signing_keys SET state = 'current' WHERE app_id = $1 AND state = 'next' RETURNING kid",
    )
    .bind(app_id)
    .fetch_optional(&mut *tx)
    .await?;
    let current = match promoted {
        Some((kid,)) => kid,
        None => {
            let key = generate(encryption_key)?;
            insert(&mut tx, app_id, "current", &key).await?;
            key.kid
        }
    };
    insert(&mut tx, app_id, "next", &generate(encryption_key)?).await?;
    sqlx::query(&format!(
        "DELETE FROM signing_keys WHERE app_id = $1 AND state = 'retiring' AND retired_at < now() - interval '{} hours'",
        RETIRING_GRACE_HOURS * 2
    ))
    .bind(app_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(current)
}

/// The public keys an app's tokens can be checked against.
pub async fn jwks(db: &PgPool, app_id: &str) -> anyhow::Result<Value> {
    let rows: Vec<(Value,)> = sqlx::query_as(&format!(
        "SELECT public_jwk FROM signing_keys WHERE app_id = $1 AND (state IN ('current', 'next') \
         OR (state = 'retiring' AND retired_at > now() - interval '{RETIRING_GRACE_HOURS} hours')) ORDER BY created_at"
    ))
    .bind(app_id)
    .fetch_all(db)
    .await?;
    Ok(json!({ "keys": rows.into_iter().map(|(jwk,)| jwk).collect::<Vec<_>>() }))
}

/// Sign claims with the app's current key.
pub async fn sign(
    db: &PgPool,
    app_id: &str,
    encryption_key: &[u8; 32],
    claims: &Value,
) -> anyhow::Result<String> {
    let (kid, sealed): (String, Vec<u8>) = sqlx::query_as(
        "SELECT kid, private_key_enc FROM signing_keys WHERE app_id = $1 AND state = 'current'",
    )
    .bind(app_id)
    .fetch_one(db)
    .await
    .context("app has no current signing key")?;
    let secret = crypto::decrypt(encryption_key, &sealed)?;
    let signing =
        SigningKey::from_slice(&secret).map_err(|_| anyhow!("stored signing key is invalid"))?;
    Ok(sign_with(&signing, &kid, claims))
}

pub fn sign_with(signing: &SigningKey, kid: &str, claims: &Value) -> String {
    let header = json!({ "alg": "ES256", "typ": "JWT", "kid": kid });
    let signing_input = format!(
        "{}.{}",
        URL_SAFE_NO_PAD.encode(header.to_string()),
        URL_SAFE_NO_PAD.encode(claims.to_string())
    );
    let signature: Signature = signing.sign(signing_input.as_bytes());
    format!(
        "{signing_input}.{}",
        URL_SAFE_NO_PAD.encode(signature.to_bytes())
    )
}

/// Check a JWT's signature against a JWKS and return its claims. Expiry,
/// issuer and audience are the caller's to check.
pub fn verify(token: &str, jwks: &Value) -> anyhow::Result<Value> {
    let mut parts = token.split('.');
    let (Some(header_b64), Some(claims_b64), Some(signature_b64), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(anyhow!("malformed token"));
    };
    let header: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(header_b64)?)?;
    if header["alg"] != "ES256" {
        return Err(anyhow!("unexpected alg"));
    }
    let kid = header["kid"].as_str().context("token has no kid")?;
    let jwk = jwks["keys"]
        .as_array()
        .and_then(|keys| keys.iter().find(|key| key["kid"] == kid))
        .context("unknown kid")?;
    let mut sec1 = vec![0x04];
    sec1.extend(URL_SAFE_NO_PAD.decode(jwk["x"].as_str().context("jwk x")?)?);
    sec1.extend(URL_SAFE_NO_PAD.decode(jwk["y"].as_str().context("jwk y")?)?);
    let verifying = VerifyingKey::from_sec1_bytes(&sec1).map_err(|_| anyhow!("bad jwk"))?;
    let signature = Signature::from_slice(&URL_SAFE_NO_PAD.decode(signature_b64)?)
        .map_err(|_| anyhow!("bad signature"))?;
    verifying
        .verify(format!("{header_b64}.{claims_b64}").as_bytes(), &signature)
        .map_err(|_| anyhow!("signature does not match"))?;
    Ok(serde_json::from_slice(
        &URL_SAFE_NO_PAD.decode(claims_b64)?,
    )?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signs_and_verifies_and_rejects_tampering() {
        let key = generate(&[1u8; 32]).unwrap();
        let secret = crypto::decrypt(&[1u8; 32], &key.private_key_enc).unwrap();
        let signing = SigningKey::from_slice(&secret).unwrap();
        let jwks = json!({ "keys": [key.public_jwk] });
        let token = sign_with(&signing, &key.kid, &json!({ "sub": "user_1" }));
        assert_eq!(verify(&token, &jwks).unwrap()["sub"], "user_1");

        let mut parts: Vec<&str> = token.split('.').collect();
        let forged = URL_SAFE_NO_PAD.encode(json!({ "sub": "user_2" }).to_string());
        parts[1] = &forged;
        assert!(verify(&parts.join("."), &jwks).is_err());
    }
}
