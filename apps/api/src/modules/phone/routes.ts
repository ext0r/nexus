import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "@sinclair/typebox";
import type { AppConfig } from "../../config/env.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import type { JarvisChat } from "../jarvis/conversations.js";
import { synthesizeJarvis, transcribeQuestion } from "../voice/routes.js";
import { roboticMulaw, verifyDialSignature } from "./audio.js";
import { type CallDeps, type Outbound, PhoneLine } from "./call.js";
import { PhoneCallError, phoneCallsConfigured, placeOwnerCall, ownerPhones } from "./dialer.js";

const MAX_FRAME_BYTES = 64 * 1024;
const RELINK_MS = 20_000; // Dial re-dials a dropped link for about 15 s

interface Socket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: "message", cb: (data: Buffer, isBinary: boolean) => void): void;
  on(event: "close", cb: () => void): void;
}

/** Jarvis's voice for the phone: ElevenLabs straight to μ-law 8 kHz, the format Dial plays. */
export async function synthesizePhone(config: AppConfig, text: string, fetchImpl: typeof fetch = fetch): Promise<Buffer> {
  return roboticMulaw(await synthesizeJarvis(config, text, fetchImpl, "ulaw_8000"));
}

export function phoneDepsFromConfig(config: AppConfig, authRepo: AuthRepository, chat: JarvisChat, log: CallDeps["log"], fetchImpl: typeof fetch = fetch): CallDeps {
  return {
    ownerNumbers: ownerPhones(config),
    pin: config.PHONE_PIN,
    // a single-owner server, as texting Jarvis assumes too
    ownerUserId: async () => (await authRepo.listUserIds())[0] ?? null,
    chat: async (userId, conversationId, message) => {
      const r = await chat.send(userId, { ...(conversationId ? { conversationId } : {}), message, channel: "phone" });
      return r ? { conversationId: r.conversation.id, reply: r.message.content } : null;
    },
    stt: (wav) => transcribeQuestion(config, wav, "audio/wav", fetchImpl),
    tts: (text) => synthesizePhone(config, text, fetchImpl),
    log
  };
}

/**
 * Phoning Jarvis through Dial (getdial.ai) in self-hosted audio mode. Dial opens wss://<host>/api/v1/phone/dial/<call_id>
 * signed with DIAL_AUDIO_SECRET; anything unsigned is refused before the upgrade. Jarvis calls the owner only through
 * POST /api/v1/phone/call, which always dials OWNER_PHONE_NUMBER.
 */
export function registerPhoneRoutes(app: FastifyInstance, deps: { config: AppConfig; authRepo: AuthRepository; line: PhoneLine; fetchImpl?: typeof fetch; now?: () => number }): void {
  const { config, line } = deps;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? Date.now;
  const relink = new Map<string, NodeJS.Timeout>();

  const signed = async (request: FastifyRequest<{ Params: { callId: string } }>, reply: FastifyReply) => {
    const header = request.headers["x-dial-signature"];
    if (!verifyDialSignature(config.DIAL_AUDIO_SECRET, typeof header === "string" ? header : undefined, request.params.callId, Math.floor(now() / 1000))) {
      return reply.code(401).send({ error: { code: "UNAUTHORIZED", message: "Unsigned or stale." } });
    }
  };

  app.get<{ Params: { callId: string } }>(
    "/api/v1/phone/dial/:callId",
    { websocket: true, preValidation: signed, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    (socket: Socket, request: FastifyRequest<{ Params: { callId: string } }>) => {
      const callId = request.params.callId;
      clearTimeout(relink.get(callId));
      relink.delete(callId);
      let open = true;
      const send = (m: Outbound) => open && socket.send(JSON.stringify(m));
      const handle = line.attach(callId, send);
      socket.on("message", (data, isBinary) => {
        if (isBinary || data.length > MAX_FRAME_BYTES) return;
        let frame: unknown;
        try {
          frame = JSON.parse(data.toString("utf8"));
        } catch {
          return;
        }
        handle(frame);
      });
      socket.on("close", () => {
        open = false;
        // the call lives on for Dial's reconnect; if none comes, it is over
        relink.set(callId, setTimeout(() => {
          relink.delete(callId);
          line.calls.get(callId)?.close("link_lost");
        }, RELINK_MS));
      });
    }
  );

  const requireClient = requireScopes(config, deps.authRepo, ["client:full"]);
  app.post(
    "/api/v1/phone/call",
    {
      preHandler: requireClient,
      config: { rateLimit: { max: 3, timeWindow: "1 hour" } },
      schema: { body: Type.Object({ message: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })) }, { additionalProperties: false }) }
    },
    async (request) => {
      if (!phoneCallsConfigured(config)) throw new AppHttpError(503, "PHONE_NOT_SET_UP", "Phone calls are not set up on this server.");
      const body = (request.body ?? {}) as { message?: string };
      // the destination is never taken from the request: Nexus can phone the owner and no one else
      const greeting = body.message ? `Hello, it's Jarvis. ${body.message}` : "Hello, it's Jarvis. You asked me to call.";
      try {
        return { callId: await placeOwnerCall(config, line.placed, greeting, fetchImpl) };
      } catch (err) {
        if (err instanceof PhoneCallError) throw new AppHttpError(502, "PHONE_CALL_FAILED", err.message);
        throw err;
      }
    }
  );
}
