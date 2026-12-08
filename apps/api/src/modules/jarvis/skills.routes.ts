import { Type } from "@sinclair/typebox";
import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../../config/env.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import type { JobRecord, JobRepository } from "./jobs.js";
import {
  draftFromJob,
  evaluateTests,
  resolveSkill,
  SkillError,
  skillObjective,
  validateSkill,
  type SkillDraft,
  type SkillRepository,
  type SkillVersionRecord
} from "./skills.js";
import type { ToolRegistry } from "./tools.js";

const Uuid = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
const NameParams = Type.Object({ name: Type.String({ maxLength: 48 }) });
const VersionParams = Type.Object({ name: Type.String({ maxLength: 48 }), version: Type.Integer({ minimum: 1 }) });
const Str = (max: number) => Type.String({ minLength: 1, maxLength: max });
const DraftBody = {
  description: Str(500),
  instructions: Str(8000),
  tools: Type.Array(Str(64), { minItems: 1, maxItems: 30 }),
  inputs: Type.Optional(Type.Array(Type.Object({ name: Str(40), description: Type.String({ maxLength: 300 }), required: Type.Boolean() }, { additionalProperties: false }), { maxItems: 20 })),
  uses: Type.Optional(Type.Array(Type.Object({ skill: Str(48), version: Type.Integer({ minimum: 1 }) }, { additionalProperties: false }), { maxItems: 3 })),
  tests: Type.Optional(
    Type.Array(
      Type.Object(
        {
          name: Str(100),
          inputs: Type.Record(Type.String(), Type.Unknown()),
          expectTools: Type.Optional(Type.Array(Str(64))),
          forbidTools: Type.Optional(Type.Array(Str(64))),
          expectInOutcome: Type.Optional(Str(200))
        },
        { additionalProperties: false }
      ),
      { maxItems: 10 }
    )
  )
};

const versionDto = (v: SkillVersionRecord) => ({
  id: v.id,
  version: v.version,
  status: v.status,
  instructions: v.instructions,
  tools: v.tools,
  inputs: v.inputs,
  uses: v.uses,
  tests: v.tests,
  testReport: v.testReport,
  createdFrom: v.createdFrom,
  createdAt: v.createdAt.toISOString(),
  approvedAt: v.approvedAt?.toISOString() ?? null
});

export interface SkillRouteDeps {
  config: AppConfig;
  authRepo: AuthRepository;
  skills: SkillRepository;
  jobs: JobRepository;
  tools: ToolRegistry;
  enqueueJob: (jobId: string) => Promise<void>;
}

/** Creates a skill Job (real or dry run) for a version; shared by the Jobs route and the test route. */
export async function createSkillJob(
  deps: Pick<SkillRouteDeps, "skills" | "jobs" | "tools">,
  input: { userId: string; name: string; version?: number; inputs: Record<string, unknown>; dryRun: boolean; conversationId: string | null }
): Promise<JobRecord> {
  const skill = await deps.skills.getSkill(input.userId, input.name);
  if (!skill) throw new SkillError("Skill not found.", 404);
  const version = input.version
    ? await deps.skills.getVersion(input.userId, input.name, input.version)
    : skill.activeVersionId
      ? await deps.skills.getVersionById(skill.activeVersionId)
      : null;
  if (!version) throw new SkillError(input.version ? "That version does not exist." : "The skill has no approved version yet.", input.version ? 404 : 409);
  if (!input.dryRun && version.status !== "approved") throw new SkillError(`v${version.version} is ${version.status}; only approved versions run for real. Use a dry run to test it.`, 409);
  const missing = version.inputs.filter((i) => i.required && !(i.name in input.inputs)).map((i) => i.name);
  if (missing.length) throw new SkillError(`Missing inputs: ${missing.join(", ")}.`);
  const resolved = await resolveSkill(input.userId, input.name, version, { repo: deps.skills, registry: deps.tools });
  const objective = skillObjective(resolved, input.inputs, input.dryRun);
  const job = await deps.jobs.createJob({
    userId: input.userId,
    objective,
    conversationId: input.conversationId,
    transcript: [{ role: "user", content: objective }],
    skillVersionId: version.id,
    skillInputs: input.inputs,
    dryRun: input.dryRun
  });
  await deps.jobs.audit({ userId: input.userId, jobId: job.id, event: "job_created", detail: { skill: input.name, version: version.version, dryRun: input.dryRun } });
  return job;
}

export function registerJarvisSkillRoutes(app: FastifyInstance, deps: SkillRouteDeps): void {
  const requireClient = requireScopes(deps.config, deps.authRepo, ["client:full"]);
  const guard = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (err) {
      if (err instanceof SkillError) throw new AppHttpError(err.status, "JARVIS_SKILL_INVALID", err.message);
      throw err;
    }
  };
  const versionOr404 = async (userId: string, name: string, version: number) => {
    const v = await deps.skills.getVersion(userId, name, version);
    if (!v) throw new AppHttpError(404, "JARVIS_SKILL_NOT_FOUND", "Skill version not found.");
    return v;
  };
  const save = async (userId: string, name: string, description: string, draft: SkillDraft) => {
    await guard(() => validateSkill(userId, name, draft, { repo: deps.skills, registry: deps.tools }));
    const v = await deps.skills.addVersion(userId, name, description, draft);
    await deps.jobs.audit({ userId, event: "skill_version_created", detail: { skill: name, version: v.version, from: draft.createdFrom ?? null } });
    return v;
  };

  app.get("/api/v1/jarvis/skills", { preHandler: requireClient }, async (request) => {
    const userId = request.auth!.userId;
    const skills = await deps.skills.listSkills(userId);
    return {
      skills: await Promise.all(
        skills.map(async (s) => {
          const versions = await deps.skills.listVersions(s.id);
          const active = versions.find((v) => v.id === s.activeVersionId);
          return { name: s.name, description: s.description, activeVersion: active?.version ?? null, latestVersion: versions[0]?.version ?? null, latestStatus: versions[0]?.status ?? null };
        })
      )
    };
  });

  app.get("/api/v1/jarvis/skills/:name", { preHandler: requireClient, schema: { params: NameParams } }, async (request) => {
    const userId = request.auth!.userId;
    const skill = await deps.skills.getSkill(userId, (request.params as { name: string }).name);
    if (!skill) throw new AppHttpError(404, "JARVIS_SKILL_NOT_FOUND", "Skill not found.");
    const versions = await deps.skills.listVersions(skill.id);
    return { name: skill.name, description: skill.description, activeVersion: versions.find((v) => v.id === skill.activeVersionId)?.version ?? null, versions: versions.map(versionDto) };
  });

  // a new skill, or a new draft version of an existing one
  app.post(
    "/api/v1/jarvis/skills/:name/versions",
    { preHandler: requireClient, schema: { params: NameParams, body: Type.Object(DraftBody, { additionalProperties: false }) } },
    async (request, reply) => {
      const userId = request.auth!.userId;
      const name = (request.params as { name: string }).name;
      const b = request.body as SkillDraft & { description: string };
      const v = await save(userId, name, b.description, { instructions: b.instructions, tools: b.tools, inputs: b.inputs ?? [], uses: b.uses ?? [], tests: b.tests ?? [] });
      reply.code(201);
      return { version: versionDto(v) };
    }
  );

  app.post(
    "/api/v1/jarvis/skills/from-job/:jobId",
    {
      preHandler: requireClient,
      schema: { params: Type.Object({ jobId: Type.String({ pattern: Uuid }) }), body: Type.Object({ name: Str(48), description: Str(500) }, { additionalProperties: false }) }
    },
    async (request, reply) => {
      const userId = request.auth!.userId;
      const job = await deps.jobs.getJob((request.params as { jobId: string }).jobId, userId);
      if (!job) throw new AppHttpError(404, "JARVIS_JOB_NOT_FOUND", "Job not found.");
      const b = request.body as { name: string; description: string };
      const draft = await guard(async () => draftFromJob(job, await deps.jobs.listSteps(job.id)));
      reply.code(201);
      return { version: versionDto(await save(userId, b.name, b.description, draft)) };
    }
  );

  // runs every test as a dry-run Job; GET the version afterwards to see the verdict
  app.post("/api/v1/jarvis/skills/:name/versions/:version/test", { preHandler: requireClient, schema: { params: VersionParams } }, async (request, reply) => {
    const userId = request.auth!.userId;
    const { name, version } = request.params as { name: string; version: number };
    const v = await versionOr404(userId, name, version);
    if (v.status === "approved" || v.status === "retired") throw new AppHttpError(409, "JARVIS_SKILL_LOCKED", `v${version} is ${v.status}; test a new version instead.`);
    if (v.tests.length === 0) throw new AppHttpError(409, "JARVIS_SKILL_NO_TESTS", "This version has no tests.");
    const jobIds: string[] = [];
    for (const t of v.tests) {
      const job = await guard(() => createSkillJob(deps, { userId, name, version, inputs: t.inputs, dryRun: true, conversationId: null }));
      jobIds.push(job.id);
    }
    await deps.skills.updateVersion(v.id, { status: "draft", testJobIds: jobIds, testReport: null });
    for (const id of jobIds) await deps.enqueueJob(id);
    reply.code(202);
    return { testJobs: jobIds };
  });

  // also settles the test verdict once every test Job has finished
  app.get("/api/v1/jarvis/skills/:name/versions/:version", { preHandler: requireClient, schema: { params: VersionParams } }, async (request) => {
    const userId = request.auth!.userId;
    const { name, version } = request.params as { name: string; version: number };
    let v = await versionOr404(userId, name, version);
    if (v.status === "draft" && v.testJobIds.length) {
      const runs = await Promise.all(v.testJobIds.map(async (id) => ({ job: (await deps.jobs.getJob(id, userId))!, steps: await deps.jobs.listSteps(id) })));
      const report = evaluateTests(v.tests, runs);
      if (report) {
        await deps.skills.updateVersion(v.id, { status: report.passed ? "tested" : "failed", testReport: report });
        await deps.jobs.audit({ userId, event: report.passed ? "skill_tests_passed" : "skill_tests_failed", detail: { skill: name, version } });
        v = (await deps.skills.getVersionById(v.id))!;
      }
    }
    return { version: versionDto(v) };
  });

  // the owner approves a tested version; it becomes the active one
  app.post("/api/v1/jarvis/skills/:name/versions/:version/approve", { preHandler: requireClient, schema: { params: VersionParams } }, async (request) => {
    const userId = request.auth!.userId;
    const { name, version } = request.params as { name: string; version: number };
    const v = await versionOr404(userId, name, version);
    if (v.status !== "tested") throw new AppHttpError(409, "JARVIS_SKILL_NOT_TESTED", `v${version} is ${v.status}; only a version whose tests passed can be approved.`);
    await guard(() => validateSkill(userId, name, v, { repo: deps.skills, registry: deps.tools }));
    await deps.skills.updateVersion(v.id, { status: "approved", approvedAt: new Date() });
    await deps.skills.setActive(v.skillId, v.id);
    await deps.jobs.audit({ userId, event: "skill_approved", detail: { skill: name, version } });
    return { active: version };
  });

  // rollback (or forward): any approved version can be made the active one again
  app.post(
    "/api/v1/jarvis/skills/:name/activate",
    { preHandler: requireClient, schema: { params: NameParams, body: Type.Object({ version: Type.Integer({ minimum: 1 }) }, { additionalProperties: false }) } },
    async (request) => {
      const userId = request.auth!.userId;
      const name = (request.params as { name: string }).name;
      const { version } = request.body as { version: number };
      const v = await versionOr404(userId, name, version);
      if (v.status !== "approved") throw new AppHttpError(409, "JARVIS_SKILL_NOT_APPROVED", `v${version} is ${v.status}; only approved versions can be active.`);
      await deps.skills.setActive(v.skillId, v.id);
      await deps.jobs.audit({ userId, event: "skill_activated", detail: { skill: name, version } });
      return { active: version };
    }
  );
}
