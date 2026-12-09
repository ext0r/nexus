import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "@sinclair/typebox";
import type { AppConfig } from "../../config/env.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import type { JarvisChat } from "../jarvis/conversations.js";
import { transcribeQuestion } from "../voice/routes.js";
import { verifyDialSignature } from "./audio.js";
import { type CallDeps, type Outbound, PhoneLine } from "./call.js";

const MAX_FRAME_BYTES = 64 * 1024;
const RELINK_MS = 20_000; // Dial re-dials a dropped link for about 15 s
const PLACED_TTL_MS = 10 * 60_000;

interface Socket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: "message", cb: (data: Buffer, isBinary: boolean) => void): void;
  on(event: "close", cb: () => void): void;
}

/** Jarvis's voice for the phone: ElevenLabs straight to μ-law 8 kHz, the format Dial plays. */
export async function synthesizePhone(config: AppConfig, text: string, fetchImpl: typeof fetch = fetch): Promise<Buffer> {
  const res = await fetchImpl(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(config.ELEVENLABS_VOICE_ID)}?output_format=ulaw_8000`, {
    method: "POST",
    headers: { "xi-api-key": config.ELEVENLABS_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ text, model_id: config.ELEVENLABS_MODEL }),
    signal: AbortSignal.timeout(20_000)
  });
  if (!res.ok) throw new Error(`ElevenLabs answered ${res.status}.`);
  return Buffer.from(await res.arrayBuffer());
}

export function phoneDepsFromConfig(config: AppConfig, authRepo: AuthRepository, chat: JarvisChat, log: CallDeps["log"], fetchImpl: typeof fetch = fetch): CallDeps {
  return {
    ownerNumber: config.OWNER_PHONE_NUMBER,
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
      if (!config.DIAL_API_KEY || !config.DIAL_FROM_NUMBER || !config.DIAL_AUDIO_SECRET || !config.OWNER_PHONE_NUMBER) {
        throw new AppHttpError(503, "PHONE_NOT_SET_UP", "Phone calls are not set up on this server.");
      }
      const body = (request.body ?? {}) as { message?: string };
      const res = await fetchImpl("https://api.getdial.ai/api/v1/calls", {
        method: "POST",
        headers: { Authorization: `Bearer ${config.DIAL_API_KEY}`, "Content-Type": "application/json" },
        // the destination is never taken from the request: Nexus can phone the owner and no one else
        body: JSON.stringify({ to: config.OWNER_PHONE_NUMBER, fromNumber: config.DIAL_FROM_NUMBER, outboundInstruction: "Jarvis calling its owner.", maxCallDurationSeconds: 900 }),
        signal: AbortSignal.timeout(15_000)
      });
      const answer = (await res.json().catch(() => ({}))) as { call?: { id?: string }; error?: { code?: string } };
      if (!res.ok || !answer.call?.id) throw new AppHttpError(502, "PHONE_CALL_FAILED", `Dial refused the call (${res.status}${answer.error?.code ? `, ${answer.error.code}` : ""}).`);
      for (const [id, p] of line.placed) if (now() - p.at > PLACED_TTL_MS) line.placed.delete(id);
      line.placed.set(answer.call.id, { greeting: body.message ? `Hello, it's Jarvis. ${body.message}` : "Hello, it's Jarvis. You asked me to call.", at: now() });
      return { callId: answer.call.id };
    }
  );
}
