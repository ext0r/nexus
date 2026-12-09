import { createHmac, timingSafeEqual } from "node:crypto";

/** G.711 μ-law byte to 16-bit linear PCM. */
export function mulawToLinear(u: number): number {
  const x = ~u & 0xff;
  const t = (((x & 0x0f) << 3) + 0x84) << ((x & 0x70) >> 4);
  return x & 0x80 ? 0x84 - t : t - 0x84;
}

/** 16-bit linear PCM to a G.711 μ-law byte. */
export function linearToMulaw(sample: number): number {
  const sign = sample < 0 ? 0x80 : 0;
  let s = Math.min(Math.abs(sample), 32635) + 0x84;
  let exponent = 7;
  for (let mask = 0x4000; (s & mask) === 0 && exponent > 0; mask >>= 1) exponent--;
  const mantissa = (s >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

/** Loudness of one μ-law frame (root mean square of the decoded samples). */
export function frameLevel(frame: Buffer): number {
  if (frame.length === 0) return 0;
  let sum = 0;
  for (const b of frame) {
    const v = mulawToLinear(b);
    sum += v * v;
  }
  return Math.sqrt(sum / frame.length);
}

/** μ-law 8 kHz mono as a 16-bit PCM WAV file, which speech-to-text takes as it is. */
export function mulawToWav(audio: Buffer): Buffer {
  const pcm = Buffer.alloc(audio.length * 2);
  for (let i = 0; i < audio.length; i++) pcm.writeInt16LE(mulawToLinear(audio[i]!), i * 2);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(8000, 24);
  h.writeUInt32LE(16000, 28); // byte rate
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

export const SIGNATURE_TOLERANCE_S = 300;

/**
 * Dial signs each audio-pipe connection: X-Dial-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<call_id>")>.
 * No secret means nothing is accepted.
 */
export function verifyDialSignature(secret: string, header: string | undefined, callId: string, nowSeconds: number): boolean {
  if (!secret || !header || !callId) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=", 2) as [string, string]));
  const t = Number(parts.t);
  const given = (parts.v1 ?? "").toLowerCase();
  if (!Number.isInteger(t) || Math.abs(nowSeconds - t) > SIGNATURE_TOLERANCE_S || !/^[0-9a-f]{64}$/.test(given)) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${callId}`).digest();
  return timingSafeEqual(expected, Buffer.from(given, "hex"));
}

/** What a model wrote, as something to say: no markdown, links read as their text, one line. */
export function speakable(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "a link")
    .replace(/^\s*(?:[-*+•]|\d+[.)])\s+/gm, "")
    .replace(/[*_`#>|~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
