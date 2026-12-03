import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import type { AppConfig } from "../../config/env.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import type { RealtimeHub } from "./hub.js";

const WsQuerySchema = Type.Object({
  ticket: Type.String({ minLength: 10 })
});

export function registerRealtimeRoutes(
  app: FastifyInstance,
  config: AppConfig,
  authRepo: AuthRepository,
  hub: RealtimeHub
): void {
  const requireClient = requireScopes(config, authRepo, ["client:full"]);

  app.post(
    "/api/v1/ws/ticket",
    { preHandler: requireClient },
    async (request): Promise<{ ticket: string; expiresInSeconds: number }> => {
      return hub.issueTicket(request.auth!.userId);
    }
  );

  app.get(
    "/api/v1/ws",
    {
      websocket: true,
      schema: { querystring: WsQuerySchema }
    },
    (socket, request) => {
      const query = request.query as { ticket: string };
      const userId = hub.consumeTicket(query.ticket);
      if (!userId) {
        socket.close(4001, "Invalid or expired WebSocket ticket.");
        return;
      }

      hub.addSocket(userId, socket);
      socket.send(
        JSON.stringify({
          type: "connected",
          timestamp: new Date().toISOString(),
          payload: { userId }
        })
      );

      socket.on("close", () => {
        hub.removeSocket(userId, socket);
      });
    }
  );
}
