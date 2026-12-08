import { Type } from "@sinclair/typebox";
import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../../config/env.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import type { JarvisChat, JarvisConversation, JarvisMessage, JarvisRepository } from "./conversations.js";

const Uuid = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";

const conversationDto = (c: JarvisConversation) => ({
  id: c.id,
  title: c.title,
  createdAt: c.createdAt.toISOString(),
  updatedAt: c.updatedAt.toISOString()
});
const messageDto = (m: JarvisMessage) => ({
  id: m.id,
  role: m.role,
  content: m.content,
  model: m.model,
  createdAt: m.createdAt.toISOString()
});

/** /api/v1/jarvis: the Jarvis agent platform. Same login and scopes as the rest of Nexus. */
export function registerJarvisRoutes(
  app: FastifyInstance,
  deps: { config: AppConfig; authRepo: AuthRepository; repo: JarvisRepository; chat: JarvisChat }
): void {
  const requireClient = requireScopes(deps.config, deps.authRepo, ["client:full"]);

  app.post(
    "/api/v1/jarvis/chat",
    {
      preHandler: requireClient,
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
      schema: {
        body: Type.Object(
          {
            conversationId: Type.Optional(Type.String({ pattern: Uuid })),
            message: Type.String({ minLength: 1, maxLength: 8000 }),
            timeZone: Type.Optional(Type.String({ maxLength: 64 }))
          },
          { additionalProperties: false }
        )
      }
    },
    async (request) => {
      if (!deps.chat.configured) {
        throw new AppHttpError(503, "JARVIS_NOT_CONFIGURED", "Jarvis needs a key for at least one provider in JARVIS_MODEL_ROUTES (GOOGLE_AI_API_KEY, AGENTROUTER_API_KEY or OPENROUTER_API_KEY) in the server .env.");
      }
      const body = request.body as { conversationId?: string; message: string; timeZone?: string };
      if (!body.message.trim()) throw new AppHttpError(400, "JARVIS_EMPTY", "Say something first.");
      let result;
      try {
        result = await deps.chat.send(request.auth!.userId, body);
      } catch (err) {
        request.log.warn({ err }, "jarvis chat failed");
        throw new AppHttpError(502, "JARVIS_UPSTREAM", err instanceof Error ? err.message : "No model answered.");
      }
      if (!result) throw new AppHttpError(404, "JARVIS_CONVERSATION_NOT_FOUND", "Conversation not found.");
      return { conversation: conversationDto(result.conversation), message: messageDto(result.message), model: result.model };
    }
  );

  app.get(
    "/api/v1/jarvis/conversations",
    { preHandler: requireClient, schema: { querystring: Type.Object({ limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })) }) } },
    async (request) => {
      const { limit } = request.query as { limit?: number };
      return { conversations: (await deps.repo.listConversations(request.auth!.userId, limit ?? 50)).map(conversationDto) };
    }
  );

  app.get(
    "/api/v1/jarvis/conversations/:id",
    { preHandler: requireClient, schema: { params: Type.Object({ id: Type.String({ pattern: Uuid }) }) } },
    async (request) => {
      const userId = request.auth!.userId;
      const conversation = await deps.repo.getConversation((request.params as { id: string }).id, userId);
      if (!conversation) throw new AppHttpError(404, "JARVIS_CONVERSATION_NOT_FOUND", "Conversation not found.");
      const messages = await deps.repo.recentMessages(conversation.id, userId, 500);
      return { conversation: conversationDto(conversation), messages: messages.map(messageDto) };
    }
  );
}
