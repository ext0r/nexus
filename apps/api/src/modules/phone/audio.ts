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
  return pcmWav(pcm, 8000);
}

/** 16-bit little-endian mono PCM as a WAV file. */
export function pcmWav(pcm: Buffer, sampleRate: number): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * 2, 28); // byte rate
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

/**
 * Jarvis's synthetic "AI assistant" colour: a short comb filter (metallic resonance) and a light ring modulation,
 * blended under the dry voice so every word stays clear. Generic processing, not any person's voice.
 * The Windows app applies the same numbers (RoboticVoice.cs); change both together.
 */
export const ROBOTIC = { combMs: 7, combMix: 0.32, ringHz: 55, ringMix: 0.18, gain: 0.86 } as const;

export function robotic(samples: Float32Array, sampleRate: number): Float32Array {
  const d = Math.max(1, Math.round((sampleRate * ROBOTIC.combMs) / 1000));
  const out = new Float32Array(samples.length);
  const w = (2 * Math.PI * ROBOTIC.ringHz) / sampleRate;
  for (let n = 0; n < samples.length; n++) {
    const comb = samples[n]! + ROBOTIC.combMix * (n >= d ? samples[n - d]! : 0);
    const ring = comb * Math.sin(w * n);
    const y = ROBOTIC.gain * ((1 - ROBOTIC.ringMix) * comb + ROBOTIC.ringMix * ring);
    out[n] = Math.max(-1, Math.min(1, y));
  }
  return out;
}

/** The effect on 16-bit little-endian PCM (as ElevenLabs' pcm_* formats send it), returned as a WAV file. */
export function roboticWav(pcm: Buffer, sampleRate: number): Buffer {
  const n = Math.floor(pcm.length / 2);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = pcm.readInt16LE(i * 2) / 32768;
  const y = robotic(x, sampleRate);
  const out = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) out.writeInt16LE(Math.round(y[i]! * 32767), i * 2);
  return pcmWav(out, sampleRate);
}

/** The effect on μ-law 8 kHz audio, as Dial plays it. */
export function roboticMulaw(audio: Buffer): Buffer {
  const x = new Float32Array(audio.length);
  for (let i = 0; i < audio.length; i++) x[i] = mulawToLinear(audio[i]!) / 32768;
  const y = robotic(x, 8000);
  const out = Buffer.alloc(audio.length);
  for (let i = 0; i < y.length; i++) out[i] = linearToMulaw(Math.round(y[i]! * 32767));
  return out;
}
