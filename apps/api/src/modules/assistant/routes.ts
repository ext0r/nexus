import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import type { AppConfig } from "../../config/env.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import type { Assistant, AssistantReply, ChatTurn } from "./assistant.js";
import { writeBriefing } from "./briefing.js";

const ChatBodySchema = Type.Object({
  messages: Type.Array(
    Type.Object({
      role: Type.Union([Type.Literal("user"), Type.Literal("assistant")]),
      content: Type.String({ minLength: 1, maxLength: 8000 })
    }),
    { minItems: 1, maxItems: 30 }
  ),
  timeZone: Type.Optional(Type.String({ maxLength: 64 })),
  // "voice" = asked by speaking to Jarvis: answered by the Jarvis model (GPT), typed questions stay on Qwen
  channel: Type.Optional(Type.Union([Type.Literal("voice"), Type.Literal("text")]))
});

export function registerAssistantRoutes(
  app: FastifyInstance,
  deps: { config: AppConfig; authRepo: AuthRepository; assistant: Assistant }
): void {
  const requireClient = requireScopes(deps.config, deps.authRepo, ["client:full"]);

  app.post(
    "/api/v1/ai/chat",
    {
      preHandler: requireClient,
      schema: { body: ChatBodySchema },
      // each request can make several model calls; keep a runaway client from burning the quota
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } }
    },
    async (request): Promise<AssistantReply> => {
      if (!deps.assistant.configured) {
        throw new AppHttpError(503, "AI_NOT_CONFIGURED", "The assistant needs OPENROUTER_API_KEY in the server .env.");
      }
      const { messages, timeZone, channel } = request.body as { messages: ChatTurn[]; timeZone?: string; channel?: "voice" | "text" };
      if (messages[messages.length - 1]?.role !== "user") {
        throw new AppHttpError(400, "AI_BAD_TURN", "The last message must be from you.");
      }
      try {
        return await deps.assistant.run(request.auth!.userId, messages, {
          ...(timeZone ? { timeZone } : {}),
          ...(channel ? { channel } : {})
        });
      } catch (err) {
        request.log.warn({ err }, "assistant failed");
        throw new AppHttpError(502, "AI_UPSTREAM", err instanceof Error ? err.message : "The model did not answer.");
      }
    }
  );

  // "Summarize now": the morning briefing on demand, read-only so it can never act on anything
  app.post(
    "/api/v1/ai/briefing",
    { preHandler: requireClient, config: { rateLimit: { max: 6, timeWindow: "1 minute" } } },
    async (request): Promise<{ summary: string; createdAt: string }> => {
      if (!deps.assistant.configured) {
        throw new AppHttpError(503, "AI_NOT_CONFIGURED", "The assistant needs OPENROUTER_API_KEY in the server .env.");
      }
      try {
        return { summary: await writeBriefing(deps.assistant, request.auth!.userId), createdAt: new Date().toISOString() };
      } catch (err) {
        request.log.warn({ err }, "briefing failed");
        throw new AppHttpError(502, "AI_UPSTREAM", err instanceof Error ? err.message : "The model did not answer.");
      }
    }
  );
}
