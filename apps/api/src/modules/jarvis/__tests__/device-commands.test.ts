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
import { narrowTools } from "../skills.js";
import { ToolRegistry, validateArgs } from "../tools.js";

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
    const attempts = [{ model: "openrouter:m", ok: true, latencyMs: 1 }];
    return typeof t === "string" ? { model: "openrouter:m", message: { content: t }, attempts } : { model: "openrouter:m", message: { content: null, tool_calls: t }, attempts };
  }
}

async function harness(opts: { enroll?: boolean } = {}) {
  const registry = new ToolRegistry(deviceTools());
  const jobs = new InMemoryJobRepository();
  const commands = new InMemoryDeviceCommandStore();
  const gateway = new Scripted();
  const authRepo = new InMemoryAuthRepository();
  const chats = new InMemoryJarvisRepository();
  const runner = new JobRunner({
    repo: jobs, gateway, tools: registry, permissions: new PermissionEngine(new InMemoryPermissionStore({ "pc:read": 1 })) /* D5: pc:read is off until the owner switches it on */, modelLog: chats,
    commands, companionDevice: companionDeviceResolver(authRepo)
  });
  const app = await buildApp({
    config, authRepo, notificationRepo: new InMemoryNotificationRepository(), jarvisRepo: chats, jarvisGateway: gateway, jarvisJobs: jobs,
    jarvisPermissions: new InMemoryPermissionStore(), jarvisTools: registry, jarvisCommands: commands, enqueueJarvisJob: (id) => runner.advance(id),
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
  const enroll = async (deviceId: string, offset: number) => {
    const key = newMachineKey();
    const r = await req("POST", "/companion/enroll", owner, { code: code(offset), deviceId, name: `PC ${deviceId}`, publicKey: key.publicKey });
    bindKey(deviceId, key.privateKey);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return { authorization: `Bearer ${r.body.token}`, "x-nexus-device-id": deviceId };
  };
  let pc: Record<string, string> = {};
  if (opts.enroll !== false) {
    expect((await app.inject({ method: "POST", url: "/api/v1/auth/2fa/enable", headers: owner, payload: { code: code(-1) } })).statusCode).toBe(200);
    pc = await enroll("desk-pc-0001", 0);
  }
  const owned = (method: "GET" | "POST" | "PUT", url: string, payload?: object) => req(method, url, owner, payload);
  const onPc = (url: string, payload?: object, as = pc) => req("POST", `/companion/commands${url}`, as, payload ?? {});
  const job = async (objective: string, turns: Array<ToolCall[] | string>) => {
    gateway.turns.push(...turns);
    return (await owned("POST", "/jobs", { objective })).body.job.id as string;
  };
  const view = async (id: string) => (await owned("GET", `/jobs/${id}`)).body as { job: Record<string, any>; steps: Array<Record<string, any>> };
  /** approve the waiting step as shown on the card */
  const approve = async (id: string) => {
    const step = (await view(id)).steps.find((s) => s.status === "awaiting_approval")!;
    expect((await owned("POST", `/jobs/${id}/approve`, { stepId: step.id, approve: true, inputDigest: step.inputDigest })).status).toBe(200);
    return step;
  };
  /** poll, ack and start one command, as the PC does */
  const take = async () => {
    const polled = await onPc("/poll");
    expect(polled.body.commands).toHaveLength(1);
    const c = polled.body.commands[0];
    expect((await onPc(`/${c.id}/ack`, { attempt: c.attempt })).status).toBe(200);
    return c as { id: string; key: string; kind: string; input: Record<string, unknown>; attempt: number; jobId: string };
  };
  return { app, runner, commands, gateway, authRepo, owned, onPc, job, view, approve, take, enroll, pc };
}

describe("Desktop commands (D2 state machine)", () => {
  it("a read runs once on the PC: one delivery, ack, start, result; another PC can not see or touch it", async () => {
    const t = await harness();
    try {
      const id = await t.job("How full are my disks?", [[call("pc_disk_usage")], "C: has 100 GB free."]);
      let v = await t.view(id);
      expect(v.job.state).toBe("AWAITING_DEVICE");
      expect(v.steps[0]).toMatchObject({ toolId: "pc_disk_usage", status: "dispatched" });

      const other = await t.enroll("other-pc-0002", 1);
      expect((await t.onPc("/poll", {}, other)).body.commands).toEqual([]);
      const c = await t.take();
      expect(c.input).toEqual({}); // the target PC is the server's business, not the command's
      expect((await t.onPc("/poll")).body.commands).toEqual([]); // leased: not delivered twice
      expect((await t.onPc(`/${c.id}/start`, { attempt: c.attempt }, other)).status).toBe(404);
      expect((await t.onPc(`/${c.id}/start`, { attempt: c.attempt })).body.state).toBe("executing");
      const result = { drives: [{ name: "C:", freeGb: 100, totalGb: 500 }] };
      expect((await t.onPc(`/${c.id}/result`, { ok: true, result })).status).toBe(200);
      expect((await t.onPc(`/${c.id}/result`, { ok: true, result })).status).toBe(200); // the same report again: fine
      expect((await t.onPc(`/${c.id}/result`, { ok: false, error: "x" })).status).toBe(409); // a different one: refused

      v = await t.view(id);
      expect(v.job).toMatchObject({ state: "COMPLETED", outcome: "C: has 100 GB free." });
      expect(v.steps[0]).toMatchObject({ status: "succeeded" });
      expect(JSON.stringify(t.gateway.requests.at(-1)!.messages.at(-1))).toContain("freeGb"); // the model got the PC's answer
      expect(t.commands.rows).toHaveLength(1);
    } finally {
      await t.app.close();
    }
  });

  it("a change needs approval naming the PC, is confirmed by the PC's read-back, and no PC means no command", async () => {
    const t = await harness();
    try {
      const id = await t.job("Open notepad", [[call("pc_open_app", { app: "notepad" })], "Notepad is open."]);
      const step = await t.approve(id);
      expect(step.input).toMatchObject({ app: "notepad", deviceName: "PC desk-pc-0001" });
      expect(step.tool).toMatchObject({ scope: "pc:control", reversible: "Yes: close the app." });
      const c = await t.take();
      expect(c.input).toEqual({ app: "notepad" });
      await t.onPc(`/${c.id}/start`, { attempt: c.attempt });
      await t.onPc(`/${c.id}/result`, { ok: true, result: { running: true, pid: 4242 } });
      const v = await t.view(id);
      expect(v.job.state).toBe("COMPLETED");
      expect(v.steps[0]).toMatchObject({ status: "succeeded", verified: true, verification: "Confirmed by the PC: notepad is running (process 4242)." });

      // a result without the read-back does not verify, so the Job can not claim success
      const id2 = await t.job("Open paint", [[call("pc_open_app", { app: "paint" })], "Paint is open."]);
      await t.approve(id2);
      const c2 = await t.take();
      await t.onPc(`/${c2.id}/start`, { attempt: c2.attempt });
      await t.onPc(`/${c2.id}/result`, { ok: true, result: {} });
      expect((await t.view(id2)).job).toMatchObject({ state: "FAILED" });
    } finally {
      await t.app.close();
    }
    const none = await harness({ enroll: false });
    try {
      const id = await none.job("Disk?", [[call("pc_disk_usage")], "I could not reach a PC."]);
      const v = await none.view(id);
      expect(v.steps[0]).toMatchObject({ status: "failed", error: "No enrolled PC: the owner has to enroll the desktop companion first." });
      expect(none.commands.rows).toHaveLength(0);
    } finally {
      await none.app.close();
    }
  });

  it("a lost lease is delivered again under the same key; a silent running action becomes uncertain, is never re-delivered, and a late confirmed result settles it", async () => {
    const t = await harness();
    try {
      const id = await t.job("Open calculator", [[call("pc_open_app", { app: "calculator" })], "Calculator is open."]);
      await t.approve(id);
      const first = (await t.onPc("/poll")).body.commands[0];
      const row = t.commands.rows[0]!;
      row.leaseExpiresAt = new Date(Date.now() - 1);
      expect((await t.onPc(`/${first.id}/ack`, { attempt: first.attempt })).status).toBe(409); // too late
      await t.commands.sweep(new Date());
      const again = await t.take();
      expect(again).toMatchObject({ id: first.id, key: first.key });
      expect(row.attempts).toBe(2);

      await t.onPc(`/${again.id}/start`, { attempt: again.attempt });
      row.leaseExpiresAt = new Date(Date.now() - 1);
      for (const j of await t.commands.sweep(new Date())) await t.runner.advance(j);
      let v = await t.view(id);
      expect(v.job.state).toBe("AWAITING_INPUT");
      expect(v.steps[0]!.status).toBe("uncertain");
      expect((await t.onPc("/poll")).body.commands).toEqual([]); // never delivered again

      expect((await t.onPc(`/${again.id}/result`, { ok: true, result: { running: true, pid: 7 } })).status).toBe(200);
      v = await t.view(id);
      expect(v.steps[0]).toMatchObject({ status: "succeeded", verified: true });
      expect(v.job.state).toBe("COMPLETED");
    } finally {
      await t.app.close();
    }
  });

  it("cancel refuses to start; a running action is waited for, not interrupted", async () => {
    const t = await harness();
    try {
      const a = await t.job("Open notepad", [[call("pc_open_app", { app: "notepad" })]]);
      await t.approve(a);
      const ca = await t.take();
      expect((await t.owned("POST", `/jobs/${a}/cancel`)).status).toBe(200);
      expect((await t.onPc(`/${ca.id}/start`, { attempt: ca.attempt })).status).toBe(409);
      expect((await t.view(a)).job.state).toBe("CANCELLED");
      expect(t.commands.rows[0]!.state).toBe("cancelled");

      const b = await t.job("Open paint", [[call("pc_open_app", { app: "paint" })]]);
      await t.approve(b);
      const cb = await t.take();
      await t.onPc(`/${cb.id}/start`, { attempt: cb.attempt });
      await t.owned("POST", "/stop"); // emergency stop
      let v = await t.view(b);
      expect(v.job.state).toBe("AWAITING_DEVICE");
      expect(v.job.outcome).toBe("Cancelling: waiting for the PC to finish the action it already started.");
      await t.onPc(`/${cb.id}/result`, { ok: true, result: { running: true, pid: 9 } });
      v = await t.view(b);
      expect(v.job.state).toBe("CANCELLED");
      expect(v.steps[0]).toMatchObject({ status: "succeeded" }); // the record says what really happened
      expect(v.job.outcome).toBe("Cancelled by the owner. pc_open_app had already started on the PC and finished.");

      // cancelled while running, and the PC goes silent: the owner is told to check it
      const c = await t.job("Open calculator", [[call("pc_open_app", { app: "calculator" })]]);
      await t.approve(c);
      const cc = await t.take();
      await t.onPc(`/${cc.id}/start`, { attempt: cc.attempt });
      await t.owned("POST", `/jobs/${c}/cancel`);
      t.commands.rows.find((r) => r.id === cc.id)!.leaseExpiresAt = new Date(Date.now() - 1);
      for (const j of await t.commands.sweep(new Date())) await t.runner.advance(j);
      v = await t.view(c);
      expect(v.job.state).toBe("CANCELLED");
      expect(v.steps[0]!.status).toBe("uncertain");
      expect(v.job.outcome).toContain("may or may not have happened; check it");
    } finally {
      await t.app.close();
    }
  });

  it("a handler of an expired delivery can not act on the newer one (attempt fencing)", async () => {
    const t = await harness();
    try {
      const id = await t.job("Disk?", [[call("pc_disk_usage")], "ok"]);
      const first = (await t.onPc("/poll")).body.commands[0];
      expect(first).toMatchObject({ attempt: 1, jobId: id });
      t.commands.rows[0]!.leaseExpiresAt = new Date(Date.now() - 1);
      await t.commands.sweep(new Date());
      const second = (await t.onPc("/poll")).body.commands[0];
      expect(second.attempt).toBe(2);
      const stale = await t.onPc(`/${first.id}/ack`, { attempt: 1 });
      expect(stale.body).toMatchObject({ error: { code: "COMMAND_STALE_DELIVERY" } });
      expect((await t.onPc(`/${first.id}/ack`, { attempt: 2 })).status).toBe(200);
      expect((await t.onPc(`/${first.id}/start`, { attempt: 1 })).body).toMatchObject({ error: { code: "COMMAND_STALE_DELIVERY" } });
      expect((await t.onPc(`/${first.id}/decline`, { attempt: 1, reason: "x" })).status).toBe(409);
      expect((await t.onPc(`/${first.id}/start`, { attempt: 2 })).body.state).toBe("executing");
      expect((await t.onPc(`/${first.id}/start`, { attempt: 2 })).status).toBe(200); // the same delivery asking again
    } finally {
      await t.app.close();
    }
  });

  it("the owner's runtime switch stops delivery and starts on the spot; reports of what already ran still land", async () => {
    const t = await harness();
    try {
      const a = await t.job("Disk?", [[call("pc_disk_usage")]]);
      const running = await t.take();
      await t.onPc(`/${running.id}/start`, { attempt: running.attempt });
      const b = await t.job("Disk again?", [[call("pc_disk_usage")]]);
      t.gateway.turns.push("ok", "ok");
      const waiting = await t.take();
      expect((await t.owned("PUT", "/companion/switch", { disabled: true })).body).toEqual({ disabled: true });
      expect((await t.onPc("/poll")).body).toMatchObject({ error: { code: "COMPANION_PAUSED" } });
      expect((await t.onPc(`/${waiting.id}/start`, { attempt: waiting.attempt })).body).toMatchObject({ error: { code: "COMPANION_PAUSED" } });
      // an action already running is not cut off: its result is accepted, so it does not turn uncertain
      expect((await t.onPc(`/${running.id}/result`, { ok: true, result: { drives: [] } })).status).toBe(200);
      expect((await t.view(a)).job.state).toBe("COMPLETED");
      expect((await t.owned("GET", "/companion/switch")).body).toMatchObject({ disabled: true, serverEnabled: true });
      await t.owned("PUT", "/companion/switch", { disabled: false });
      expect((await t.onPc(`/${waiting.id}/start`, { attempt: waiting.attempt })).body.state).toBe("executing");
      expect(b).toBeTruthy();
    } finally {
      await t.app.close();
    }
  });

  it("pause and resume while the PC works do not re-plan or mark it uncertain", async () => {
    const t = await harness();
    try {
      const id = await t.job("Disk?", [[call("pc_disk_usage")], "Plenty of space."]);
      const c = await t.take();
      const asked = t.gateway.requests.length;
      expect((await t.owned("POST", `/jobs/${id}/pause`)).body.job.state).toBe("AWAITING_DEVICE");
      expect((await t.owned("POST", `/jobs/${id}/resume`)).status).toBe(200);
      let v = await t.view(id);
      expect(v.job.state).toBe("AWAITING_DEVICE");
      expect(v.steps[0]!.status).toBe("dispatched");
      expect(t.gateway.requests.length).toBe(asked); // no planning with an unanswered tool call
      await t.onPc(`/${c.id}/start`, { attempt: c.attempt });
      await t.onPc(`/${c.id}/result`, { ok: true, result: { drives: [] } });
      v = await t.view(id);
      expect(v.job.state).toBe("COMPLETED");
    } finally {
      await t.app.close();
    }
  });

  it("decline and journal reconcile: declined and never-started actions did not happen; started-without-outcome is uncertain", async () => {
    const t = await harness();
    try {
      const a = await t.job("Disk?", [[call("pc_disk_usage")], "The PC refused."]);
      const ca = await t.take();
      expect((await t.onPc(`/${ca.id}/decline`, { attempt: ca.attempt, reason: "Control is switched off on this PC" })).status).toBe(200);
      const va = await t.view(a);
      expect(va.steps[0]).toMatchObject({ status: "failed", error: "The PC declined: Control is switched off on this PC. It did not run." });
      expect(t.gateway.requests.at(-1)!.messages.at(-1)!.content).toContain("The PC declined");

      const b = await t.job("Open notepad", [[call("pc_open_app", { app: "notepad" })]]);
      await t.approve(b);
      const cb = await t.take();
      await t.onPc(`/${cb.id}/start`, { attempt: cb.attempt });
      expect((await t.onPc(`/${cb.id}/reconcile`, { attempt: cb.attempt, journal: "started", ok: false })).body.state).toBe("uncertain");
      expect((await t.view(b)).steps[0]!.status).toBe("uncertain");

      const c = await t.job("Open paint", [[call("pc_open_app", { app: "paint" })], "It did not open."]);
      await t.approve(c);
      const cc = await t.take();
      await t.onPc(`/${cc.id}/start`, { attempt: cc.attempt });
      expect((await t.onPc(`/${cc.id}/reconcile`, { attempt: cc.attempt, journal: "received", ok: false })).body.state).toBe("failed");
      expect((await t.view(c)).steps[0]).toMatchObject({ status: "failed", error: "The PC's journal shows it never started." });

      // a journal that never saw it, before any start: delivered again
      const d = await t.job("Disk?", [[call("pc_disk_usage")]]);
      const cd = await t.take();
      expect((await t.onPc(`/${cd.id}/reconcile`, { attempt: cd.attempt, journal: "none", ok: false })).body.state).toBe("pending");
      expect((await t.onPc("/poll")).body.commands.map((x: { id: string }) => x.id)).toEqual([cd.id]);
      expect(d).toBeTruthy();
    } finally {
      await t.app.close();
    }
  });

  it("a dry run never reaches the PC", () => {
    const tools = narrowTools(new ToolRegistry(deviceTools()), ["pc_open_app", "pc_disk_usage"], true);
    expect(tools.get("pc_open_app")!.device).toBeUndefined();
    expect(tools.get("pc_open_app")!.sideEffect).toBe(false);
    expect(tools.get("pc_disk_usage")!.device).toBeUndefined(); // reads too
    expect(narrowTools(new ToolRegistry(deviceTools()), ["pc_disk_usage"], false).get("pc_disk_usage")!.device).toBe(true);
  });

  describe("server-side argument validation for PC tools", () => {
    const [disk, open] = deviceTools();
    it("accepts exactly the registered apps and nothing else", () => {
      for (const app of ["notepad", "calculator", "paint"]) expect(validateArgs(open!.parameters, { app })).toBeNull();
      const rejected = [
        { app: "C:\Windows\System32\cmd.exe" }, { app: "notepad.exe" }, { app: "Notepad" }, { app: "notepad && calc" },
        { app: "notepad; rm -rf /" }, { app: "powershell -enc AAAA" }, { app: "../../evil" }, { app: "" }, { app: 1 }, { app: ["notepad"] },
        { app: "notepad", args: "/c whoami" }, { app: "notepad", device: "x" }, {}, null, [], "notepad"
      ];
      for (const input of rejected) expect(validateArgs(open!.parameters, input), JSON.stringify(input)).not.toBeNull();
    });
    it("disk usage takes no arguments", () => {
      expect(validateArgs(disk!.parameters, {})).toBeNull();
      expect(validateArgs(disk!.parameters, { drive: "C:" })).toContain("unexpected field drive");
      expect(validateArgs(disk!.parameters, { path: "C:\\" })).not.toBeNull();
    });
    it("a device tool with a schema the validator does not understand is refused at startup", () => {
      expect(() => new ToolRegistry([{ ...open!, parameters: { ...open!.parameters, patternProperties: {} } }])).toThrow("unsupported schema keyword");
      expect(() => new ToolRegistry([{ ...open!, parameters: { type: "object", properties: { app: { type: "string", format: "uri" } }, additionalProperties: false } }])).toThrow("unsupported keyword format");
      expect(() => new ToolRegistry([{ ...disk!, parameters: { type: "object", properties: {} } }])).toThrow("additionalProperties: false");
    });
    it("a malicious call from the model never reaches the queue", async () => {
      const t = await harness();
      try {
        const a = await t.job("Open cmd", [[call("pc_open_app", { app: "C:\Windows\System32\cmd.exe" })], "I could not."]);
        const b = await t.job("Open notepad with args", [[call("pc_open_app", { app: "notepad", args: "/c whoami" })], "I could not."]);
        const c = await t.job("Disk of a path", [[call("pc_disk_usage", { path: "C:\Windows" })], "I could not."]);
        for (const id of [a, b, c]) {
          const v = await t.view(id);
          expect(v.steps[0]!.status).toBe("failed");
          expect(v.steps[0]!.error).toContain("Invalid arguments");
        }
        expect(t.commands.rows).toHaveLength(0);
      } finally {
        await t.app.close();
      }
    });
  });
});
