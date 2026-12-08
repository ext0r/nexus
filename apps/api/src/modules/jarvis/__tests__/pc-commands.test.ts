/**
 * D5 named PC commands, server side (mocked model; the PC is played by these tests through the real companion routes).
 * The PC side, and real runs on a desktop, are in the tray tests.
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
import { acceptsFreeformCommand, ToolRegistry, validateArgs } from "../tools.js";

const config = loadConfig({
  NODE_ENV: "test", LOG_LEVEL: "silent", DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x",
  JWT_ACCESS_SECRET: "test-access-secret-minimum-32-characters-long", JWT_REFRESH_SECRET: "test-refresh-secret-minimum-32-characters-long",
  NEXUS_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", API_PUBLIC_URL: "https://nexus.example.com", JARVIS_COMPANION_ENABLED: "true"
});
const call = (name: string, args: Record<string, unknown> = {}): ToolCall => ({ id: `c_${name}_${Math.random().toString(36).slice(2, 7)}`, type: "function", function: { name, arguments: JSON.stringify(args) } });

class Scripted implements ModelGateway {
  configured = true;
  requests: CompletionRequest[] = [];
  turns: Array<ToolCall[] | string> = [];
  async complete(req: CompletionRequest): Promise<CompletionResult> {
    this.requests.push(structuredClone(req));
    const t = this.turns.shift() ?? "Done.";
    const attempts = [{ model: "anthropic:claude-haiku-5-5", ok: true, latencyMs: 1 }];
    return typeof t === "string" ? { model: "anthropic:claude-haiku-5-5", message: { content: t }, attempts } : { model: "anthropic:claude-haiku-5-5", message: { content: null, tool_calls: t }, attempts };
  }
}

const D5_READS = ["pc_list_running_apps", "pc_get_active_window", "pc_list_open_windows", "pc_get_system_info", "pc_get_cpu_usage", "pc_get_memory_usage", "pc_get_network_status", "pc_get_uptime"];

async function harness() {
  const registry = new ToolRegistry(deviceTools());
  const jobs = new InMemoryJobRepository();
  const commands = new InMemoryDeviceCommandStore();
  const gateway = new Scripted();
  const authRepo = new InMemoryAuthRepository();
  const chats = new InMemoryJarvisRepository();
  const permissions = new InMemoryPermissionStore(); // one store: what the owner sets through the API is what the runner reads
  const runner = new JobRunner({ repo: jobs, gateway, tools: registry, permissions: new PermissionEngine(permissions), modelLog: chats, commands, companionDevice: companionDeviceResolver(authRepo) });
  const app = await buildApp({
    config, authRepo, notificationRepo: new InMemoryNotificationRepository(), jarvisRepo: chats, jarvisGateway: gateway, jarvisJobs: jobs,
    jarvisPermissions: permissions, jarvisTools: registry, jarvisCommands: commands, enqueueJarvisJob: (id) => runner.advance(id),
    healthChecker: { async checkDatabase() { return "ok"; }, async checkRedis() { return "ok"; } }
  });
  const boot = (await app.inject({ method: "POST", url: "/api/v1/auth/bootstrap", payload: { username: "xtor", displayName: "XTor", password: "StrongNexusPassword!2026" } })).json<{ totp: { otpauthUri: string } }>();
  const code = (offset: number) => OTPAuth.URI.parse(boot.totp.otpauthUri).generate({ timestamp: Date.now() + offset * 30_000 });
  const login = (await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: "xtor", password: "StrongNexusPassword!2026" } })).json<{ accessToken: string }>();
  const owner = { authorization: `Bearer ${login.accessToken}` };
  const req = async (method: "GET" | "POST" | "PUT", url: string, headers: Record<string, string>, payload?: object) => {
    const r = await app.inject(signed(method, `/api/v1/jarvis${url}`, headers, payload));
    return { status: r.statusCode, body: r.json<Record<string, any>>() };
  };
  expect((await app.inject({ method: "POST", url: "/api/v1/auth/2fa/enable", headers: owner, payload: { code: code(-1) } })).statusCode).toBe(200);
  const key = newMachineKey();
  const enrolled = await req("POST", "/companion/enroll", owner, { code: code(0), deviceId: "desk-pc-0001", name: "Desk PC", publicKey: key.publicKey });
  bindKey("desk-pc-0001", key.privateKey);
  const pc = { authorization: `Bearer ${enrolled.body.token}`, "x-nexus-device-id": "desk-pc-0001" };
  const owned = (method: "GET" | "POST" | "PUT", url: string, payload?: object) => req(method, url, owner, payload);
  const onPc = (url: string, payload?: object) => req("POST", `/companion/commands${url}`, pc, payload ?? {});
  const level = async (scope: string, l: number) => expect((await owned("PUT", `/permissions/${scope}`, { level: l })).status).toBe(200);
  const job = async (objective: string, turns: Array<ToolCall[] | string>) => {
    gateway.turns.push(...turns);
    return (await owned("POST", "/jobs", { objective })).body.job.id as string;
  };
  const view = async (id: string) => (await owned("GET", `/jobs/${id}`)).body as { job: Record<string, any>; steps: Array<Record<string, any>> };
  const approve = async (id: string) => {
    const step = (await view(id)).steps.find((s) => s.status === "awaiting_approval")!;
    expect((await owned("POST", `/jobs/${id}/approve`, { stepId: step.id, approve: true, inputDigest: step.inputDigest })).status).toBe(200);
    return step;
  };
  /** the PC: poll, ack, start, report */
  const run = async (ok: boolean, resultOrError: unknown) => {
    const c = (await onPc("/poll")).body.commands[0] as { id: string; kind: string; input: Record<string, unknown>; attempt: number };
    expect((await onPc(`/${c.id}/ack`, { attempt: c.attempt })).status).toBe(200);
    expect((await onPc(`/${c.id}/start`, { attempt: c.attempt })).body.state).toBe("executing");
    expect((await onPc(`/${c.id}/result`, ok ? { ok, result: resultOrError } : { ok, error: resultOrError })).status).toBe(200);
    return c;
  };
  return { app, commands, gateway, owned, onPc, level, job, view, approve, run };
}

describe("D5 named PC commands (server)", () => {
  it("every tool is registered with a strict schema, a scope and no free-form command slot", () => {
    const tools = new ToolRegistry(deviceTools()).list();
    for (const id of [...D5_READS, "pc_check_app_running", "pc_close_app", "pc_get_media_status", "pc_media_play_pause", "pc_media_next", "pc_media_previous", "pc_disk_usage", "pc_open_app"]) {
      const t = tools.find((x) => x.id === id)!;
      expect(t, id).toBeDefined();
      expect(t.device).toBe(true);
      expect(acceptsFreeformCommand(t.parameters)).toBe(false);
    }
    expect(tools.find((t) => t.id === "pc_close_app")).toMatchObject({ scope: "pc:apps:manage", sideEffect: true, alwaysAsk: true });
    for (const id of ["pc_media_play_pause", "pc_media_next", "pc_media_previous", "pc_get_media_status"]) expect(tools.find((t) => t.id === id)!.scope).toBe("pc:media:control");
    for (const id of D5_READS) expect(tools.find((t) => t.id === id)).toMatchObject({ scope: "pc:read", sideEffect: false });
  });

  it("21: the new scopes are off by default; a read, a close and a media control are refused without reaching the PC", async () => {
    const t = await harness();
    try {
      const perms = (await t.owned("GET", "/permissions")).body.permissions as Array<{ scope: string; level: number; isDefault: boolean }>;
      for (const scope of ["pc:read", "pc:apps:manage", "pc:media:control"]) expect(perms.find((p) => p.scope === scope)).toMatchObject({ level: 0, isDefault: true });
      expect(perms.find((p) => p.scope === "pc:control")).toMatchObject({ level: 3 }); // opening an app: unchanged
      for (const tool of ["pc_list_running_apps", "pc_close_app", "pc_media_play_pause"]) {
        const args = tool === "pc_close_app" ? { pid: 4242, app: "mspaint" } : {};
        const id = await t.job(`Try ${tool}`, [[call(tool, args)], "I am not allowed to."]);
        const v = await t.view(id);
        expect(v.steps[0], tool).toMatchObject({ status: "denied", error: expect.stringContaining("off until the owner switches it on") });
        expect(v.job.state).toBe("COMPLETED");
      }
      expect(t.commands.rows).toHaveLength(0);
    } finally {
      await t.app.close();
    }
  });

  it("11-16: once pc:read is on, reads run without approval through the queue and their result reaches the model", async () => {
    const t = await harness();
    try {
      await t.level("pc:read", 1);
      for (const tool of D5_READS) {
        const id = await t.job(`Read ${tool}`, [[call(tool)], "Reported."]);
        expect((await t.view(id)).job.state).toBe("AWAITING_DEVICE");
        const c = await t.run(true, { marker: `result-of-${tool}` });
        expect(c).toMatchObject({ kind: tool, input: {} });
        const v = await t.view(id);
        expect(v.steps[0]).toMatchObject({ status: "succeeded", toolId: tool });
        expect(JSON.stringify(t.gateway.requests.at(-1)!.messages.at(-1))).toContain(`result-of-${tool}`);
      }
      const id = await t.job("Is Paint running?", [[call("pc_check_app_running", { app: "mspaint" })], "Yes."]);
      expect((await t.run(true, { app: "mspaint", running: true, pids: [4242] })).input).toEqual({ app: "mspaint" });
      expect((await t.view(id)).job.state).toBe("COMPLETED");
    } finally {
      await t.app.close();
    }
  });

  it("22: revoking pc:read blocks the very next read", async () => {
    const t = await harness();
    try {
      await t.level("pc:read", 1);
      await t.job("CPU?", [[call("pc_get_cpu_usage")], "12%."]);
      await t.run(true, { percent: 12 });
      await t.level("pc:read", 0);
      const id = await t.job("CPU again?", [[call("pc_get_cpu_usage")], "Not allowed."]);
      expect((await t.view(id)).steps[0]).toMatchObject({ status: "denied", error: expect.stringContaining("revoked pc:read") });
      expect(t.commands.rows).toHaveLength(1);
    } finally {
      await t.app.close();
    }
  });

  it("7, 24: closing an app asks every time, even at level 4; approved, the PC's confirmation completes it", async () => {
    const t = await harness();
    try {
      await t.level("pc:apps:manage", 4);
      const id = await t.job("Close Paint", [[call("pc_close_app", { pid: 4242, app: "mspaint" })], "Paint is closed."]);
      expect((await t.view(id)).job.state).toBe("AWAITING_APPROVAL");
      expect(t.commands.rows).toHaveLength(0); // nothing reaches the PC before the owner decides
      const step = await t.approve(id);
      expect(step.tool).toMatchObject({ scope: "pc:apps:manage", reversible: expect.stringContaining("open the app again") });
      expect(step.input).toMatchObject({ pid: 4242, app: "mspaint", deviceName: "Desk PC" });
      const c = await t.run(true, { closed: true, pid: 4242, app: "mspaint" });
      expect(c.input).toEqual({ pid: 4242, app: "mspaint" });
      const v = await t.view(id);
      expect(v.steps[0]).toMatchObject({ status: "succeeded", verified: true });
      expect(v.job).toMatchObject({ state: "COMPLETED", outcome: "Paint is closed." });
    } finally {
      await t.app.close();
    }
  });

  it("7: an app that does not close is reported as such, and the Job does not claim it closed", async () => {
    const t = await harness();
    try {
      await t.level("pc:apps:manage", 3);
      const id = await t.job("Close Paint", [[call("pc_close_app", { pid: 4242, app: "mspaint" })], "I couldn't close Paint because it did not respond."]);
      await t.approve(id);
      await t.run(false, "mspaint (process 4242) did not close within 8 seconds; it may be asking to save. Nothing was forced.");
      const v = await t.view(id);
      expect(v.steps[0]).toMatchObject({ status: "failed", error: expect.stringContaining("Nothing was forced") });
      expect(JSON.stringify(t.gateway.requests.at(-1)!.messages.at(-1))).toContain("did not close");
      expect(v.job.outcome).toContain("couldn't close Paint");
    } finally {
      await t.app.close();
    }
  });

  it("8-10, 26: malformed and malicious arguments are refused on the server and never queued", async () => {
    const tools = new ToolRegistry(deviceTools());
    const close = tools.get("pc_close_app")!.parameters;
    const check = tools.get("pc_check_app_running")!.parameters;
    expect(validateArgs(close, { pid: 4242, app: "mspaint" })).toBeNull();
    expect(validateArgs(check, { app: "Spotify" })).toBeNull();
    const badClose = [
      { pid: 4242, app: "C:\\Windows\\System32\\cmd.exe" }, { pid: 4242, app: "mspaint.exe /f" }, { pid: 4242, app: "a&&b" }, { pid: 4242, app: "../evil" },
      { pid: 4242, app: "notepad; taskkill /f /im lsass.exe" }, { pid: 4242, app: "" }, { pid: 4242, app: "x".repeat(65) }, { pid: 4242, app: " lead" },
      { pid: 0, app: "mspaint" }, { pid: -1, app: "mspaint" }, { pid: 2147483648, app: "mspaint" }, { pid: 1.5, app: "mspaint" }, { pid: "4242", app: "mspaint" },
      { pid: 4242 }, { app: "mspaint" }, { pid: 4242, app: "mspaint", force: true }, { pid: 4242, app: "mspaint", args: "/c whoami" }
    ];
    for (const a of badClose) expect(validateArgs(close, a), JSON.stringify(a)).not.toBeNull();
    for (const a of [{ app: "cmd /c dir" }, { app: "*" }, { app: "x|y" }, { app: "\u202Eexe" }, {}]) expect(validateArgs(check, a), JSON.stringify(a)).not.toBeNull();
    for (const id of ["pc_get_cpu_usage", "pc_media_next"]) expect(validateArgs(tools.get(id)!.parameters, { anything: 1 })).toContain("unexpected field");

    const t = await harness();
    try {
      await t.level("pc:apps:manage", 4);
      const id = await t.job("Kill lsass", [[call("pc_close_app", { pid: 4242, app: "lsass.exe; shutdown /s" })], "I could not."]);
      expect((await t.view(id)).steps[0]).toMatchObject({ status: "failed", error: expect.stringContaining("not allowed") });
      expect(t.commands.rows).toHaveLength(0);
    } finally {
      await t.app.close();
    }
  });

  it("17-20: media controls need pc:media:control; status is a read, a control asks and is confirmed by the PC", async () => {
    const t = await harness();
    try {
      await t.level("pc:media:control", 3);
      const s = await t.job("What's playing?", [[call("pc_get_media_status")], "Nothing is playing."]);
      await t.run(true, { playing: false, session: null });
      expect((await t.view(s)).job.state).toBe("COMPLETED");
      for (const tool of ["pc_media_play_pause", "pc_media_next", "pc_media_previous"]) {
        const id = await t.job(tool, [[call(tool)], "Done."]);
        expect((await t.view(id)).job.state).toBe("AWAITING_APPROVAL");
        await t.approve(id);
        await t.run(true, { done: true, status: "Playing" });
        expect((await t.view(id)).steps[0]).toMatchObject({ status: "succeeded", verified: true });
      }
      const none = await t.job("Next", [[call("pc_media_next")], "Nothing is playing, so I could not skip."]);
      await t.approve(none);
      await t.run(false, "Nothing is playing: there is no media session on this PC.");
      expect((await t.view(none)).steps[0]).toMatchObject({ status: "failed", error: expect.stringContaining("no media session") });
    } finally {
      await t.app.close();
    }
  });

  it("29: a close that started but never reported is uncertain, never replayed", async () => {
    const t = await harness();
    try {
      await t.level("pc:apps:manage", 3);
      const id = await t.job("Close Paint", [[call("pc_close_app", { pid: 4242, app: "mspaint" })], "?"]);
      await t.approve(id);
      const c = (await t.onPc("/poll")).body.commands[0] as { id: string; attempt: number };
      await t.onPc(`/${c.id}/ack`, { attempt: c.attempt });
      await t.onPc(`/${c.id}/start`, { attempt: c.attempt });
      // the PC's journal says it started and has no outcome
      expect((await t.onPc(`/${c.id}/reconcile`, { attempt: c.attempt, journal: "started", ok: false })).body.state).toBe("uncertain");
      const v = await t.view(id);
      expect(v.steps[0]!.status).toBe("uncertain");
      expect(v.job.state).toBe("AWAITING_INPUT");
      expect((await t.onPc("/poll")).body.commands).toEqual([]);
    } finally {
      await t.app.close();
    }
  });
});
