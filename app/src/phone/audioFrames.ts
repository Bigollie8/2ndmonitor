// Audio events that arrive as binary messages instead of JSON. The plain text
// is kind[1] || n[8, big endian] || body; src-tauri/src/phone/outbox.rs
// (`audio_kind`) is the other side. Decoded into what the JSON events carry,
// so listeners cannot tell the difference.

const HEADER = 9;

/** Null for anything that is not a well-formed audio frame. */
export function decodeAudioFrame(plain: Uint8Array): { n: number; event: string; payload: unknown } | null {
  if (plain.length <= HEADER) return null;
  const view = new DataView(plain.buffer, plain.byteOffset, HEADER);
  const n = view.getUint32(1) * 2 ** 32 + view.getUint32(5);
  const body = plain.subarray(HEADER);
  switch (plain[0]) {
    case 1:
      return { n, event: 'audio:spectrum', payload: { level: body[0]! / 255, bands: Float32Array.from(body.subarray(1), (v) => v / 255) } };
    case 2:
      return { n, event: 'audio:waveform', payload: body };
    case 3: {
      const half = body.length >> 1;
      return { n, event: 'audio:waveform_stereo', payload: { left: body.subarray(0, half), right: body.subarray(half, half * 2) } };
    }
    default:
      return null;
  }
}
