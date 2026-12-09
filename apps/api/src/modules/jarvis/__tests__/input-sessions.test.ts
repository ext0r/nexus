/**
 * D6 keyboard and mouse sessions, server side: the real routes, runner, permission engine, command queue and session
 * service (in-memory stores; the model is scripted and the PC is played through the signed companion routes).
 */
import { bindKey, newMachineKey, signed } from "../../../test/companion-signer.js";
import * as OTPAuth from "otpauth";
import { describe, expect, it } from "vitest";
import { buildApp } from "../../../app.js";
import { loadConfig } from "../../../config/env.js";
import { InMemoryAuthRepository } from "../../../test/in-memory-auth-repository.js";
import { InMemoryDeviceCommandStore } from "../../../test/in-memory-device-commands.js";
import { InMemoryInputSessionStore } from "../../../test/in-memory-input-sessions.js";
import { InMemoryJarvisRepository } from "../../../test/in-memory-jarvis-repository.js";
import { InMemoryJobRepository, InMemoryPermissionStore } from "../../../test/in-memory-jarvis-jobs.js";
import { InMemoryNotificationRepository } from "../../../test/in-memory-notification-repository.js";
import { CompanionSocketHub } from "../companion-socket.js";
import { checkInputAction, companionDeviceResolver, deviceTools } from "../device-tools.js";
import type { CompletionRequest, CompletionResult, ModelGateway, ToolCall } from "../gateway.js";
import { InputSessions } from "../input-sessions.js";
import { JobRunner } from "../jobs.js";
import { PermissionEngine } from "../permissions.js";
import { ToolRegistry } from "../tools.js";

const config = loadConfig({
  NODE_ENV: "test", LOG_LEVEL: "silent", DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x",
  JWT_ACCESS_SECRET: "test-access-secret-minimum-32-characters-long", JWT_REFRESH_SECRET: "test-refresh-secret-minimum-32-characters-long",
  NEXUS_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", API_PUBLIC_URL: "https://nexus.example.com", JARVIS_COMPANION_ENABLED: "true"
});
const call = (name: string, args: Record<string, unknown> = {}): ToolCall => ({ id: `c_${name}_${Math.random().toString(36).slice(2, 7)}`, type: "function", function: { name, arguments: JSON.stringify(args) } });
const SESSION = (o: Record<string, unknown> = {}) =>
  call("pc_control_session", { purpose: "Type a test line into the Nexus test window", minutes: 5, keyboard: true, mouse: true, window_pid: 4321, window_title: "Nexus input test", ...o });
const TYPE = (text = "hello from Jarvis") => call("pc_input", { action: "type", text });
const CLICK = () => call("pc_input", { action: "click", x: 40, y: 30 });

class Scripted implements ModelGateway {
  configured = true;
  turns: Array<ToolCall[] | string> = [];
  async complete(_req: CompletionRequest): Promise<CompletionResult> {
    const t = this.turns.shift() ?? "Done.";
    const attempts = [{ model: "anthropic:claude-haiku-5-5", ok: true, latencyMs: 1 }];
    return typeof t === "string" ? { model: "anthropic:claude-haiku-5-5", message: { content: t }, attempts } : { model: "anthropic:claude-haiku-5-5", message: { content: null, tool_calls: t }, attempts };
  }
}

async function harness() {
  const registry = new ToolRegistry(deviceTools());
  const jobs = new InMemoryJobRepository();
  const commands = new InMemoryDeviceCommandStore();
  const sessionStore = new InMemoryInputSessionStore();
  const gateway = new Scripted();
  const authRepo = new InMemoryAuthRepository();
  const permissions = new InMemoryPermissionStore();
  const hub = new CompanionSocketHub();
  const pushed: Array<Record<string, unknown>> = [];
  const notify = hub.notifyUser.bind(hub);
  hub.notifyUser = (u, m) => { pushed.push(m); notify(u, m); };
  const workerSessions = new InputSessions(sessionStore, { audit: (e) => jobs.audit(e), publish: (u, t, p) => hub.onJarvisEvent(u, t, p) });
  const runner = new JobRunner({ repo: jobs, gateway, tools: registry, permissions: new PermissionEngine(permissions), modelLog: new InMemoryJarvisRepository(), commands, companionDevice: companionDeviceResolver(authRepo), inputSessions: workerSessions });
  const app = await buildApp({
    config, authRepo, notificationRepo: new InMemoryNotificationRepository(), jarvisRepo: new InMemoryJarvisRepository(), jarvisGateway: gateway, jarvisJobs: jobs,
    jarvisPermissions: permissions, jarvisTools: registry, jarvisCommands: commands, jarvisInputSessions: sessionStore, companionHub: hub,
    enqueueJarvisJob: async (id) => runner.advance(id),
    healthChecker: { async checkDatabase() { return "ok"; }, async checkRedis() { return "ok"; } }
  });
  const boot = (await app.inject({ method: "POST", url: "/api/v1/auth/bootstrap", payload: { username: "xtor", displayName: "XTor", password: "StrongNexusPassword!2026" } })).json<{ totp: { otpauthUri: string } }>();
  const code = (offset: number) => OTPAuth.URI.parse(boot.totp.otpauthUri).generate({ timestamp: Date.now() + offset * 30_000 });
  const login = (await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: "xtor", password: "StrongNexusPassword!2026" } })).json<{ accessToken: string }>();
  const owner = { authorization: `Bearer ${login.accessToken}` };
  const req = async (method: "GET" | "POST" | "PUT" | "DELETE", url: string, headers: Record<string, string>, payload?: object) => {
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
  const onPc = (url: string, payload?: object, as = pc.headers) => req("POST", `/jarvis/companion${url}`, as, payload ?? {});
  const level = async (scope: string, l: number) => expect((await owned("PUT", `/permissions/${scope}`, { level: l })).status).toBe(200);
  const job = async (objective: string, turns: Array<ToolCall[] | string>) => {
    gateway.turns.push(...turns);
    return (await owned("POST", "/jobs", { objective })).body.job.id as string;
  };
  const view = async (id: string) => (await owned("GET", `/jobs/${id}`)).body as { job: Record<string, any>; steps: Array<Record<string, any>> };
  const waiting = async (id: string) => (await view(id)).steps.find((s) => s.status === "awaiting_approval")!;
  const decide = async (id: string, approve = true) => {
    const step = await waiting(id);
    return owned("POST", `/jobs/${id}/approve`, { stepId: step.id, approve, inputDigest: step.inputDigest });
  };
  const poll = async (as = pc.headers) => (await onPc("/commands/poll", {}, as)).body.commands as Array<{ id: string; kind: string; attempt: number; input: Record<string, any> }>;
  /** the PC runs one delivery: ack, start, result; returns the start reply */
  const run = async (c: { id: string; attempt: number }, result: Record<string, unknown>, ok = true) => {
    await onPc(`/commands/${c.id}/ack`, { attempt: c.attempt });
    const start = await onPc(`/commands/${c.id}/start`, { attempt: c.attempt });
    if (start.status === 200) await onPc(`/commands/${c.id}/result`, ok ? { ok: true, result } : { ok: false, error: String(result.error ?? "failed") });
    return start;
  };
  /** approve and start a session; returns its id */
  const started = async (id: string) => {
    expect((await decide(id)).status).toBe(200);
    const c = (await poll()).find((k) => k.kind === "pc_control_session"); // earlier Jobs' leftover actions are left alone
    expect(c).toBeDefined();
    await run(c!, { started: true, sessionId: c!.input.session });
    return c!.input.session as string;
  };
  const advance = (id: string) => runner.advance(id);
  return { advance, app, jobs, commands, sessionStore, authRepo, owner, owned, onPc, level, job, view, waiting, decide, poll, run, started, pushed, enroll, pc, req, workerSessions };
}

describe("D6 keyboard and mouse sessions (server)", () => {
  it("is off by default, asks the owner for every session, and a rejected session never reaches the PC", async () => {
    const t = await harness();
    try {
      const off = await t.job("Type into the test window", [[SESSION()], "Not allowed."]);
      expect((await t.view(off)).steps[0]).toMatchObject({ status: "denied", error: expect.stringContaining("pc:input is off") });

      await t.level("pc:input", 4); // even at full trust: every session waits for the owner
      const id = await t.job("Type into the test window", [[SESSION()], "You declined."]);
      const step = await t.waiting(id);
      expect(step.input).toMatchObject({ purpose: expect.any(String), minutes: 5, keyboard: true, mouse: true, window_title: "Nexus input test", deviceName: "PC desk-pc-0001" });
      expect((await t.decide(id, false)).status).toBe(200);
      expect(t.commands.rows).toHaveLength(0);
      expect(t.sessionStore.rows).toHaveLength(0);

      const over = await t.job("Too long", [[SESSION({ minutes: 6 })], "?"]);
      expect((await t.view(over)).steps[0]).toMatchObject({ status: "failed", error: expect.stringContaining("minutes is out of range") });
      const none = await t.job("Nothing", [[SESSION({ keyboard: false, mouse: false })], "?"]);
      expect((await t.view(none)).steps[0]).toMatchObject({ status: "failed", error: expect.stringContaining("keyboard, mouse or both") });
    } finally {
      await t.app.close();
    }
  });

  it("runs approved actions inside the session without asking again, never audits the typed text, and ends with the Job", async () => {
    const t = await harness();
    try {
      await t.level("pc:input", 3);
      const id = await t.job("Type into the test window", [[SESSION()], [TYPE("secret-ish words")], [CLICK()], "Typed and clicked."]);
      const sessionId = await t.started(id);
      const s = await t.sessionStore.get(sessionId);
      expect(s).toMatchObject({ state: "active", capabilities: ["keyboard", "mouse"], window: { pid: 4321, title: "Nexus input test" }, minutes: 5 });
      expect(s!.expiresAt!.getTime() - s!.startedAt!.getTime()).toBe(5 * 60_000);

      const [typing] = await t.poll();
      expect(typing).toMatchObject({ kind: "pc_input", input: { action: "type", text: "secret-ish words", session: sessionId } });
      expect(typing!.input).not.toHaveProperty("device");
      await t.run(typing!, { done: true });
      const [click] = await t.poll();
      await t.run(click!, { done: true });

      const v = await t.view(id);
      expect(v.job.state).toBe("COMPLETED");
      expect(v.steps.map((x) => x.status)).toEqual(["succeeded", "succeeded", "succeeded"]);
      expect(t.jobs.auditLog.filter((e) => e.event === "approved")).toHaveLength(1); // the session, not each action
      const typed = t.jobs.auditLog.find((e) => e.event === "input_action" && e.detail.action === "type")!;
      expect(typed.detail).toMatchObject({ textLength: 16, textDigest: expect.any(String) });
      expect(JSON.stringify(t.jobs.auditLog)).not.toContain("secret-ish");
      const ended = await t.sessionStore.get(sessionId);
      expect(ended).toMatchObject({ state: "ended", endReason: "job_finished", actions: 2, failedActions: 0 });
      expect(t.pushed).toContainEqual({ type: "input_session_end", sessionId, reason: "job_finished" });
      expect(t.jobs.auditLog.map((e) => e.event)).toEqual(expect.arrayContaining(["input_session_approved", "input_session_started", "input_session_ended"]));
    } finally {
      await t.app.close();
    }
  });

  it("refuses input without a session, outside its capabilities, and malformed actions; one session per PC", async () => {
    const t = await harness();
    try {
      await t.level("pc:input", 3);
      const bare = await t.job("Type", [[TYPE()], "No session."]);
      expect((await t.view(bare)).steps[0]).toMatchObject({ status: "failed", error: expect.stringContaining("No active control session") });

      // the Job keeps its session open while its click waits for the PC
      const mouseOnly = await t.job("Click only", [[SESSION({ keyboard: false })], [TYPE()], [CLICK()]]);
      await t.started(mouseOnly);
      expect((await t.view(mouseOnly)).steps[1]).toMatchObject({ status: "failed", error: expect.stringContaining("does not include keyboard") });
      expect((await t.view(mouseOnly)).steps[2]).toMatchObject({ status: "dispatched" });

      const second = await t.job("Another", [[SESSION()], "?"]);
      expect((await t.view(second)).steps[0]).toMatchObject({ status: "failed", error: expect.stringContaining("already open on this PC") });

      expect(checkInputAction({ action: "type", text: "x", x: 1 })).toMatch(/does not take/);
      expect(checkInputAction({ action: "click", x: 1 })).toMatch(/needs x and y/);
      expect(checkInputAction({ action: "key", key: "a" })).toMatch(/only with ctrl/);
      expect(checkInputAction({ action: "key", key: "escape", ctrl: true })).toMatch(/not allowed/);
      expect(checkInputAction({ action: "scroll", x: 1, y: 1, amount: 0 })).toMatch(/non-zero/);
      expect(checkInputAction({ action: "key", key: "a", ctrl: true })).toBeNull();
      const ctl = await t.job("Control chars", [[call("pc_input", { action: "type", text: "a\u0007b" })], "?"]);
      expect((await t.view(ctl)).steps[0]).toMatchObject({ status: "failed", error: expect.stringContaining("not allowed") });
      const win = await t.job("Win key", [[call("pc_input", { action: "key", key: "win" })], "?"]);
      expect((await t.view(win)).steps[0]).toMatchObject({ status: "failed", error: expect.stringContaining("must be one of") });
    } finally {
      await t.app.close();
    }
  });

  it("emergency stop ends the session at once, tells the PC, and a queued action is never started", async () => {
    const t = await harness();
    try {
      await t.level("pc:input", 3);
      const id = await t.job("Type", [[SESSION()], [TYPE()], "?"]);
      const sessionId = await t.started(id);
      const [typing] = await t.poll(); // delivered, not started yet
      expect((await t.owned("POST", "/stop")).status).toBe(200);
      expect(await t.sessionStore.get(sessionId)).toMatchObject({ state: "ended", endReason: "emergency_stop" });
      expect(t.pushed).toContainEqual({ type: "input_session_end", sessionId, reason: "emergency_stop" });
      await t.onPc(`/commands/${typing!.id}/ack`, { attempt: typing!.attempt });
      expect((await t.onPc(`/commands/${typing!.id}/start`, { attempt: typing!.attempt })).status).toBe(409);
      expect((await t.view(id)).job.state).toBe("CANCELLED");
    } finally {
      await t.app.close();
    }
  });

  it("each end condition closes the session: PC report, permission revoked, switch off, PC revoked, expiry, never started", async () => {
    const t = await harness();
    try {
      await t.level("pc:input", 3);
      // the PC saw the owner move the mouse
      const a = await t.job("A", [[SESSION()], [TYPE()], "Stopped."]);
      const sa = await t.started(a);
      const [queued] = await t.poll(); // the next action was already queued when the owner took over
      expect((await t.onPc(`/input-sessions/${sa}/end`, { reason: "owner_input" })).body).toMatchObject({ state: "ended", endReason: "owner_input" });
      expect((await t.run(queued!, { done: true })).status).toBe(409);
      expect((await t.view(a)).steps[1]).toMatchObject({ status: "failed", error: expect.stringContaining("ended (owner_input)") });
      expect((await t.onPc(`/input-sessions/${sa}/end`, { reason: "made_up" })).status).toBe(400);

      // the owner switches keyboard and mouse off
      const b = await t.job("B", [[SESSION()], [CLICK()]]);
      const sb = await t.started(b);
      await t.level("pc:input", 0);
      expect(await t.sessionStore.get(sb)).toMatchObject({ state: "ended", endReason: "permission_revoked" });
      await t.level("pc:input", 3);

      // the owner's runtime switch
      const c = await t.job("C", [[SESSION()], [CLICK()]]);
      const sc = await t.started(c);
      expect((await t.owned("PUT", "/companion/switch", { disabled: true })).status).toBe(200);
      await new Promise((r) => setTimeout(r, 10));
      expect(await t.sessionStore.get(sc)).toMatchObject({ state: "ended", endReason: "control_disabled" });
      expect((await t.owned("PUT", "/companion/switch", { disabled: false })).status).toBe(200);

      // time runs out: the next action is refused and the session ends as expired
      const d = await t.job("D", [[SESSION({ minutes: 1 })], [CLICK()]]);
      const sd = await t.started(d);
      t.sessionStore.rows.find((r) => r.id === sd)!.expiresAt = new Date(Date.now() - 1);
      expect(await t.workerSessions.sweep()).toContain(d);
      expect(await t.sessionStore.get(sd)).toMatchObject({ state: "ended", endReason: "expired" });

      // approved but the PC never started it
      const e = await t.job("E", [[SESSION()], "?"]);
      expect((await t.decide(e)).status).toBe(200);
      const se = t.sessionStore.rows.find((r) => r.jobId === e)!;
      se.createdAt = new Date(Date.now() - 3 * 60_000);
      await t.workerSessions.sweep();
      expect(await t.sessionStore.get(se.id)).toMatchObject({ state: "ended", endReason: "never_started" });
      const [late] = await t.poll();
      expect((await t.run(late!, { started: true })).status).toBe(409); // its start is refused

      // the PC's credential is revoked in the Security Center
      const f = await t.job("F", [[SESSION()], [CLICK()]]);
      const sf = await t.started(f);
      expect((await t.app.inject({ method: "DELETE", url: `/api/v1/security/devices/${t.pc.rowId}`, headers: t.owner })).statusCode).toBeLessThan(300);
      await new Promise((r) => setTimeout(r, 10));
      expect(await t.sessionStore.get(sf)).toMatchObject({ state: "ended", endReason: "companion_revoked" });
    } finally {
      await t.app.close();
    }
  });

  it("never replays input: a lapsed delivery or a reconnect expires it instead of sending it again; another PC can not use the session", async () => {
    const t = await harness();
    try {
      await t.level("pc:input", 3);
      const id = await t.job("Type", [[SESSION()], [TYPE()], [TYPE("again")], "?"]);
      await t.started(id);
      const [first] = await t.poll();
      t.commands.rows.find((r) => r.id === first!.id)!.leaseExpiresAt = new Date(Date.now() - 1); // the PC went quiet before starting it
      for (const j of await t.commands.sweep(new Date())) await t.advance(j);
      expect(t.commands.rows.find((r) => r.id === first!.id)!.state).toBe("expired");
      const again = await t.poll();
      expect(again.map((c) => c.id)).not.toContain(first!.id);

      const v = await t.view(id);
      expect(v.steps[1]).toMatchObject({ status: "failed", error: expect.stringContaining("did not run") });
      const second = again.find((c) => c.input.text === "again");
      await t.onPc(`/commands/${second!.id}/ack`, { attempt: second!.attempt });
      const rec = await t.onPc(`/commands/${second!.id}/reconcile`, { attempt: second!.attempt, journal: "received", ok: false });
      expect(rec.body.state).toBe("expired");

      const other = await t.enroll("other-pc-0002", 1);
      expect(await t.poll(other.headers)).toEqual([]);
      const s = t.sessionStore.rows[0]!;
      expect((await t.onPc(`/input-sessions/${s.id}/end`, { reason: "owner_input" }, other.headers)).status).toBe(404);
    } finally {
      await t.app.close();
    }
  });
});
