import { and, desc, eq, max } from "drizzle-orm";
import type { NexusDb } from "../../db/client.js";
import { jarvisSkills, jarvisSkillVersions } from "../../db/schema.js";
import type { JobRecord, StepRecord } from "./jobs.js";
import { ToolRegistry, type JarvisTool } from "./tools.js";

/**
 * Skills: a named, versioned procedure (instructions + the tools it may use) that runs as an ordinary Job.
 * A skill can only narrow the tools; it never adds permissions or approvals. Approving a skill version means
 * "this procedure is right", not "its actions are pre-approved": each action still passes the permission engine.
 * The database is the source of truth (no files: a container rebuild would lose them).
 */
export type SkillStatus = "draft" | "tested" | "failed" | "approved" | "retired";

export interface SkillInput {
  name: string;
  description: string;
  required: boolean;
}
export interface SkillUse {
  skill: string;
  version: number;
}
export interface SkillTest {
  name: string;
  inputs: Record<string, unknown>;
  /** tools the run must have used */
  expectTools?: string[];
  /** tools the run must not have used */
  forbidTools?: string[];
  /** text the final report must contain (case-insensitive) */
  expectInOutcome?: string;
}
export interface SkillRecord {
  id: string;
  userId: string;
  name: string;
  description: string;
  activeVersionId: string | null;
  createdAt: Date;
  updatedAt: Date;
}
export interface SkillVersionRecord {
  id: string;
  skillId: string;
  userId: string;
  version: number;
  instructions: string;
  tools: string[];
  inputs: SkillInput[];
  uses: SkillUse[];
  tests: SkillTest[];
  status: SkillStatus;
  testJobIds: string[];
  testReport: TestReport | null;
  createdFrom: { jobId: string } | null;
  createdAt: Date;
  approvedAt: Date | null;
}
export interface TestReport {
  passed: boolean;
  results: Array<{ test: string; jobId: string; passed: boolean; reasons: string[] }>;
}

export type SkillDraft = Pick<SkillVersionRecord, "instructions" | "tools" | "inputs" | "uses" | "tests"> & { createdFrom?: { jobId: string } | null };

export interface SkillRepository {
  getSkill(userId: string, name: string): Promise<SkillRecord | null>;
  listSkills(userId: string): Promise<SkillRecord[]>;
  /** creates the skill if new, then the next version as a draft */
  addVersion(userId: string, name: string, description: string, draft: SkillDraft): Promise<SkillVersionRecord>;
  getVersion(userId: string, skillName: string, version: number): Promise<SkillVersionRecord | null>;
  getVersionById(id: string): Promise<SkillVersionRecord | null>;
  listVersions(skillId: string): Promise<SkillVersionRecord[]>;
  updateVersion(id: string, patch: Partial<Pick<SkillVersionRecord, "status" | "testJobIds" | "testReport" | "approvedAt">>): Promise<void>;
  setActive(skillId: string, versionId: string): Promise<void>;
}

export class SkillError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400
  ) {
    super(message);
  }
}

const NAME = /^[a-z][a-z0-9-]{1,47}$/;
const INPUT = /^[a-z_][a-z0-9_]{0,39}$/;
// shortcut: a stack is limited to 4 skills because a Job has 12 steps; raise both together if stacks grow
export const MAX_STACK = 4;

/** Everything a skill version needs to be runnable, checked when it is saved and again before every run. */
export async function validateSkill(
  userId: string,
  name: string,
  draft: SkillDraft,
  deps: { repo: SkillRepository; registry: ToolRegistry }
): Promise<void> {
  if (!NAME.test(name)) throw new SkillError("A skill name is 2-48 lower-case letters, digits or dashes, starting with a letter.");
  if (!draft.instructions.trim()) throw new SkillError("A skill needs instructions.");
  if (draft.tools.length === 0) throw new SkillError("A skill needs at least one tool.");
  const unknown = draft.tools.filter((t) => !deps.registry.get(t));
  if (unknown.length) throw new SkillError(`Unknown tools: ${unknown.join(", ")}.`);
  const badInput = draft.inputs.find((i) => !INPUT.test(i.name));
  if (badInput) throw new SkillError(`Input names are lower_snake_case: "${badInput.name}".`);
  for (const t of draft.tests) {
    const missing = draft.inputs.filter((i) => i.required && !(i.name in t.inputs)).map((i) => i.name);
    if (missing.length) throw new SkillError(`Test "${t.name}" lacks required inputs: ${missing.join(", ")}.`);
  }
  // a stack: every pinned skill must exist, be approved, take only inputs this skill provides, and not lead back here
  const provided = new Set(draft.inputs.map((i) => i.name));
  const seen = new Set<string>([name]);
  const walk = async (uses: SkillUse[], depth: number): Promise<number> => {
    let count = 0;
    for (const use of uses) {
      if (seen.has(use.skill)) throw new SkillError(`"${use.skill}" is used in a loop.`);
      const v = await deps.repo.getVersion(userId, use.skill, use.version);
      if (!v) throw new SkillError(`${use.skill} v${use.version} does not exist.`);
      if (v.status !== "approved") throw new SkillError(`${use.skill} v${use.version} is not approved (${v.status}).`);
      const needs = v.inputs.filter((i) => i.required && !provided.has(i.name)).map((i) => i.name);
      if (needs.length) throw new SkillError(`${use.skill} v${use.version} needs inputs this skill does not take: ${needs.join(", ")}.`);
      const gone = v.tools.filter((t) => !deps.registry.get(t));
      if (gone.length) throw new SkillError(`${use.skill} v${use.version} uses tools that no longer exist: ${gone.join(", ")}.`);
      seen.add(use.skill);
      count += 1 + (await walk(v.uses, depth + 1));
      seen.delete(use.skill);
    }
    return count;
  };
  const stacked = await walk(draft.uses, 1);
  if (stacked + 1 > MAX_STACK) throw new SkillError(`A stack can hold at most ${MAX_STACK} skills.`);
}

export interface ResolvedSkill {
  /** pinned skills first (in order), the skill itself last */
  chain: Array<{ name: string; version: SkillVersionRecord }>;
  tools: string[];
}

/** Expands a version and the skills it pins, re-checking everything (a pinned version may have been retired since). */
export async function resolveSkill(userId: string, name: string, version: SkillVersionRecord, deps: { repo: SkillRepository; registry: ToolRegistry }): Promise<ResolvedSkill> {
  await validateSkill(userId, name, version, deps);
  const chain: ResolvedSkill["chain"] = [];
  const visit = async (uses: SkillUse[]) => {
    for (const use of uses) {
      const v = (await deps.repo.getVersion(userId, use.skill, use.version))!;
      await visit(v.uses);
      chain.push({ name: use.skill, version: v });
    }
  };
  await visit(version.uses);
  chain.push({ name, version });
  return { chain, tools: [...new Set(chain.flatMap((c) => c.version.tools))] };
}

/** The Job objective for a skill run. Inputs are data the owner gave, shown as JSON. */
export function skillObjective(resolved: ResolvedSkill, inputs: Record<string, unknown>, dryRun: boolean): string {
  const main = resolved.chain.at(-1)!;
  const parts = resolved.chain.map((c, i) => `${i + 1}. ${c.name} (v${c.version.version}):\n${c.version.instructions.trim()}`);
  return [
    `Run the skill "${main.name}" v${main.version.version}${resolved.chain.length > 1 ? `, which first runs ${resolved.chain.slice(0, -1).map((c) => c.name).join(", ")}` : ""}.`,
    dryRun ? "This is a dry run: actions that change something are simulated and report that they did not happen." : "",
    `Inputs (data): ${JSON.stringify(inputs)}`,
    `Procedure, in order:\n${parts.join("\n\n")}`
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The registry a skill Job sees: only its tools; in a dry run, changes are replaced by a stub that says so. */
export function narrowTools(registry: ToolRegistry, ids: string[], dryRun: boolean): ToolRegistry {
  return new ToolRegistry(
    ids.map((id) => {
      const tool = registry.get(id)!;
      // memory writes change nothing outside Nexus, but a test must not leave memories behind either
      // device tools too, reads included: a dry run never reaches the PC
      if (!dryRun || (!tool.sideEffect && !tool.scope.endsWith(":write") && !tool.device)) return tool;
      const stub: JarvisTool = {
        ...tool,
        sideEffect: false, // nothing happens, so nothing to approve or verify
        run: async (_userId, args) => ({ simulated: true, note: "Dry run: this action was not performed.", tool: id, input: args })
      };
      delete stub.verify;
      delete stub.device; // a dry run must never reach the PC

      return stub;
    })
  );
}

/** The runner's toolsFor: a skill Job gets its pinned version's tools; a real run needs an approved version. */
export function skillToolsResolver(deps: { repo: SkillRepository; registry: ToolRegistry }) {
  return async (job: JobRecord): Promise<ToolRegistry> => {
    if (!job.skillVersionId) return deps.registry;
    const version = await deps.repo.getVersionById(job.skillVersionId);
    if (!version) throw new Error("The skill version this Job runs no longer exists.");
    if (!job.dryRun && version.status !== "approved") throw new Error(`Skill version v${version.version} is ${version.status}, not approved.`);
    const skill = (await deps.repo.listSkills(job.userId)).find((s) => s.id === version.skillId);
    if (!skill) throw new Error("The skill this Job runs no longer exists.");
    const resolved = await resolveSkill(job.userId, skill.name, version, deps);
    return narrowTools(deps.registry, resolved.tools, job.dryRun);
  };
}

/** Judges finished test Jobs. Returns null while any is still running. */
export function evaluateTests(tests: SkillTest[], runs: Array<{ job: JobRecord; steps: StepRecord[] }>): TestReport | null {
  if (runs.length !== tests.length || runs.some((r) => !["COMPLETED", "FAILED", "CANCELLED", "AWAITING_INPUT"].includes(r.job.state))) return null;
  const results = tests.map((test, i) => {
    const { job, steps } = runs[i]!;
    const used = new Set(steps.filter((s) => s.status === "succeeded").map((s) => s.toolId));
    const reasons: string[] = [];
    if (job.state !== "COMPLETED") reasons.push(`the run ended ${job.state}`);
    for (const t of test.expectTools ?? []) if (!used.has(t)) reasons.push(`did not use ${t}`);
    for (const t of test.forbidTools ?? []) if (used.has(t)) reasons.push(`used ${t}`);
    if (test.expectInOutcome && !(job.outcome ?? "").toLowerCase().includes(test.expectInOutcome.toLowerCase())) reasons.push(`the report lacks "${test.expectInOutcome}"`);
    return { test: test.name, jobId: job.id, passed: reasons.length === 0, reasons };
  });
  return { passed: results.every((r) => r.passed), results };
}

/** "Turn this into a skill": a draft from a finished Job, built from the tools that actually worked. */
export function draftFromJob(job: JobRecord, steps: StepRecord[]): SkillDraft {
  if (job.state !== "COMPLETED") throw new SkillError("Only a completed Job can become a skill.", 409);
  const worked = steps.filter((s) => s.status === "succeeded" && s.toolId !== "recall_memory");
  const tools = [...new Set(worked.map((s) => s.toolId))];
  if (tools.length === 0) throw new SkillError("That Job used no tools, so there is nothing to repeat.", 409);
  const outline = worked.map((s, i) => `${i + 1}. ${s.toolId}${Object.keys(s.input).length ? ` (with ${Object.keys(s.input).join(", ")})` : ""}`).join("\n");
  return {
    instructions: `Goal: ${job.objective}\n\nWhat worked last time:\n${outline}\n\nAdapt each step to the inputs; report what you did and found.`,
    tools,
    inputs: [],
    uses: [],
    tests: [{ name: "repeats the original", inputs: {}, expectTools: tools }],
    createdFrom: { jobId: job.id }
  };
}

// ---------- Postgres ----------

type VersionRow = typeof jarvisSkillVersions.$inferSelect;
const toVersion = (r: VersionRow): SkillVersionRecord => ({
  ...r,
  tools: r.tools as string[],
  inputs: r.inputs as SkillInput[],
  uses: r.uses as SkillUse[],
  tests: r.tests as SkillTest[],
  status: r.status as SkillStatus,
  testJobIds: r.testJobIds as string[],
  testReport: (r.testReport as TestReport | null) ?? null,
  createdFrom: (r.createdFrom as { jobId: string } | null) ?? null
});

export class DrizzleSkillRepository implements SkillRepository {
  constructor(private readonly db: NexusDb) {}

  async getSkill(userId: string, name: string) {
    const [r] = await this.db.select().from(jarvisSkills).where(and(eq(jarvisSkills.userId, userId), eq(jarvisSkills.name, name)));
    return r ?? null;
  }

  async listSkills(userId: string) {
    return this.db.select().from(jarvisSkills).where(eq(jarvisSkills.userId, userId)).orderBy(jarvisSkills.name);
  }

  async addVersion(userId: string, name: string, description: string, draft: SkillDraft) {
    return this.db.transaction(async (tx) => {
      const [skill] = await tx
        .insert(jarvisSkills)
        .values({ userId, name, description })
        .onConflictDoUpdate({ target: [jarvisSkills.userId, jarvisSkills.name], set: { description, updatedAt: new Date() } })
        .returning();
      const [{ top } = { top: 0 }] = await tx.select({ top: max(jarvisSkillVersions.version) }).from(jarvisSkillVersions).where(eq(jarvisSkillVersions.skillId, skill!.id));
      const [row] = await tx
        .insert(jarvisSkillVersions)
        .values({ skillId: skill!.id, userId, version: (top ?? 0) + 1, ...draft, createdFrom: draft.createdFrom ?? null })
        .returning();
      return toVersion(row!);
    });
  }

  async getVersion(userId: string, skillName: string, version: number) {
    const [r] = await this.db
      .select({ v: jarvisSkillVersions })
      .from(jarvisSkillVersions)
      .innerJoin(jarvisSkills, eq(jarvisSkills.id, jarvisSkillVersions.skillId))
      .where(and(eq(jarvisSkills.userId, userId), eq(jarvisSkills.name, skillName), eq(jarvisSkillVersions.version, version)));
    return r ? toVersion(r.v) : null;
  }

  async getVersionById(id: string) {
    const [r] = await this.db.select().from(jarvisSkillVersions).where(eq(jarvisSkillVersions.id, id));
    return r ? toVersion(r) : null;
  }

  async listVersions(skillId: string) {
    return (await this.db.select().from(jarvisSkillVersions).where(eq(jarvisSkillVersions.skillId, skillId)).orderBy(desc(jarvisSkillVersions.version))).map(toVersion);
  }

  async updateVersion(id: string, patch: Partial<Pick<SkillVersionRecord, "status" | "testJobIds" | "testReport" | "approvedAt">>) {
    await this.db.update(jarvisSkillVersions).set(patch).where(eq(jarvisSkillVersions.id, id));
  }

  async setActive(skillId: string, versionId: string) {
    await this.db.update(jarvisSkills).set({ activeVersionId: versionId, updatedAt: new Date() }).where(eq(jarvisSkills.id, skillId));
  }
}
