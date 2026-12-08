import { Type } from "@sinclair/typebox";
import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../../config/env.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import type { AuditEntry } from "./jobs.js";
import { MEMORY_CATEGORIES, MemoryError, type MemoryCategory, type MemoryRecord, type MemoryService, type MemoryStore } from "./memory.js";

const Uuid = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
const IdParams = Type.Object({ id: Type.String({ pattern: Uuid }) });

const dto = (m: MemoryRecord) => ({
  id: m.id,
  content: m.content,
  category: m.category,
  status: m.status,
  confidence: m.confidence,
  entity: m.entity,
  source: m.source,
  embedded: m.embeddingModel !== null,
  supersededBy: m.supersededBy,
  createdAt: m.createdAt.toISOString(),
  updatedAt: m.updatedAt.toISOString(),
  lastRecalledAt: m.lastRecalledAt?.toISOString() ?? null
});

export interface MemoryRouteDeps {
  config: AppConfig;
  authRepo: AuthRepository;
  memory: MemoryService;
  store: MemoryStore;
  audit: (entry: AuditEntry) => Promise<void>;
}

/** The owner's view of Jarvis memory. What the owner writes here is "confirmed"; everything else stays "inferred". */
export function registerJarvisMemoryRoutes(app: FastifyInstance, deps: MemoryRouteDeps): void {
  const requireClient = requireScopes(deps.config, deps.authRepo, ["client:full"]);
  const guard = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (err) {
      if (err instanceof MemoryError) throw new AppHttpError(400, "JARVIS_MEMORY_INVALID", err.message);
      throw err;
    }
  };

  app.get(
    "/api/v1/jarvis/memory",
    {
      preHandler: requireClient,
      schema: { querystring: Type.Object({ q: Type.Optional(Type.String({ maxLength: 500 })), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })) }) }
    },
    async (request) => {
      const userId = request.auth!.userId;
      const { q, limit } = request.query as { q?: string; limit?: number };
      if (q?.trim()) return { memories: (await deps.memory.recall(userId, q, limit ?? 20)).map((r) => ({ ...dto(r.memory), score: Math.round(r.score * 1e4) / 1e4 })) };
      return { memories: (await deps.store.list(userId, limit ?? 100)).map(dto) };
    }
  );

  app.get("/api/v1/jarvis/memory/:id", { preHandler: requireClient, schema: { params: IdParams } }, async (request) => {
    const userId = request.auth!.userId;
    const { id } = request.params as { id: string };
    const m = await deps.store.get(id, userId);
    if (!m) throw new AppHttpError(404, "JARVIS_MEMORY_NOT_FOUND", "Memory not found.");
    return { memory: dto(m), previousVersions: (await deps.store.previousVersions(id, userId)).map(dto) };
  });

  app.post(
    "/api/v1/jarvis/memory",
    {
      preHandler: requireClient,
      schema: {
        body: Type.Object(
          {
            content: Type.String({ minLength: 1, maxLength: 1000 }),
            category: Type.Union(MEMORY_CATEGORIES.map((c) => Type.Literal(c))),
            entity: Type.Optional(Type.String({ maxLength: 120 }))
          },
          { additionalProperties: false }
        )
      }
    },
    async (request, reply) => {
      const userId = request.auth!.userId;
      const body = request.body as { content: string; category: MemoryCategory; entity?: string };
      const { memory, created } = await guard(() =>
        deps.memory.remember({ userId, content: body.content, category: body.category, status: "confirmed", confidence: 1, entity: body.entity ?? null, source: { kind: "owner" } })
      );
      await deps.audit({ userId, event: "memory_saved", detail: { memoryId: memory.id, by: "owner", created } });
      reply.code(created ? 201 : 200);
      return { memory: dto(memory), created };
    }
  );

  app.patch(
    "/api/v1/jarvis/memory/:id",
    {
      preHandler: requireClient,
      schema: {
        params: IdParams,
        body: Type.Object(
          {
            content: Type.Optional(Type.String({ minLength: 1, maxLength: 1000 })),
            status: Type.Optional(Type.Union([Type.Literal("confirmed"), Type.Literal("unverified")])),
            confidence: Type.Optional(Type.Number({ minimum: 0, maximum: 1 }))
          },
          { additionalProperties: false, minProperties: 1 }
        )
      }
    },
    async (request) => {
      const userId = request.auth!.userId;
      const { id } = request.params as { id: string };
      const body = request.body as { content?: string; status?: "confirmed" | "unverified"; confidence?: number };
      const current = await deps.store.get(id, userId);
      if (!current) throw new AppHttpError(404, "JARVIS_MEMORY_NOT_FOUND", "Memory not found.");
      const status = body.status ?? "confirmed"; // the owner editing a memory vouches for it unless they say otherwise
      const confidence = body.confidence ?? (status === "confirmed" ? 1 : current.confidence);
      const memory = body.content
        ? await guard(() => deps.memory.correct({ userId, id, content: body.content!, status, confidence, source: { kind: "owner" } }))
        : (await deps.store.update(id, userId, { status, confidence }))!;
      await deps.audit({ userId, event: body.content ? "memory_corrected" : "memory_status_set", detail: { memoryId: memory.id, previous: id, status, by: "owner" } });
      return { memory: dto(memory) };
    }
  );

  app.delete("/api/v1/jarvis/memory/:id", { preHandler: requireClient, schema: { params: IdParams } }, async (request) => {
    const userId = request.auth!.userId;
    const { id } = request.params as { id: string };
    const removed = await deps.store.deleteChain(id, userId);
    if (!removed) throw new AppHttpError(404, "JARVIS_MEMORY_NOT_FOUND", "Memory not found.");
    await deps.audit({ userId, event: "memory_forgotten", detail: { memoryId: id, versions: removed } });
    return { removed };
  });
}
