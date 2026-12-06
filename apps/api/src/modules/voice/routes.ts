import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import type { AppConfig } from "../../config/env.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";

/** ElevenLabs bills per character: one spoken answer is capped, and clients trim long text before sending. */
// 30 s of 16 kHz mono 16-bit WAV is ~960 KB; anything longer is not a spoken question
export const MAX_QUESTION_AUDIO_BYTES = 1_100_000;
export const MAX_SPOKEN_CHARS = 700;

const SpeakBodySchema = Type.Object({
  text: Type.String({ minLength: 1, maxLength: MAX_SPOKEN_CHARS })
});

export async function synthesizeJarvis(
  config: AppConfig,
  text: string,
  fetchImpl: typeof fetch = fetch
): Promise<Buffer> {
  const res = await fetchImpl(
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(config.ELEVENLABS_VOICE_ID)}?output_format=mp3_44100_128`,
    {
      method: "POST",
      headers: { "xi-api-key": config.ELEVENLABS_API_KEY, "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify({ text, model_id: config.ELEVENLABS_MODEL }),
      signal: AbortSignal.timeout(30_000)
    }
  );
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`ElevenLabs answered ${res.status}${detail.includes("quota") ? " (monthly character quota used up)" : ""}.`);
  }
  return Buffer.from(await res.arrayBuffer());
}

/** Turns a recorded question into text (ElevenLabs Scribe). No language is forced, so it detects it. */
export async function transcribeQuestion(
  config: AppConfig,
  audio: Buffer,
  contentType: string,
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  const form = new FormData();
  form.append("model_id", config.ELEVENLABS_STT_MODEL);
  form.append("tag_audio_events", "false"); // no "(laughs)" / "[background noise]" in the text
  form.append("file", new Blob([new Uint8Array(audio)], { type: contentType }), contentType.includes("wav") ? "question.wav" : "question.mp3");
  const res = await fetchImpl("https://api.elevenlabs.io/v1/speech-to-text", {
    method: "POST",
    headers: { "xi-api-key": config.ELEVENLABS_API_KEY },
    body: form,
    signal: AbortSignal.timeout(45_000)
  });
  const body = (await res.json().catch(() => ({}))) as { text?: string };
  if (!res.ok) throw new Error(`ElevenLabs speech-to-text answered ${res.status}.`);
  return questionText(body.text ?? "");
}

/** What was actually said: sound tags removed; empty when only noise or filler ("uh", "hmm") was heard. */
export function questionText(raw: string): string {
  const text = raw.replace(/[([][^)\]]*[)\]]/g, " ").replace(/\s+/g, " ").trim();
  const words = text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
  const filler = new Set(["uh", "um", "uhm", "hmm", "mm", "mhm", "ah", "oh", "eh", "huh", "you", "okay", "ok", "so", "the"]);
  return words.some((w) => !filler.has(w)) ? text : "";
}

/**
 * Jarvis' voice for the desktop and iOS apps. The API key stays on the server; only the answer
 * text goes to ElevenLabs. Microphone audio never reaches the server.
 */
export function registerVoiceRoutes(
  app: FastifyInstance,
  deps: { config: AppConfig; authRepo: AuthRepository; fetchImpl?: typeof fetch }
): void {
  const requireClient = requireScopes(deps.config, deps.authRepo, ["client:full"]);

  // the recorded question arrives as raw audio, not JSON
  app.addContentTypeParser(["audio/wav", "audio/mpeg"], { parseAs: "buffer", bodyLimit: MAX_QUESTION_AUDIO_BYTES }, (_req, body, done) =>
    done(null, body)
  );

  // Only called after the owner woke Jarvis or pressed the mic: the question audio goes to ElevenLabs, nothing else does.
  app.post(
    "/api/v1/voice/transcribe",
    { preHandler: requireClient, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (request): Promise<{ text: string }> => {
      if (!deps.config.ELEVENLABS_API_KEY) {
        throw new AppHttpError(503, "VOICE_NOT_CONFIGURED", "Speech-to-text needs ELEVENLABS_API_KEY in the server .env.");
      }
      const type = String(request.headers["content-type"] ?? "").split(";")[0]!.trim();
      if (!Buffer.isBuffer(request.body) || !["audio/wav", "audio/mpeg"].includes(type)) {
        throw new AppHttpError(415, "AUDIO_EXPECTED", "Send the question as audio/wav or audio/mpeg.");
      }
      try {
        return { text: await transcribeQuestion(deps.config, request.body, type, deps.fetchImpl) };
      } catch (err) {
        request.log.warn({ err }, "transcription failed");
        throw new AppHttpError(502, "VOICE_UPSTREAM", err instanceof Error ? err.message : "Speech-to-text did not answer.");
      }
    }
  );

  app.post(
    "/api/v1/voice/speak",
    {
      preHandler: requireClient,
      schema: { body: SpeakBodySchema },
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } }
    },
    async (request, reply) => {
      if (!deps.config.ELEVENLABS_API_KEY || !deps.config.ELEVENLABS_VOICE_ID) {
        throw new AppHttpError(503, "VOICE_NOT_CONFIGURED", "The Jarvis voice needs ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID in the server .env.");
      }
      const { text } = request.body as { text: string };
      try {
        const audio = await synthesizeJarvis(deps.config, text, deps.fetchImpl);
        return reply.header("Cache-Control", "no-store").type("audio/mpeg").send(audio);
      } catch (err) {
        request.log.warn({ err }, "voice synthesis failed");
        throw new AppHttpError(502, "VOICE_UPSTREAM", err instanceof Error ? err.message : "The voice service did not answer.");
      }
    }
  );
}
