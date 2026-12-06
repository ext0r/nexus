import type { FastifyInstance } from "fastify";
import { CALL_AUDIO_PREFIX, type CallStore } from "./urgent-calls.js";

/**
 * The audio Infobip plays during Jarvis' call. No login (Infobip fetches it), so each clip sits behind a
 * random 48-hex-character token and expires an hour after the call is placed.
 */
export function registerCallRoutes(app: FastifyInstance, deps: { store: Pick<CallStore, "get"> }): void {
  app.get<{ Params: { token: string } }>(
    "/api/v1/calls/audio/:token",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const { token } = request.params;
      if (!/^[0-9a-f]{48}$/.test(token)) return reply.code(404).send({ error: "Not found" });
      const audio = await deps.store.get(CALL_AUDIO_PREFIX + token);
      if (!audio) return reply.code(404).send({ error: "Not found" });
      return reply.header("Cache-Control", "no-store").type("audio/mpeg").send(Buffer.from(audio, "base64"));
    }
  );
}
