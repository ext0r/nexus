import { Type } from "@sinclair/typebox";
import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../../config/env.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import { DREAM_RUNS_PER_DAY, type Dreaming, type DreamStore, type MemoryProposal, type ProposalState } from "./dreaming.js";
import { MemoryError } from "./memory.js";

const Uuid = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
const IdParams = Type.Object({ id: Type.String({ pattern: Uuid }) });

const proposalDto = (p: MemoryProposal) => ({
  id: p.id,
  kind: p.kind,
  memoryIds: p.memoryIds,
  content: p.content,
  category: p.category,
  entity: p.entity,
  reason: p.reason,
  source: p.source,
  state: p.state,
  createdAt: p.createdAt.toISOString(),
  decidedAt: p.decidedAt?.toISOString() ?? null
});

export interface DreamingRouteDeps {
  config: AppConfig;
  authRepo: AuthRepository;
  dreaming: Dreaming;
  store: DreamStore;
}

/** M4: the owner's switch for dreaming, a "dream now", and the proposals it leaves for the owner to decide. */
export function registerJarvisDreamingRoutes(app: FastifyInstance, deps: DreamingRouteDeps): void {
  const requireClient = requireScopes(deps.config, deps.authRepo, ["client:full"]);
  const status = async (userId: string) => {
    const s = await deps.store.getState(userId);
    const today = new Date().toISOString().slice(0, 10);
    return {
      enabled: s?.enabled ?? false,
      runsToday: s && s.day === today ? s.runsToday : 0,
      runsPerDay: DREAM_RUNS_PER_DAY,
      lastRunAt: s?.lastRunAt?.toISOString() ?? null,
      readUpTo: s?.watermark?.toISOString() ?? null
    };
  };

  app.get("/api/v1/jarvis/dreaming", { preHandler: requireClient }, async (request) => ({ dreaming: await status(request.auth!.userId) }));

  app.put(
    "/api/v1/jarvis/dreaming",
    { preHandler: requireClient, schema: { body: Type.Object({ enabled: Type.Boolean() }, { additionalProperties: false }) } },
    async (request) => {
      const userId = request.auth!.userId;
      await deps.store.setEnabled(userId, (request.body as { enabled: boolean }).enabled);
      return { dreaming: await status(userId) };
    }
  );

  app.post("/api/v1/jarvis/dreaming/run", { preHandler: requireClient }, async (request) => {
    const userId = request.auth!.userId;
    const outcome = await deps.dreaming.dream(userId);
    if (!outcome.ran && outcome.reason === "off") throw new AppHttpError(409, "JARVIS_DREAMING_OFF", "Dreaming is switched off.");
    if (!outcome.ran && outcome.reason === "busy_or_capped") throw new AppHttpError(429, "JARVIS_DREAMING_LIMIT", `Dreaming is running already or ran ${DREAM_RUNS_PER_DAY} times today.`);
    return { outcome, dreaming: await status(userId) };
  });

  app.get(
    "/api/v1/jarvis/memory/proposals",
    {
      preHandler: requireClient,
      schema: { querystring: Type.Object({ state: Type.Optional(Type.Union(["pending", "accepted", "rejected", "stale", "all"].map((s) => Type.Literal(s)))) }) }
    },
    async (request) => {
      const state = (request.query as { state?: ProposalState | "all" }).state ?? "pending";
      return { proposals: (await deps.store.listProposals(request.auth!.userId, state === "all" ? null : state, 100)).map(proposalDto) };
    }
  );

  for (const action of ["accept", "reject"] as const) {
    app.post(`/api/v1/jarvis/memory/proposals/:id/${action}`, { preHandler: requireClient, schema: { params: IdParams } }, async (request) => {
      const userId = request.auth!.userId;
      const { id } = request.params as { id: string };
      try {
        if (action === "reject") {
          await deps.dreaming.reject(userId, id);
          return { state: "rejected" };
        }
        const r = await deps.dreaming.accept(userId, id);
        return { state: r.state, memoryId: r.memory?.id ?? null };
      } catch (err) {
        if (err instanceof MemoryError) throw new AppHttpError(409, "JARVIS_PROPOSAL_INVALID", err.message);
        throw err;
      }
    });
  }
}
