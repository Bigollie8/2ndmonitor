//! ed25519 index signing. The seed lives at SERVER_DATA_DIR/signing.key
//! (hex, 32 bytes). BACK IT UP: the app pins the public key, so a lost seed
//! means a new key and an app update before anybody can use the store again.
//!
//! It is only ever created by `hub-marketplace init`. Creating one whenever
//! the file was missing meant that a mistyped data folder started a server
//! that looked healthy and signed everything with a key no app accepts.

use ed25519_dalek::{Signer, SigningKey, Verifier, VerifyingKey};
use std::io::Write;
use std::path::{Path, PathBuf};

fn path_in(data_dir: &Path) -> PathBuf {
    data_dir.join("signing.key")
}

/// The seed in this folder. `expected` is EXPECTED_PUBKEY: the public key the
/// app ships with, so a readable but wrong key is refused as well.
pub fn load(data_dir: &Path, expected: Option<&str>) -> Result<[u8; 32], String> {
    let path = path_in(data_dir);
    let text = std::fs::read_to_string(&path).map_err(|e| {
        format!(
            "cannot read {} ({e}). Is SERVER_DATA_DIR right? To set up a new server, run \
             `hub-marketplace init` once.",
            path.display()
        )
    })?;
    let seed = hex::decode(text.trim())
        .ok()
        .and_then(|b| <[u8; 32]>::try_from(b.as_slice()).ok())
        .ok_or_else(|| format!("{} is not 32 hex bytes", path.display()))?;
    let actual = pubkey_hex(&seed);
    if let Some(expected) = expected.map(str::trim) {
        if !actual.eq_ignore_ascii_case(expected) {
            return Err(format!(
                "{} belongs to public key {actual}, but EXPECTED_PUBKEY is {expected}",
                path.display()
            ));
        }
    }
    restrict(&path);
    Ok(seed)
}

/// The seed in this folder, made now if there is none. An existing one is
/// never replaced, so running `init` twice is harmless.
pub fn create(data_dir: &Path, expected: Option<&str>) -> Result<[u8; 32], String> {
    let path = path_in(data_dir);
    if !path.exists() {
        use rand::RngCore;
        if let Some(expected) = expected {
            return Err(format!(
                "EXPECTED_PUBKEY is {expected}, and a new key would not match it. Put the original \
                 signing.key in {}, or remove EXPECTED_PUBKEY.",
                data_dir.display()
            ));
        }
        let mut seed = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut seed);
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        options
            .open(&path)
            .and_then(|mut f| f.write_all(hex::encode(seed).as_bytes()).and_then(|()| f.sync_all()))
            .map_err(|e| format!("cannot write {}: {e}", path.display()))?;
    }
    load(data_dir, expected)
}

/// Owner only. For keys written before `create` did this itself.
fn restrict(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Err(e) = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)) {
            eprintln!("[keys] could not make {} private: {e}", path.display());
        }
    }
    #[cfg(not(unix))]
    let _ = path;
}

pub fn pubkey_hex(seed: &[u8; 32]) -> String {
    hex::encode(SigningKey::from_bytes(seed).verifying_key().to_bytes())
}

pub fn sign_hex(seed: &[u8; 32], message: &[u8]) -> String {
    hex::encode(SigningKey::from_bytes(seed).sign(message).to_bytes())
}

/// Mirrored by the app's Rust side before trusting an index.
pub fn verify_index(bundles_json: &str, sig_hex: &str, pubkey_hex: &str) -> bool {
    let Ok(pk_bytes) = hex::decode(pubkey_hex) else { return false };
    let Ok(pk_arr) = <[u8; 32]>::try_from(pk_bytes.as_slice()) else { return false };
    let Ok(pk) = VerifyingKey::from_bytes(&pk_arr) else { return false };
    let Ok(sig_bytes) = hex::decode(sig_hex) else { return false };
    let Ok(sig_arr) = <[u8; 64]>::try_from(sig_bytes.as_slice()) else { return false };
    pk.verify(bundles_json.as_bytes(), &ed25519_dalek::Signature::from_bytes(&sig_arr)).is_ok()
}
