import { Type } from "@sinclair/typebox";
import type { DesktopStore } from "../desktop/store.js";
import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../../config/env.js";
import type { InputSessions } from "./input-sessions.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import type { JarvisRepository } from "./conversations.js";
import { decideStep, holdsPrivateContext, resolveUncertain, type DecideResult, type JobRecord, type JobRepository, type StepRecord } from "./jobs.js";
import { defaultLevel, type PermissionLevel, type PermissionStore } from "./permissions.js";
import type { JarvisScope, ToolRegistry } from "./tools.js";
import { SkillError, type SkillRepository } from "./skills.js";
import { createSkillJob } from "./skills.routes.js";

const Uuid = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
const IdParams = Type.Object({ id: Type.String({ pattern: Uuid }) });

const jobDto = (j: JobRecord) => ({
  id: j.id,
  objective: j.objective,
  state: j.state,
  outcome: j.outcome,
  model: j.model,
  conversationId: j.conversationId,
  skillVersionId: j.skillVersionId,
  dryRun: j.dryRun,
  pauseRequested: j.pauseRequested,
  createdAt: j.createdAt.toISOString(),
  updatedAt: j.updatedAt.toISOString(),
  finishedAt: j.finishedAt?.toISOString() ?? null
});
const stepDto = (s: StepRecord) => ({
  id: s.id,
  seq: s.seq,
  toolId: s.toolId,
  input: s.input,
  inputDigest: s.inputDigest,
  status: s.status,
  sideEffect: s.sideEffect,
  approvalExpiresAt: s.approvalExpiresAt?.toISOString() ?? null,
  error: s.error,
  verified: s.verified,
  verification: s.verification,
  startedAt: s.startedAt?.toISOString() ?? null,
  finishedAt: s.finishedAt?.toISOString() ?? null
});

export interface JobRouteDeps {
  /** D6: emergency stop and switching pc:input off end open keyboard/mouse sessions at once */
  inputSessions?: InputSessions;
  /** the emergency stop also stops Claude's desktop */
  desktop?: Pick<DesktopStore, "requestCancel">;
  config: AppConfig;
  authRepo: AuthRepository;
  jobs: JobRepository;
  conversations: JarvisRepository;
  permissions: PermissionStore;
  tools: ToolRegistry;
  /** hands the Job to jarvis-worker (BullMQ in production) */
  enqueueJob: (jobId: string) => Promise<void>;
  /** with skills, POST /jobs can run a skill instead of a free objective */
  skills?: SkillRepository;
  now?: () => Date;
}

/** Jobs, approvals, emergency stop, activity and permissions under /api/v1/jarvis. Owner session only. */
export function registerJarvisJobRoutes(app: FastifyInstance, deps: JobRouteDeps): void {
  const requireClient = requireScopes(deps.config, deps.authRepo, ["client:full"]);
  const now = () => deps.now?.() ?? new Date();
  const scopes = [...new Set(deps.tools.list().map((t) => t.scope))].sort();
  const failIf = (r: DecideResult) => {
    if (!r.ok) throw new AppHttpError(r.status, r.code, r.message);
  };

  app.post(
    "/api/v1/jarvis/jobs",
    {
      preHandler: requireClient,
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: {
        body: Type.Object(
          {
            objective: Type.Optional(Type.String({ minLength: 1, maxLength: 4000 })),
            skill: Type.Optional(Type.String({ minLength: 1, maxLength: 48 })),
            version: Type.Optional(Type.Integer({ minimum: 1 })),
            inputs: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
            dryRun: Type.Optional(Type.Boolean()),
            conversationId: Type.Optional(Type.String({ pattern: Uuid }))
          },
          { additionalProperties: false }
        )
      }
    },
    async (request, reply) => {
      const userId = request.auth!.userId;
      const body = request.body as { objective?: string; skill?: string; version?: number; inputs?: Record<string, unknown>; dryRun?: boolean; conversationId?: string };
      if (body.conversationId && !(await deps.conversations.getConversation(body.conversationId, userId))) {
        throw new AppHttpError(404, "JARVIS_CONVERSATION_NOT_FOUND", "Conversation not found.");
      }
      if (body.skill) {
        if (!deps.skills) throw new AppHttpError(404, "JARVIS_SKILL_NOT_FOUND", "Skills are not available.");
        let job;
        try {
          job = await createSkillJob(
            { skills: deps.skills, jobs: deps.jobs, tools: deps.tools },
            { userId, name: body.skill, ...(body.version ? { version: body.version } : {}), inputs: body.inputs ?? {}, dryRun: body.dryRun ?? false, conversationId: body.conversationId ?? null }
          );
        } catch (err) {
          if (err instanceof SkillError) throw new AppHttpError(err.status, "JARVIS_SKILL_INVALID", err.message);
          throw err;
        }
        await deps.enqueueJob(job.id);
        reply.code(202);
        return { job: jobDto(job) };
      }
      // a dry run only exists for skills; never let the flag be dropped and the Job run for real
      if (body.dryRun) throw new AppHttpError(400, "JARVIS_DRY_RUN_NEEDS_SKILL", "Dry runs are for skills; give a skill to test.");
      const objective = body.objective?.trim() ?? "";
      if (!objective) throw new AppHttpError(400, "JARVIS_EMPTY", "Describe the Job first.");
      const job = await deps.jobs.createJob({ userId, objective, conversationId: body.conversationId ?? null, transcript: [{ role: "user", content: objective }] });
      await deps.jobs.audit({ userId, jobId: job.id, event: "job_created" });
      await deps.enqueueJob(job.id);
      reply.code(202);
      return { job: jobDto(job) };
    }
  );

  app.get(
    "/api/v1/jarvis/jobs",
    { preHandler: requireClient, schema: { querystring: Type.Object({ limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })) }) } },
    async (request) => ({ jobs: (await deps.jobs.listJobs(request.auth!.userId, (request.query as { limit?: number }).limit ?? 50)).map(jobDto) })
  );

  app.get("/api/v1/jarvis/jobs/:id", { preHandler: requireClient, schema: { params: IdParams } }, async (request) => {
    const job = await deps.jobs.getJob((request.params as { id: string }).id, request.auth!.userId);
    if (!job) throw new AppHttpError(404, "JARVIS_JOB_NOT_FOUND", "Job not found.");
    // for approval cards: the model's own words next to each tool call, and what the tool is, from code
    const reasons = new Map<string, string>();
    for (const m of job.transcript) {
      if (m.role === "assistant" && m.tool_calls && typeof m.content === "string" && m.content.trim()) for (const c of m.tool_calls) reasons.set(c.id, m.content.trim().slice(0, 600));
    }
    const steps = (await deps.jobs.listSteps(job.id)).map((s) => {
      const tool = deps.tools.get(s.toolId);
      return {
        ...stepDto(s),
        reason: reasons.get(s.toolCallId) ?? null,
        tool: tool ? { description: tool.description, scope: tool.scope, reversible: tool.sideEffect ? (tool.reversible ?? null) : "Nothing changes." } : null
      };
    });
    // private: planned by the private model only, memory off (the privacy boundary in jobs.ts)
    return { job: { ...jobDto(job), privateContext: holdsPrivateContext(steps) }, steps };
  });

  // pause and resume take effect between steps: a running tool finishes first
  for (const action of ["pause", "resume"] as const) {
    app.post(`/api/v1/jarvis/jobs/:id/${action}`, { preHandler: requireClient, schema: { params: IdParams } }, async (request) => {
      const userId = request.auth!.userId;
      const jobId = (request.params as { id: string }).id;
      if (!(await deps.jobs.requestPause(userId, jobId, action === "pause"))) throw new AppHttpError(409, "JARVIS_JOB_FINISHED", "That Job is finished or does not exist.");
      await deps.jobs.audit({ userId, jobId, event: action === "pause" ? "job_paused" : "job_resumed" });
      await deps.enqueueJob(jobId);
      return { job: jobDto((await deps.jobs.getJob(jobId, userId))!) };
    });
  }

  app.post(
    "/api/v1/jarvis/jobs/:id/approve",
    {
      preHandler: requireClient,
      schema: {
        params: IdParams,
        body: Type.Object(
          { stepId: Type.String({ pattern: Uuid }), approve: Type.Boolean(), inputDigest: Type.String({ pattern: "^[0-9a-f]{64}$" }) },
          { additionalProperties: false }
        )
      }
    },
    async (request) => {
      const jobId = (request.params as { id: string }).id;
      const body = request.body as { stepId: string; approve: boolean; inputDigest: string };
      const result = await decideStep(deps.jobs, { userId: request.auth!.userId, jobId, ...body, now: now() });
      // an expired request still moves the Job on, so the model hears it did not run
      if (result.ok || result.status === 410) await deps.enqueueJob(jobId);
      failIf(result);
      return { ok: true };
    }
  );

  app.post(
    "/api/v1/jarvis/jobs/:id/resolve",
    {
      preHandler: requireClient,
      schema: { params: IdParams, body: Type.Object({ stepId: Type.String({ pattern: Uuid }), happened: Type.Boolean() }, { additionalProperties: false }) }
    },
    async (request) => {
      const jobId = (request.params as { id: string }).id;
      const body = request.body as { stepId: string; happened: boolean };
      const result = await resolveUncertain(deps.jobs, { userId: request.auth!.userId, jobId, ...body, now: now() });
      failIf(result);
      await deps.enqueueJob(jobId);
      return { ok: true };
    }
  );

  app.post("/api/v1/jarvis/jobs/:id/cancel", { preHandler: requireClient, schema: { params: IdParams } }, async (request) => {
    const userId = request.auth!.userId;
    const jobId = (request.params as { id: string }).id;
    if (!(await deps.jobs.getJob(jobId, userId))) throw new AppHttpError(404, "JARVIS_JOB_NOT_FOUND", "Job not found.");
    const ids = await deps.jobs.requestCancel(userId, jobId);
    for (const id of ids) await deps.enqueueJob(id);
    return { cancelled: ids.length };
  });

  // emergency stop: every unfinished Job of the owner
  app.post("/api/v1/jarvis/stop", { preHandler: requireClient }, async (request) => {
    const userId = request.auth!.userId;
    await deps.inputSessions?.endAll(userId, "emergency_stop");
    await deps.desktop?.requestCancel(userId);
    const ids = await deps.jobs.requestCancel(userId);
    await deps.jobs.audit({ userId, event: "emergency_stop", detail: { jobs: ids.length } });
    for (const id of ids) await deps.enqueueJob(id);
    return { cancelled: ids.length };
  });

  app.get(
    "/api/v1/jarvis/activity",
    { preHandler: requireClient, schema: { querystring: Type.Object({ limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })) }) } },
    async (request) => ({
      activity: (await deps.jobs.listAudit(request.auth!.userId, (request.query as { limit?: number }).limit ?? 100)).map((a) => ({
        id: a.id,
        event: a.event,
        jobId: a.jobId,
        stepId: a.stepId,
        toolId: a.toolId,
        detail: a.detail,
        createdAt: a.createdAt.toISOString()
      }))
    })
  );

  app.get("/api/v1/jarvis/permissions", { preHandler: requireClient }, async (request) => {
    const set = new Map((await deps.permissions.list(request.auth!.userId)).map((p) => [p.scope, p.level]));
    return {
      permissions: scopes.map((scope) => {
        const asks = deps.tools.list().some((t) => t.scope === scope && (t.sideEffect || t.sensitive === true || t.alwaysAsk === true));
        return { scope, level: set.get(scope) ?? defaultLevel(scope, asks), isDefault: !set.has(scope) };
      })
    };
  });

  app.put(
    "/api/v1/jarvis/permissions/:scope",
    {
      preHandler: requireClient,
      schema: {
        params: Type.Object({ scope: Type.String({ maxLength: 64 }) }),
        body: Type.Object({ level: Type.Integer({ minimum: 0, maximum: 4 }) }, { additionalProperties: false })
      }
    },
    async (request) => {
      const scope = (request.params as { scope: string }).scope as JarvisScope;
      if (!scopes.includes(scope)) throw new AppHttpError(404, "JARVIS_SCOPE_NOT_FOUND", "Unknown scope.");
      const level = (request.body as { level: number }).level as PermissionLevel;
      await deps.permissions.setLevel(request.auth!.userId, scope, level);
      if (scope === "pc:input" && level < 3) await deps.inputSessions?.endAll(request.auth!.userId, "permission_revoked");
      await deps.jobs.audit({ userId: request.auth!.userId, event: "permission_set", detail: { scope, level } });
      return { scope, level };
    }
  );
}
