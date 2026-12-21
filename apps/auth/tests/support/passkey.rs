//! A software authenticator: makes passkeys and signs with them, as a phone
//! or laptop would, with real ES256 signatures.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use multivrs_auth::crypto;
use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey};
use serde_json::{Value, json};

pub struct Authenticator {
    origin: String,
    rp_id: String,
    key: SigningKey,
    pub credential_id: Vec<u8>,
    user_handle: Vec<u8>,
    /// Off: touched, but no fingerprint, face or PIN.
    pub verifies_user: bool,
}

fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

fn unb64(value: &Value) -> Vec<u8> {
    URL_SAFE_NO_PAD.decode(value.as_str().unwrap()).unwrap()
}

/// A CBOR head: a major type with a length or value.
fn head(major: u8, value: usize) -> Vec<u8> {
    let major = major << 5;
    match value {
        0..=23 => vec![major | value as u8],
        24..=255 => vec![major | 24, value as u8],
        _ => vec![major | 25, (value >> 8) as u8, value as u8],
    }
}

fn cbor_bytes(bytes: &[u8]) -> Vec<u8> {
    [head(2, bytes.len()), bytes.to_vec()].concat()
}

fn cbor_text(text: &str) -> Vec<u8> {
    [head(3, text.len()), text.as_bytes().to_vec()].concat()
}

impl Authenticator {
    /// Answer a request to make a passkey; returns it with its credential.
    pub fn create(origin: &str, options: &Value) -> (Self, Value) {
        let options = &options["publicKey"];
        let this = Self {
            origin: origin.into(),
            rp_id: options["rp"]["id"].as_str().unwrap().into(),
            key: SigningKey::random(&mut rand::rngs::OsRng),
            credential_id: uuid::Uuid::new_v4().as_bytes().to_vec(),
            user_handle: unb64(&options["user"]["id"]),
            verifies_user: true,
        };
        let point = this.key.verifying_key().to_encoded_point(false);
        // COSE: kty EC2, alg ES256, crv P-256, x, y.
        let cose = [
            vec![0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21],
            cbor_bytes(point.x().unwrap()),
            vec![0x22],
            cbor_bytes(point.y().unwrap()),
        ]
        .concat();
        let data = [
            this.data(0x40),
            vec![0; 16],
            (this.credential_id.len() as u16).to_be_bytes().to_vec(),
            this.credential_id.clone(),
            cose,
        ]
        .concat();
        let attestation = [
            vec![0xa3],
            cbor_text("fmt"),
            cbor_text("none"),
            cbor_text("attStmt"),
            vec![0xa0],
            cbor_text("authData"),
            cbor_bytes(&data),
        ]
        .concat();
        let client = this.client_data("webauthn.create", &options["challenge"]);
        let credential = json!({
            "id": b64(&this.credential_id),
            "rawId": b64(&this.credential_id),
            "type": "public-key",
            "response": { "attestationObject": b64(&attestation), "clientDataJSON": b64(&client) },
        });
        (this, credential)
    }

    /// Answer a request to sign in.
    pub fn sign_in(&self, options: &Value) -> Value {
        let data = self.data(0);
        let client = self.client_data("webauthn.get", &options["publicKey"]["challenge"]);
        let signed = [data.clone(), crypto::sha256(&client)].concat();
        let signature: Signature = self.key.sign(&signed);
        json!({
            "id": b64(&self.credential_id),
            "rawId": b64(&self.credential_id),
            "type": "public-key",
            "response": {
                "authenticatorData": b64(&data),
                "clientDataJSON": b64(&client),
                "signature": b64(signature.to_der().as_bytes()),
                "userHandle": b64(&self.user_handle),
            },
        })
    }

    fn data(&self, extra_flags: u8) -> Vec<u8> {
        let flags = 0x01 | extra_flags | if self.verifies_user { 0x04 } else { 0 };
        [
            crypto::sha256(self.rp_id.as_bytes()),
            vec![flags],
            vec![0; 4],
        ]
        .concat()
    }

    fn client_data(&self, kind: &str, challenge: &Value) -> Vec<u8> {
        json!({ "type": kind, "challenge": challenge, "origin": self.origin, "crossOrigin": false })
            .to_string()
            .into_bytes()
    }
}
