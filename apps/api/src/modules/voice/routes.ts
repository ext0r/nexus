import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import type { AppConfig } from "../../config/env.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";

/** ElevenLabs bills per character: one spoken answer is capped, and clients trim long text before sending. */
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

/**
 * Jarvis' voice for the desktop and iOS apps. The API key stays on the server; only the answer
 * text goes to ElevenLabs. Microphone audio never reaches the server.
 */
export function registerVoiceRoutes(
  app: FastifyInstance,
  deps: { config: AppConfig; authRepo: AuthRepository; fetchImpl?: typeof fetch }
): void {
  const requireClient = requireScopes(deps.config, deps.authRepo, ["client:full"]);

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
