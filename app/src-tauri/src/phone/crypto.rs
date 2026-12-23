//! NaCl secretbox framing for the phone bridge.
//!
//! A sealed frame is `base64(nonce[24] || tag[16] || ciphertext)`, which is
//! byte-for-byte what tweetnacl's `secretbox(msg, nonce, key)` produces when
//! the nonce is prepended — the phone side (app/src/phone/crypto.ts and the
//! Expo shell) uses tweetnacl because a WebView page served over plain
//! `http://<lan-ip>` is not a secure context, so WebCrypto is unavailable.

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use crypto_secretbox::aead::{Aead, KeyInit};
use crypto_secretbox::{Nonce, XSalsa20Poly1305};
use rand::RngCore;

pub const KEY_LEN: usize = 32;
const NONCE_LEN: usize = 24;

pub type Key = [u8; KEY_LEN];

pub fn random_key() -> Key {
    let mut k = [0u8; KEY_LEN];
    rand::rngs::OsRng.fill_bytes(&mut k);
    k
}

pub fn random_b64(n: usize) -> String {
    let mut b = vec![0u8; n];
    rand::rngs::OsRng.fill_bytes(&mut b);
    B64.encode(b)
}

pub fn key_from_b64(s: &str) -> Option<Key> {
    let v = B64.decode(s.trim()).ok()?;
    v.try_into().ok()
}

pub fn key_to_b64(k: &Key) -> String {
    B64.encode(k)
}

pub fn seal(key: &Key, plain: &[u8]) -> String {
    B64.encode(seal_bytes(key, plain))
}

/// `seal` without the base64, for binary WebSocket messages.
pub fn seal_bytes(key: &Key, plain: &[u8]) -> Vec<u8> {
    let cipher = XSalsa20Poly1305::new(key.into());
    let mut nonce = [0u8; NONCE_LEN];
    rand::rngs::OsRng.fill_bytes(&mut nonce);
    let ct = cipher
        .encrypt(Nonce::from_slice(&nonce), plain)
        .expect("secretbox encryption cannot fail for in-memory buffers");
    let mut out = Vec::with_capacity(NONCE_LEN + ct.len());
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ct);
    out
}

pub fn open(key: &Key, frame: &str) -> Option<Vec<u8>> {
    open_bytes(key, &B64.decode(frame.trim()).ok()?)
}

pub fn open_bytes(key: &Key, raw: &[u8]) -> Option<Vec<u8>> {
    if raw.len() < NONCE_LEN + 16 {
        return None;
    }
    let (nonce, ct) = raw.split_at(NONCE_LEN);
    XSalsa20Poly1305::new(key.into())
        .decrypt(Nonce::from_slice(nonce), ct)
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip() {
        let k = random_key();
        let f = seal(&k, b"hello phone");
        assert_eq!(open(&k, &f).unwrap(), b"hello phone");
    }

    #[test]
    fn wrong_key_or_tamper_fails() {
        let k = random_key();
        let f = seal(&k, b"x");
        assert!(open(&random_key(), &f).is_none());
        let mut raw = B64.decode(&f).unwrap();
        let last = raw.len() - 1;
        raw[last] ^= 1;
        assert!(open(&k, &B64.encode(raw)).is_none());
        assert!(open(&k, "not base64!").is_none());
        assert!(open(&k, "AAAA").is_none());
    }

    /// Vector produced by tweetnacl 1.0.3 in Node:
    /// key = 32×0x01, nonce = 24×0x02, msg = "tweetnacl",
    /// frame = base64(nonce || nacl.secretbox(msg, nonce, key)).
    /// Pins wire compatibility with the phone side.
    #[test]
    fn tweetnacl_vector_opens() {
        let key = [1u8; 32];
        let frame = include_str!("testdata/tweetnacl_vector.txt");
        assert_eq!(open(&key, frame).unwrap(), b"tweetnacl");
    }
}
