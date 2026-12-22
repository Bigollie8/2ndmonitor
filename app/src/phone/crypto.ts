// NaCl secretbox framing, byte-compatible with src-tauri/src/phone/crypto.rs:
// frame = base64(nonce[24] || secretbox(plain, nonce, key)).
// tweetnacl, not WebCrypto: a page on plain http://<lan-ip> is not a secure
// context, so `crypto.subtle` does not exist there.
import nacl from 'tweetnacl';

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64encode(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

export function b64decode(s: string): Uint8Array {
  const bin = atob(s.trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function keyFromB64(s: string): Uint8Array {
  const k = b64decode(s);
  if (k.length !== nacl.secretbox.keyLength) throw new Error('bad key length');
  return k;
}

export function seal(key: Uint8Array, plain: string): string {
  const nonce = nacl.randomBytes(nacl.secretbox.nonceLength);
  const box = nacl.secretbox(enc.encode(plain), nonce, key);
  const out = new Uint8Array(nonce.length + box.length);
  out.set(nonce, 0);
  out.set(box, nonce.length);
  return b64encode(out);
}

export function open(key: Uint8Array, frame: string): string | null {
  let raw: Uint8Array;
  try { raw = b64decode(frame); } catch { return null; }
  const plain = openBytes(key, raw);
  return plain ? dec.decode(plain) : null;
}

/** `open` for a binary WebSocket message, which skips the base64. */
export function openBytes(key: Uint8Array, raw: Uint8Array): Uint8Array | null {
  if (raw.length < nacl.secretbox.nonceLength + nacl.secretbox.overheadLength) return null;
  const nonce = raw.subarray(0, nacl.secretbox.nonceLength);
  return nacl.secretbox.open(raw.subarray(nacl.secretbox.nonceLength), nonce, key);
}
