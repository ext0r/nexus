import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../../config/env.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import type { Assistant, ChatTurn } from "../assistant/assistant.js";
import { sendInfobipText, textingConfigured } from "../calls/urgent-calls.js";

interface InboundSms {
  messageId?: string;
  from?: string;
  text?: string;
  cleanText?: string;
}

const digits = (n: string) => n.replace(/\D/g, "");

function secretMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Texting Jarvis: Infobip forwards SMS sent to the Nexus number here. Only texts from OWNER_PHONE_NUMBER are
 * answered, and the answer only ever goes to that number. SMS sender IDs can be spoofed, so a text runs the
 * assistant read-only: it can answer questions but never change mail, reminders or the PC.
 */
export function registerSmsRoutes(
  app: FastifyInstance,
  deps: { config: AppConfig; authRepo: AuthRepository; assistant: Assistant; send?: (text: string) => Promise<unknown> }
): void {
  const { config } = deps;
  const send = deps.send ?? ((text: string) => sendInfobipText(config, text));
  // shortcut: the text conversation lives in memory (last 10 turns, 2 h); a restart starts a fresh one
  let history: ChatTurn[] = [];
  let lastAt = 0;
  const seen: string[] = []; // Infobip may deliver a message twice

  app.post<{ Params: { secret: string } }>(
    "/api/v1/sms/inbound/:secret",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } }, bodyLimit: 64_000 },
    async (request, reply) => {
      const secret = config.SMS_INBOUND_SECRET;
      if (secret.length < 16 || !textingConfigured(config) || !secretMatches(request.params.secret, secret)) {
        return reply.code(404).send({ error: "Not found" });
      }
      const results = ((request.body as { results?: InboundSms[] } | null)?.results ?? []).slice(0, 5);
      const owner = digits(config.OWNER_PHONE_NUMBER);
      const texts = results.filter((m) => {
        if (digits(m.from ?? "") !== owner) return false;
        if (m.messageId) {
          if (seen.includes(m.messageId)) return false;
          seen.push(m.messageId);
          if (seen.length > 100) seen.shift();
        }
        return (m.cleanText ?? m.text ?? "").trim().length > 0;
      });
      // answer after replying 200, so Infobip doesn't retry while the model thinks
      void (async () => {
        for (const m of texts) {
          const question = (m.cleanText ?? m.text ?? "").trim().slice(0, 1000);
          try {
            const [userId] = await deps.authRepo.listUserIds();
            if (!userId) return;
            if (Date.now() - lastAt > 2 * 3600_000) history = [];
            history.push({ role: "user", content: question });
            const answer = await deps.assistant.run(userId, history.slice(-10), {
              readOnly: true,
              channel: "voice",
              timeZone: config.CALL_TZ
            });
            history.push({ role: "assistant", content: answer.reply });
            history = history.slice(-10);
            lastAt = Date.now();
            await send(answer.reply);
          } catch (err) {
            request.log.warn({ err }, "texting Jarvis failed");
            await Promise.resolve(send("Sorry sir, I couldn't answer that just now.")).catch(() => undefined);
          }
        }
      })();
      return reply.send({ ok: true });
    }
  );
}
