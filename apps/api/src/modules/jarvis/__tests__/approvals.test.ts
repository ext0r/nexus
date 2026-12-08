/**
 * D5.1 approval security, server side: the real routes, runner, permission engine and command queue (in-memory
 * stores; the model is scripted and the PC is played through the signed companion routes). Nothing here relies on the UI.
 */
import { bindKey, newMachineKey, signed } from "../../../test/companion-signer.js";
import * as OTPAuth from "otpauth";
import { describe, expect, it } from "vitest";
import { buildApp } from "../../../app.js";
import { loadConfig } from "../../../config/env.js";
import { InMemoryAuthRepository } from "../../../test/in-memory-auth-repository.js";
import { InMemoryDeviceCommandStore } from "../../../test/in-memory-device-commands.js";
import { InMemoryJarvisRepository } from "../../../test/in-memory-jarvis-repository.js";
import { InMemoryJobRepository, InMemoryPermissionStore } from "../../../test/in-memory-jarvis-jobs.js";
import { InMemoryNotificationRepository } from "../../../test/in-memory-notification-repository.js";
import { companionDeviceResolver, deviceTools } from "../device-tools.js";
import type { CompletionRequest, CompletionResult, ModelGateway, ToolCall } from "../gateway.js";
import { JobRunner } from "../jobs.js";
import { PermissionEngine } from "../permissions.js";
import { ToolRegistry } from "../tools.js";

const config = loadConfig({
  NODE_ENV: "test", LOG_LEVEL: "silent", DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x",
  JWT_ACCESS_SECRET: "test-access-secret-minimum-32-characters-long", JWT_REFRESH_SECRET: "test-refresh-secret-minimum-32-characters-long",
  NEXUS_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", API_PUBLIC_URL: "https://nexus.example.com", JARVIS_COMPANION_ENABLED: "true"
});
const call = (name: string, args: Record<string, unknown> = {}): ToolCall => ({ id: `c_${name}_${Math.random().toString(36).slice(2, 7)}`, type: "function", function: { name, arguments: JSON.stringify(args) } });
const OPEN = () => call("pc_open_app", { app: "paint" });
const CLOSE = () => call("pc_close_app", { pid: 4242, app: "mspaint" });

class Scripted implements ModelGateway {
  configured = true;
  turns: Array<ToolCall[] | string> = [];
  async complete(_req: CompletionRequest): Promise<CompletionResult> {
    const t = this.turns.shift() ?? "Done.";
    const attempts = [{ model: "anthropic:claude-haiku-5-5", ok: true, latencyMs: 1 }];
    return typeof t === "string" ? { model: "anthropic:claude-haiku-5-5", message: { content: t }, attempts } : { model: "anthropic:claude-haiku-5-5", message: { content: null, tool_calls: t }, attempts };
  }
}

/** held: the runner does not advance on its own; `drain` runs it, so something can happen between approval and execution */
async function harness(opts: { held?: boolean } = {}) {
  const registry = new ToolRegistry(deviceTools());
  const jobs = new InMemoryJobRepository();
  const commands = new InMemoryDeviceCommandStore();
  const gateway = new Scripted();
  const authRepo = new InMemoryAuthRepository();
  const permissions = new InMemoryPermissionStore();
  const runner = new JobRunner({ repo: jobs, gateway, tools: registry, permissions: new PermissionEngine(permissions), modelLog: new InMemoryJarvisRepository(), commands, companionDevice: companionDeviceResolver(authRepo) });
  const queued: string[] = [];
  const app = await buildApp({
    config, authRepo, notificationRepo: new InMemoryNotificationRepository(), jarvisRepo: new InMemoryJarvisRepository(), jarvisGateway: gateway, jarvisJobs: jobs,
    jarvisPermissions: permissions, jarvisTools: registry, jarvisCommands: commands,
    enqueueJarvisJob: async (id) => { if (opts.held) queued.push(id); else await runner.advance(id); },
    healthChecker: { async checkDatabase() { return "ok"; }, async checkRedis() { return "ok"; } }
  });
  const drain = async () => { for (const id of queued.splice(0)) await runner.advance(id); };
  const boot = (await app.inject({ method: "POST", url: "/api/v1/auth/bootstrap", payload: { username: "xtor", displayName: "XTor", password: "StrongNexusPassword!2026" } })).json<{ totp: { otpauthUri: string } }>();
  const code = (offset: number) => OTPAuth.URI.parse(boot.totp.otpauthUri).generate({ timestamp: Date.now() + offset * 30_000 });
  const login = (await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: "xtor", password: "StrongNexusPassword!2026" } })).json<{ accessToken: string }>();
  const owner = { authorization: `Bearer ${login.accessToken}` };
  const req = async (method: "GET" | "POST" | "PUT", url: string, headers: Record<string, string>, payload?: object) => {
    const r = await app.inject(signed(method, `/api/v1${url}`, headers, payload));
    return { status: r.statusCode, body: (r.body ? r.json() : {}) as Record<string, any> };
  };
  expect((await app.inject({ method: "POST", url: "/api/v1/auth/2fa/enable", headers: owner, payload: { code: code(-1) } })).statusCode).toBe(200);
  const enroll = async (machine: string, offset: number) => {
    const key = newMachineKey();
    const r = await req("POST", "/jarvis/companion/enroll", owner, { code: code(offset), deviceId: machine, name: `PC ${machine}`, publicKey: key.publicKey });
    bindKey(machine, key.privateKey);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return { headers: { authorization: `Bearer ${r.body.token}`, "x-nexus-device-id": machine }, rowId: r.body.deviceId as string };
  };
  const pc = await enroll("desk-pc-0001", 0);
  const owned = (method: "GET" | "POST" | "PUT", url: string, payload?: object) => req(method, `/jarvis${url}`, owner, payload);
  const onPc = (url: string, payload?: object, as = pc.headers) => req("POST", `/jarvis/companion/commands${url}`, as, payload ?? {});
  const level = async (scope: string, l: number) => expect((await owned("PUT", `/permissions/${scope}`, { level: l })).status).toBe(200);
  const job = async (objective: string, turns: Array<ToolCall[] | string>) => {
    gateway.turns.push(...turns);
    const id = (await owned("POST", "/jobs", { objective })).body.job.id as string;
    await drain();
    return id;
  };
  const view = async (id: string) => (await owned("GET", `/jobs/${id}`)).body as { job: Record<string, any>; steps: Array<Record<string, any>> };
  const waiting = async (id: string) => (await view(id)).steps.find((s) => s.status === "awaiting_approval")!;
  const decide = (id: string, step: Record<string, any>, approve = true, digest = step.inputDigest as string) =>
    owned("POST", `/jobs/${id}/approve`, { stepId: step.id, approve, inputDigest: digest });
  const poll = async (as = pc.headers) => (await onPc("/poll", {}, as)).body.commands as Array<{ id: string; kind: string; attempt: number; input: Record<string, unknown> }>;
  return { app, jobs, commands, authRepo, owner, owned, onPc, level, job, view, waiting, decide, poll, drain, enroll, pc, req };
}

describe("D5.1 approval security (server)", () => {
  it("1: an expired approval can not execute: deciding it is refused, the step is expired, nothing is queued", async () => {
    const t = await harness();
    try {
      await t.level("pc:apps:manage", 3);
      const id = await t.job("Close Paint", [[CLOSE()], "It expired; nothing ran."]);
      const step = await t.waiting(id);
      t.jobs.steps.find((s) => s.id === step.id)!.approvalExpiresAt = new Date(Date.now() - 1000); // 15 minutes later
      const r = await t.decide(id, step);
      expect(r.status).toBe(410);
      expect(r.body.error.code).toBe("JARVIS_APPROVAL_EXPIRED");
      expect((await t.view(id)).steps[0]).toMatchObject({ status: "expired" });
      expect(t.commands.rows).toHaveLength(0);
      expect((await t.decide(id, step)).status).toBe(409); // and it can not be revived
    } finally {
      await t.app.close();
    }
  });

  it("2, 3: a rejected approval can not execute; duplicate submissions decide once and queue at most one command", async () => {
    const t = await harness();
    try {
      await t.level("pc:apps:manage", 3);
      const rejected = await t.job("Close Paint", [[CLOSE()], "You declined."]);
      const step = await t.waiting(rejected);
      expect((await t.decide(rejected, step, false)).status).toBe(200);
      expect((await t.decide(rejected, step, true)).status).toBe(409); // approving after a rejection
      expect((await t.view(rejected)).steps[0]).toMatchObject({ status: "denied" });
      expect(t.commands.rows).toHaveLength(0);

      const approved = await t.job("Close Paint", [[CLOSE()], "Closed."]);
      const s2 = await t.waiting(approved);
      const results = await Promise.all([t.decide(approved, s2), t.decide(approved, s2), t.decide(approved, s2)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
      expect(t.commands.rows).toHaveLength(1);
      expect(await t.poll()).toHaveLength(1);
      expect(await t.poll()).toHaveLength(0); // leased: not handed out twice
    } finally {
      await t.app.close();
    }
  });

  it("4: an approval belongs to its owner: another user's step, a companion credential and no credential are refused", async () => {
    const t = await harness();
    try {
      await t.level("pc:apps:manage", 3);
      const id = await t.job("Close Paint", [[CLOSE()], "Closed."]);
      const step = await t.waiting(id);
      // the same step id under another user's Job id: the Job is looked up for the signed-in owner only
      const foreign = await t.jobs.createJob({ userId: "someone-else", objective: "x", conversationId: null, transcript: [] });
      expect((await t.owned("POST", `/jobs/${foreign.id}/approve`, { stepId: step.id, approve: true, inputDigest: step.inputDigest })).status).toBe(404);
      // the PC's own credential can not approve what it is about to run
      expect((await t.req("POST", `/jarvis/jobs/${id}/approve`, t.pc.headers, { stepId: step.id, approve: true, inputDigest: step.inputDigest })).status).toBe(403);
      expect((await t.req("POST", `/jarvis/jobs/${id}/approve`, {}, { stepId: step.id, approve: true, inputDigest: step.inputDigest })).status).toBe(401);
      expect((await t.view(id)).steps[0]!.status).toBe("awaiting_approval");
      expect(t.commands.rows).toHaveLength(0);
    } finally {
      await t.app.close();
    }
  });

  it("5: an approval names one enrolled PC: another PC never sees the command, and a revoked PC can not take it", async () => {
    const t = await harness();
    try {
      await t.level("pc:apps:manage", 3);
      const id = await t.job("Close Paint", [[CLOSE()], "?"]);
      const step = await t.waiting(id);
      expect(step.input).toMatchObject({ device: t.pc.rowId, deviceName: "PC desk-pc-0001" }); // on the card and in the digest
      const other = await t.enroll("other-pc-0002", 1);
      expect((await t.decide(id, step)).status).toBe(200);
      expect(await t.poll(other.headers)).toEqual([]);
      // revoked in the Security Center after the approval: the approved command stays bound to that PC, which can no longer take it
      expect((await t.app.inject({ method: "DELETE", url: `/api/v1/security/devices/${t.pc.rowId}`, headers: t.owner })).statusCode).toBeLessThan(300);
      expect((await t.onPc("/poll")).status).toBe(401);
      expect(await t.poll(other.headers)).toEqual([]);
    } finally {
      await t.app.close();
    }
  });

  it("6, 7: an approval authorizes one step with one input: another step's digest or a changed input is refused, also after approval", async () => {
    const t = await harness({ held: true });
    try {
      await t.level("pc:apps:manage", 3);
      await t.level("pc:control", 3);
      // turns are shared by the Jobs in order: each gets only its tool call
      const a = await t.job("Close Paint", [[CLOSE()]]);
      const b = await t.job("Open Paint", [[OPEN()]]);
      const sa = await t.waiting(a);
      const sb = await t.waiting(b);
      // a digest that was shown for another action
      const swapped = await t.decide(a, sa, true, sb.inputDigest);
      expect(swapped.status).toBe(409);
      expect(swapped.body.error.code).toBe("JARVIS_INPUT_CHANGED");
      // the other step's id under this Job
      expect((await t.owned("POST", `/jobs/${a}/approve`, { stepId: sb.id, approve: true, inputDigest: sb.inputDigest })).status).toBe(404);
      // approved, then the stored input is changed before it runs (another pid): it does not run
      expect((await t.decide(a, sa)).status).toBe(200);
      t.jobs.steps.find((s) => s.id === sa.id)!.input = { ...sa.input, pid: 4 };
      await t.drain();
      expect((await t.view(a)).steps[0]).toMatchObject({ status: "failed", error: expect.stringContaining("changed after it was approved") });
      expect(t.commands.rows).toHaveLength(0);
      expect(t.jobs.auditLog.some((e) => e.event === "approval_invalidated")).toBe(true);
    } finally {
      await t.app.close();
    }
  });

  it("8: revoking the scope after approval stops it before it reaches the PC", async () => {
    const t = await harness({ held: true });
    try {
      await t.level("pc:apps:manage", 3);
      const id = await t.job("Close Paint", [[CLOSE()], "Not allowed any more."]);
      expect((await t.decide(id, await t.waiting(id))).status).toBe(200);
      await t.level("pc:apps:manage", 0);
      await t.drain();
      expect((await t.view(id)).steps[0]).toMatchObject({ status: "denied", error: expect.stringContaining("revoked pc:apps:manage") });
      expect(t.commands.rows).toHaveLength(0);
    } finally {
      await t.app.close();
    }
  });

  it("9: with PC control switched off by the owner, an approved command is not delivered; switched on, it is", async () => {
    const t = await harness();
    try {
      await t.level("pc:apps:manage", 3);
      expect((await t.owned("PUT", "/companion/switch", { disabled: true })).status).toBe(200);
      const id = await t.job("Close Paint", [[CLOSE()], "?"]);
      expect((await t.decide(id, await t.waiting(id))).status).toBe(200);
      const refused = await t.onPc("/poll");
      expect(refused.body.error?.code).toBe("COMPANION_PAUSED");
      expect((await t.owned("PUT", "/companion/switch", { disabled: false })).status).toBe(200);
      expect(await t.poll()).toHaveLength(1);
    } finally {
      await t.app.close();
    }
  });

  it("10, 11: emergency stop wins over an approval; an action already running is waited for and reported as it really ended", async () => {
    const t = await harness();
    try {
      await t.level("pc:apps:manage", 3);
      // approved but not yet taken: the stop cancels it and the PC never gets it
      const queued = await t.job("Close Paint", [[CLOSE()]]);
      expect((await t.decide(queued, await t.waiting(queued))).status).toBe(200);
      expect((await t.req("POST", "/jarvis/companion/stop", t.pc.headers, {})).status).toBe(200);
      expect(await t.poll()).toEqual([]);
      expect((await t.view(queued)).job.state).toBe("CANCELLED");

      // already started on the PC when the owner stops everything: not called interrupted; its real outcome is kept
      const running = await t.job("Close Paint", [[CLOSE()], "Closed."]);
      expect((await t.decide(running, await t.waiting(running))).status).toBe(200);
      const [c] = await t.poll();
      await t.onPc(`/${c!.id}/ack`, { attempt: c!.attempt });
      expect((await t.onPc(`/${c!.id}/start`, { attempt: c!.attempt })).body.state).toBe("executing");
      expect((await t.owned("POST", "/stop")).status).toBe(200);
      expect((await t.onPc(`/${c!.id}/result`, { ok: true, result: { closed: true, pid: 4242, app: "mspaint", exited: true } })).status).toBe(200);
      const v = await t.view(running);
      expect(v.steps[0]).toMatchObject({ status: "succeeded" });
      expect(v.job.state).toBe("CANCELLED");
      expect(v.job.outcome).toMatch(/already|ran|finished|closed/i);
      expect(v.job.outcome).not.toMatch(/interrupted/i);
    } finally {
      await t.app.close();
    }
  });

  it("12: a stale approval can not authorize a newly queued command: the same action again asks again, and the old decision is spent", async () => {
    const t = await harness();
    try {
      await t.level("pc:apps:manage", 3);
      const first = await t.job("Close Paint", [[CLOSE()], [CLOSE()], "Done."]);
      const s1 = await t.waiting(first);
      expect((await t.decide(first, s1)).status).toBe(200);
      const [c] = await t.poll();
      await t.onPc(`/${c!.id}/ack`, { attempt: c!.attempt });
      await t.onPc(`/${c!.id}/start`, { attempt: c!.attempt });
      await t.onPc(`/${c!.id}/result`, { ok: true, result: { closed: true, pid: 4242, app: "mspaint", exited: true } });
      // the model asks for the very same close again: a new step that waits for its own approval
      const v = await t.view(first);
      expect(v.steps.map((s) => s.status)).toEqual(["succeeded", "awaiting_approval"]);
      expect(v.steps[1]!.inputDigest).toBe(s1.inputDigest); // same action, same digest...
      expect((await t.decide(first, s1)).status).toBe(409); // ...but the old approval is spent
      expect(t.commands.rows).toHaveLength(1);
      expect(await t.poll()).toEqual([]);
    } finally {
      await t.app.close();
    }
  });
});
