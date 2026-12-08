import { describe, expect, it } from "vitest";
import type { AuthTokensResponse } from "@nexus/shared-types";
import { buildApp } from "../../../app.js";
import { loadConfig } from "../../../config/env.js";
import { InMemoryAuthRepository } from "../../../test/in-memory-auth-repository.js";
import { InMemoryJarvisRepository } from "../../../test/in-memory-jarvis-repository.js";
import { InMemoryJobRepository, InMemoryPermissionStore } from "../../../test/in-memory-jarvis-jobs.js";
import { InMemoryNotificationRepository } from "../../../test/in-memory-notification-repository.js";
import { ModelGatewayError, type CompletionRequest, type CompletionResult, type ModelGateway, type ToolCall } from "../gateway.js";
import { decideStep, JobRunner, resolveUncertain } from "../jobs.js";
import { PermissionEngine } from "../permissions.js";
import { acceptsFreeformCommand, ToolRegistry, type JarvisTool } from "../tools.js";

const config = loadConfig({
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  DATABASE_URL: "postgresql://nexus:test@127.0.0.1:5432/nexus",
  REDIS_URL: "redis://127.0.0.1:6379",
  JWT_ACCESS_SECRET: "test-access-secret-minimum-32-characters-long",
  JWT_REFRESH_SECRET: "test-refresh-secret-minimum-32-characters-long",
  NEXUS_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  API_PUBLIC_URL: "https://nexus.example.com"
});

const call = (name: string, args: Record<string, unknown> = {}, id = `call_${name}_${Math.random().toString(36).slice(2, 7)}`): ToolCall => ({
  id, type: "function", function: { name, arguments: JSON.stringify(args) }
});

/** Plays back model turns in order; a turn is tool calls, a final text, or a thrown failure. */
class ScriptedGateway implements ModelGateway {
  configured = true;
  requests: CompletionRequest[] = [];
  constructor(private readonly turns: Array<ToolCall[] | string | "FAIL">) {}
  async complete(req: CompletionRequest): Promise<CompletionResult> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift() ?? "Done.";
    const attempts = [{ model: "openrouter:qwen", ok: turn !== "FAIL", latencyMs: 1 }];
    if (turn === "FAIL") throw new ModelGatewayError("No model answered (agentrouter:gpt-6.2-sol: HTTP 401 unauthorized_client_error).", attempts);
    return typeof turn === "string"
      ? { model: "openrouter:qwen", message: { content: turn }, attempts }
      : { model: "openrouter:qwen", message: { content: null, tool_calls: turn }, attempts };
  }
}

/** Fake tools with an observable store. */
function fakeTools(opts: { verifyLies?: boolean; slowMs?: number } = {}) {
  const notes: string[] = [];
  const runs: Record<string, number> = {};
  const count = (id: string) => (runs[id] = (runs[id] ?? 0) + 1);
  const tools: JarvisTool[] = [
    { id: "read_notes", description: "Read notes", parameters: { type: "object", properties: {} }, scope: "mail:read", sideEffect: false, timeoutMs: 1000,
      async run() { count("read_notes"); return { notes: [...notes] }; } },
    { id: "add_note", description: "Add a note", parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] }, scope: "reminders:write", sideEffect: true, timeoutMs: opts.slowMs ? 20 : 1000,
      async run(_u, args) {
        count("add_note");
        if (opts.slowMs) await new Promise((r) => setTimeout(r, opts.slowMs));
        if (args.text === "boom") return { error: "The notes service is down." };
        if (!opts.verifyLies) notes.push(String(args.text));
        return { ok: true };
      },
      async verify(_u, args) {
        const ok = notes.includes(String(args.text));
        return { ok, evidence: ok ? "Note is in the list." : "Note is not in the list." };
      } }
  ];
  return { registry: new ToolRegistry(tools), notes, runs };
}

function setup(turns: Array<ToolCall[] | string | "FAIL">, toolOpts?: Parameters<typeof fakeTools>[0]) {
  const repo = new InMemoryJobRepository();
  const store = new InMemoryPermissionStore();
  const modelLog = new InMemoryJarvisRepository();
  const gateway = new ScriptedGateway(turns);
  const { registry, notes, runs } = fakeTools(toolOpts);
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const runner = new JobRunner({ repo, gateway, tools: registry, permissions: new PermissionEngine(store), modelLog, publish: (_u, type, payload) => events.push({ type, payload }) });
  const start = async (objective = "Do the thing", userId = "u1") => {
    const job = await repo.createJob({ userId, objective, conversationId: null, transcript: [{ role: "user", content: objective }] });
    await runner.advance(job.id);
    return job.id;
  };
  const job = async (id: string) => (await repo.getJob(id))!;
  return { repo, store, modelLog, gateway, registry, notes, runs, events, runner, start, job };
}

const lastToolMessage = (j: { transcript: Array<{ role: string; content?: unknown }> }) => String(j.transcript.filter((m) => m.role === "tool").at(-1)?.content ?? "");

describe("Jarvis Jobs", () => {
  it("runs read steps without approval, audits every call and completes", async () => {
    const t = setup([[call("read_notes")], "You have no notes, sir."]);
    const id = await t.start();
    expect(await t.job(id)).toMatchObject({ state: "COMPLETED", outcome: "You have no notes, sir.", model: "openrouter:qwen" });
    expect(t.repo.auditLog.map((a) => a.event)).toEqual(["decision_allow", "executed", "job_completed"]);
    expect(t.modelLog.modelCalls.map((c) => c.purpose)).toEqual(["job", "job"]);
    expect(t.events.map((e) => e.type)).toContain("jarvis.step");
  });

  it("pauses a change for approval, runs it only after approval, and verifies it before completing", async () => {
    const t = setup([[call("add_note", { text: "milk" })], "Added the note."]);
    const id = await t.start();
    expect((await t.job(id)).state).toBe("AWAITING_APPROVAL");
    expect(t.runs.add_note).toBeUndefined();
    const [step] = await t.repo.listSteps(id);
    expect(step).toMatchObject({ status: "awaiting_approval", idempotencyKey: `${id}:0` });
    expect(t.events.find((e) => e.type === "jarvis.approval")?.payload).toMatchObject({ stepId: step!.id, inputDigest: step!.inputDigest });

    await t.repo.updateStep(step!.id, { status: "approved" });
    await t.repo.updateJob(id, { state: "EXECUTING" });
    await t.runner.advance(id);
    expect(t.runs.add_note).toBe(1);
    expect(await t.job(id)).toMatchObject({ state: "COMPLETED" });
    expect((await t.repo.listSteps(id))[0]).toMatchObject({ status: "succeeded", verified: true, verification: "Note is in the list." });
  });

  it("enforces a revocation made after approval on the very next call", async () => {
    const t = setup([[call("add_note", { text: "milk" })], "I was not allowed to add it."]);
    const id = await t.start();
    const [step] = await t.repo.listSteps(id);
    await t.repo.updateStep(step!.id, { status: "approved" });
    await t.repo.updateJob(id, { state: "EXECUTING" });
    await t.store.setLevel("u1", "reminders:write", 0);
    await t.runner.advance(id);
    expect(t.runs.add_note).toBeUndefined();
    expect((await t.repo.listSteps(id))[0]).toMatchObject({ status: "denied", error: "The owner revoked reminders:write." });
    expect(t.gateway.requests[1]!.messages.at(-1)!.content).toContain("Not permitted");
  });

  it("runs a change without asking once the owner granted earned autonomy (level 4)", async () => {
    const t = setup([[call("add_note", { text: "milk" })], "Done."]);
    await t.store.setLevel("u1", "reminders:write", 4);
    const id = await t.start();
    expect(t.runs.add_note).toBe(1);
    expect((await t.job(id)).state).toBe("COMPLETED");
  });

  it("never replays a change that was running when the worker died; the owner settles it", async () => {
    // the plan already exists (written before the crash), so the model's only turn is the final report
    const t = setup(["Noted, sir."]);
    await t.store.setLevel("u1", "reminders:write", 4);
    const repo = t.repo;
    const id = (await repo.createJob({ userId: "u1", objective: "x", conversationId: null, transcript: [{ role: "user", content: "x" }] })).id;
    // the worker planned the step and started it, then died
    const job = (await repo.getJob(id))!;
    const [step] = await repo.addSteps(job, [{ seq: 0, toolId: "add_note", toolCallId: "c1", input: { text: "milk" }, inputDigest: "d", idempotencyKey: `${id}:0`, sideEffect: true }], {
      state: "EXECUTING",
      transcript: [...job.transcript, { role: "assistant", content: null, tool_calls: [call("add_note", { text: "milk" }, "c1")] }]
    });
    await repo.updateStep(step!.id, { status: "running", startedAt: new Date() });

    await t.runner.advance(id); // the restarted worker
    expect(t.runs.add_note).toBeUndefined();
    expect(await t.job(id)).toMatchObject({ state: "AWAITING_INPUT" });
    expect((await repo.listSteps(id))[0]!.status).toBe("uncertain");

    await t.runner.advance(id); // advancing again changes nothing
    expect(t.runs.add_note).toBeUndefined();

    expect(await resolveUncertain(repo, { userId: "u1", jobId: id, stepId: step!.id, happened: true, now: new Date() })).toEqual({ ok: true });
    await t.runner.advance(id);
    expect(t.runs.add_note).toBeUndefined();
    expect(await t.job(id)).toMatchObject({ state: "COMPLETED" });
    expect(lastToolMessage(await t.job(id))).toContain("it happened");
  });

  it("tells the model a change's result when a crash lost the transcript write, without running it again", async () => {
    const t = setup(["Added it, sir."]);
    const id = (await t.repo.createJob({ userId: "u1", objective: "x", conversationId: null, transcript: [{ role: "user", content: "x" }] })).id;
    const job = (await t.repo.getJob(id))!;
    const [step] = await t.repo.addSteps(job, [{ seq: 0, toolId: "add_note", toolCallId: "c1", input: { text: "milk" }, inputDigest: "d", idempotencyKey: `${id}:0`, sideEffect: true }], {
      transcript: [...job.transcript, { role: "assistant", content: null, tool_calls: [call("add_note", { text: "milk" }, "c1")] }]
    });
    t.notes.push("milk"); // it happened, and the step row says so, but the transcript never heard
    await t.repo.updateStep(step!.id, { status: "succeeded", result: { ok: true }, verified: true, verification: "Note is in the list." });
    await t.runner.advance(id);
    expect(t.runs.add_note).toBeUndefined();
    const sent = t.gateway.requests[0]!.messages;
    expect(sent.at(-1)).toMatchObject({ role: "tool", tool_call_id: "c1", content: expect.stringContaining("Note is in the list.") });
    expect((await t.job(id)).state).toBe("COMPLETED");
  });

  it("an approval that arrives after the expiry sweep is refused", async () => {
    const t = setup([[call("add_note", { text: "milk" })]]);
    const id = await t.start();
    const [step] = await t.repo.listSteps(id);
    await t.repo.expireApprovals(new Date(Date.now() + 16 * 60_000));
    expect(await decideStep(t.repo, { userId: "u1", jobId: id, stepId: step!.id, approve: true, inputDigest: step!.inputDigest, now: new Date() })).toMatchObject({ ok: false, status: 409 });
    expect((await t.repo.listSteps(id))[0]!.status).toBe("expired");
  });

  it("re-runs a read step that was interrupted", async () => {
    const t = setup(["All read."]);
    const id = (await t.repo.createJob({ userId: "u1", objective: "x", conversationId: null, transcript: [{ role: "user", content: "x" }] })).id;
    const job = (await t.repo.getJob(id))!;
    const [step] = await t.repo.addSteps(job, [{ seq: 0, toolId: "read_notes", toolCallId: "c1", input: {}, inputDigest: "d", idempotencyKey: `${id}:0`, sideEffect: false }], {
      transcript: [...job.transcript, { role: "assistant", content: null, tool_calls: [call("read_notes", {}, "c1")] }]
    });
    await t.repo.updateStep(step!.id, { status: "running" });
    await t.runner.advance(id);
    expect(t.runs.read_notes).toBe(1);
    expect((await t.job(id)).state).toBe("COMPLETED");
  });

  it("treats a timed-out change as uncertain, not as failed", async () => {
    const t = setup([[call("add_note", { text: "milk" })]], { slowMs: 200 });
    await t.store.setLevel("u1", "reminders:write", 4);
    const id = await t.start();
    expect(await t.job(id)).toMatchObject({ state: "AWAITING_INPUT" });
    expect((await t.repo.listSteps(id))[0]).toMatchObject({ status: "uncertain", error: expect.stringContaining("may still complete") });
  });

  it("refuses to call a Job complete when a change can not be read back", async () => {
    const t = setup([[call("add_note", { text: "milk" })], "Added the note."], { verifyLies: true });
    await t.store.setLevel("u1", "reminders:write", 4);
    const id = await t.start();
    const job = await t.job(id);
    expect(job.state).toBe("FAILED");
    expect(job.outcome).toContain("Not verified: add_note: Note is not in the list.");
  });

  it("reports a failing tool truthfully to the model and marks the step failed", async () => {
    const t = setup([[call("add_note", { text: "boom" })], "The notes service is down; nothing was added."]);
    await t.store.setLevel("u1", "reminders:write", 4);
    const id = await t.start();
    expect((await t.repo.listSteps(id))[0]).toMatchObject({ status: "failed", error: "The notes service is down." });
    expect(lastToolMessage(await t.job(id))).toContain("The notes service is down.");
    expect(t.repo.auditLog.map((a) => a.event)).toContain("executed_failed");
  });

  it("tells the model when the owner declines or an approval expires, without running the action", async () => {
    const t = setup([[call("add_note", { text: "a" })], [call("add_note", { text: "b" })], "Nothing was added."]);
    const id = await t.start();
    const [a] = await t.repo.listSteps(id);
    await t.repo.updateStep(a!.id, { status: "denied", error: "The owner declined this action; it did not run." });
    await t.repo.updateJob(id, { state: "EXECUTING" });
    await t.runner.advance(id);
    expect(lastToolMessage(await t.job(id))).toContain("declined");
    expect((await t.job(id)).state).toBe("AWAITING_APPROVAL");

    expect(await t.repo.expireApprovals(new Date(Date.now() + 16 * 60_000))).toEqual([id]);
    await t.runner.advance(id);
    expect(lastToolMessage(await t.job(id))).toContain("expired");
    expect(t.runs.add_note).toBeUndefined();
    expect((await t.job(id)).state).toBe("COMPLETED");
  });

  it("fails truthfully when no model answers", async () => {
    const t = setup(["FAIL"]);
    const id = await t.start();
    expect(await t.job(id)).toMatchObject({ state: "FAILED", outcome: expect.stringContaining("unauthorized_client_error") });
    expect(t.modelLog.modelCalls).toEqual([expect.objectContaining({ ok: false, purpose: "job" })]);
  });

  it("never runs malformed tool arguments", async () => {
    const t = setup([[{ id: "c1", type: "function", function: { name: "add_note", arguments: "{not json" } }], "Could not do it."]);
    await t.store.setLevel("u1", "reminders:write", 4);
    const id = await t.start();
    expect(t.runs.add_note).toBeUndefined();
    expect((await t.repo.listSteps(id))[0]).toMatchObject({ status: "failed", error: "Tool arguments were not valid JSON." });
  });

  it("stores each step once: the idempotency key is unique", async () => {
    const t = setup([]);
    const job = await t.repo.createJob({ userId: "u1", objective: "x", conversationId: null, transcript: [] });
    const step = { seq: 0, toolId: "read_notes", toolCallId: "c", input: {}, inputDigest: "d", idempotencyKey: `${job.id}:0`, sideEffect: false };
    await t.repo.addSteps(job, [step], {});
    await expect(t.repo.addSteps(job, [step], {})).rejects.toThrow(/duplicate/);
  });
});

describe("tool registry rules", () => {
  it("rejects free-form command parameters and changes without a verify step", () => {
    expect(acceptsFreeformCommand({ type: "object", properties: { command: { type: "string" } } })).toBe(true);
    expect(acceptsFreeformCommand({ type: "object", properties: { opts: { type: "object", properties: { script: { type: "string" } } } } })).toBe(true);
    expect(acceptsFreeformCommand({ type: "object", properties: { name: { type: "string", enum: ["disk_usage"] } } })).toBe(false);
    const base = { description: "", scope: "mail:read" as const, timeoutMs: 1, run: async () => ({}) };
    expect(() => new ToolRegistry([{ ...base, id: "sh", parameters: { type: "object", properties: { shell: { type: "string" } } }, sideEffect: false }])).toThrow(/free-form/);
    expect(() => new ToolRegistry([{ ...base, id: "w", parameters: { type: "object", properties: {} }, sideEffect: true }])).toThrow(/verify/);
  });
});

describe("Jobs API", () => {
  async function api(turns: Array<ToolCall[] | string | "FAIL">) {
    const t = setup(turns);
    const authRepo = new InMemoryAuthRepository();
    const app = await buildApp({
      config, authRepo, notificationRepo: new InMemoryNotificationRepository(),
      jarvisRepo: new InMemoryJarvisRepository(), jarvisGateway: t.gateway, jarvisJobs: t.repo, jarvisPermissions: t.store, jarvisTools: t.registry,
      enqueueJarvisJob: (id) => t.runner.advance(id),
      healthChecker: { async checkDatabase() { return "ok"; }, async checkRedis() { return "ok"; } }
    });
    await app.inject({ method: "POST", url: "/api/v1/auth/bootstrap", payload: { username: "xtor", displayName: "XTor", password: "StrongNexusPassword!2026" } });
    const login = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: "xtor", password: "StrongNexusPassword!2026" } });
    const headers = { authorization: `Bearer ${login.json<AuthTokensResponse>().accessToken}` };
    const userId = (await authRepo.findUserByUsername("xtor"))!.id;
    return { ...t, app, headers, userId };
  }

  it("creates a Job, shows the waiting step, refuses a stale approval, and completes after a valid one", async () => {
    const t = await api([[call("add_note", { text: "milk" })], "Added the note."]);
    try {
      const created = await t.app.inject({ method: "POST", url: "/api/v1/jarvis/jobs", headers: t.headers, payload: { objective: "Remember milk" } });
      expect(created.statusCode).toBe(202);
      const jobId = created.json<{ job: { id: string } }>().job.id;
      const view = (await t.app.inject({ method: "GET", url: `/api/v1/jarvis/jobs/${jobId}`, headers: t.headers })).json<{
        job: { state: string };
        steps: Array<{ id: string; status: string; inputDigest: string; input: unknown }>;
      }>();
      expect(view.job.state).toBe("AWAITING_APPROVAL");
      const step = view.steps[0]!;
      expect(step).toMatchObject({ status: "awaiting_approval", input: { text: "milk" } });

      const approve = (inputDigest: string) => t.app.inject({ method: "POST", url: `/api/v1/jarvis/jobs/${jobId}/approve`, headers: t.headers, payload: { stepId: step.id, approve: true, inputDigest } });
      const stale = await approve("0".repeat(64));
      expect(stale.statusCode).toBe(409);
      expect(stale.json<{ error: { code: string } }>().error.code).toBe("JARVIS_INPUT_CHANGED");
      expect(t.runs.add_note).toBeUndefined();

      expect((await approve(step.inputDigest)).statusCode).toBe(200);
      expect(t.runs.add_note).toBe(1);
      const done = (await t.app.inject({ method: "GET", url: `/api/v1/jarvis/jobs/${jobId}`, headers: t.headers })).json<{ job: { state: string; outcome: string } }>();
      expect(done.job).toMatchObject({ state: "COMPLETED", outcome: "Added the note." });
      expect((await approve(step.inputDigest)).statusCode).toBe(409); // approving twice does nothing

      const activity = (await t.app.inject({ method: "GET", url: "/api/v1/jarvis/activity", headers: t.headers })).json<{ activity: Array<{ event: string }> }>();
      expect(activity.activity.map((a) => a.event).reverse()).toEqual(["job_created", "decision_needs_approval", "approved", "decision_needs_approval", "executed", "job_completed"]);
    } finally {
      await t.app.close();
    }
  });

  it("emergency stop cancels every unfinished Job and nothing waiting ever runs", async () => {
    const t = await api([[call("add_note", { text: "a" })], [call("add_note", { text: "b" })]]);
    try {
      for (const objective of ["one", "two"]) await t.app.inject({ method: "POST", url: "/api/v1/jarvis/jobs", headers: t.headers, payload: { objective } });
      const stop = await t.app.inject({ method: "POST", url: "/api/v1/jarvis/stop", headers: t.headers });
      expect(stop.json()).toEqual({ cancelled: 2 });
      expect(t.repo.jobs.map((j) => j.state)).toEqual(["CANCELLED", "CANCELLED"]);
      expect(t.repo.steps.map((s) => s.status)).toEqual(["cancelled", "cancelled"]);
      expect(t.runs.add_note).toBeUndefined();
    } finally {
      await t.app.close();
    }
  });

  it("revoking a scope through the API stops the next Job from using it, and other users' Jobs stay hidden", async () => {
    const t = await api([[call("read_notes")], "I may not read them."]);
    try {
      const set = await t.app.inject({ method: "PUT", url: "/api/v1/jarvis/permissions/mail:read", headers: t.headers, payload: { level: 0 } });
      expect(set.statusCode).toBe(200);
      const perms = (await t.app.inject({ method: "GET", url: "/api/v1/jarvis/permissions", headers: t.headers })).json<{ permissions: Array<{ scope: string; level: number }> }>();
      expect(perms.permissions).toEqual(expect.arrayContaining([{ scope: "mail:read", level: 0, isDefault: false }, { scope: "reminders:write", level: 3, isDefault: true }]));
      await t.app.inject({ method: "POST", url: "/api/v1/jarvis/jobs", headers: t.headers, payload: { objective: "Read my notes" } });
      expect(t.runs.read_notes).toBeUndefined();
      expect(t.repo.steps[0]!.status).toBe("denied");

      const other = await t.repo.createJob({ userId: "00000000-0000-4000-8000-000000000001", objective: "x", conversationId: null, transcript: [] });
      expect((await t.app.inject({ method: "GET", url: `/api/v1/jarvis/jobs/${other.id}`, headers: t.headers })).statusCode).toBe(404);
      expect((await t.app.inject({ method: "POST", url: `/api/v1/jarvis/jobs/${other.id}/cancel`, headers: t.headers })).statusCode).toBe(404);
      expect((await t.app.inject({ method: "PUT", url: "/api/v1/jarvis/permissions/shell:run", headers: t.headers, payload: { level: 4 } })).statusCode).toBe(404);
    } finally {
      await t.app.close();
    }
  });
});
