import { describe, expect, it } from "vitest";
import type { AuthTokensResponse } from "@nexus/shared-types";
import { buildApp } from "../../../app.js";
import { loadConfig } from "../../../config/env.js";
import { InMemoryAuthRepository } from "../../../test/in-memory-auth-repository.js";
import { InMemoryJarvisRepository } from "../../../test/in-memory-jarvis-repository.js";
import { InMemoryJobRepository, InMemoryPermissionStore } from "../../../test/in-memory-jarvis-jobs.js";
import { InMemorySkillRepository } from "../../../test/in-memory-jarvis-skills.js";
import { InMemoryNotificationRepository } from "../../../test/in-memory-notification-repository.js";
import type { CompletionRequest, CompletionResult, ModelGateway, ToolCall } from "../gateway.js";
import { JobRunner } from "../jobs.js";
import { PermissionEngine } from "../permissions.js";
import { skillToolsResolver } from "../skills.js";
import { ToolRegistry, type JarvisTool } from "../tools.js";

const config = loadConfig({
  NODE_ENV: "test", LOG_LEVEL: "silent", DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x",
  JWT_ACCESS_SECRET: "test-access-secret-minimum-32-characters-long", JWT_REFRESH_SECRET: "test-refresh-secret-minimum-32-characters-long",
  NEXUS_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", API_PUBLIC_URL: "https://nexus.example.com"
});
const call = (name: string, args: Record<string, unknown> = {}): ToolCall => ({ id: `c_${name}_${Math.random().toString(36).slice(2, 7)}`, type: "function", function: { name, arguments: JSON.stringify(args) } });

class Scripted implements ModelGateway {
  configured = true;
  requests: CompletionRequest[] = [];
  turns: Array<ToolCall[] | string | { content: string; calls: ToolCall[] }> = [];
  async complete(req: CompletionRequest): Promise<CompletionResult> {
    this.requests.push(structuredClone(req));
    const t = this.turns.shift() ?? "Done.";
    const attempts = [{ model: "openrouter:m", ok: true, latencyMs: 1 }];
    if (typeof t === "string") return { model: "openrouter:m", message: { content: t }, attempts };
    if (Array.isArray(t)) return { model: "openrouter:m", message: { content: null, tool_calls: t }, attempts };
    return { model: "openrouter:m", message: { content: t.content, tool_calls: t.calls }, attempts };
  }
}

async function harness() {
  const runs: Record<string, number> = {};
  const notes: string[] = [];
  const tool = (id: string, sideEffect: boolean, scope: JarvisTool["scope"]): JarvisTool => ({
    id, description: id, parameters: { type: "object", properties: { text: { type: "string" } } }, scope, sideEffect, timeoutMs: 1000,
    async run(_u, args) {
      runs[id] = (runs[id] ?? 0) + 1;
      if (id === "add_note") notes.push(String(args.text));
      return id === "read_inbox" ? { unread: 3 } : { ok: true };
    },
    ...(id === "add_note" ? { reversible: "Yes: delete the note." } : {}),
    ...(sideEffect ? { verify: async (_u: string, args: Record<string, unknown>) => ({ ok: notes.includes(String(args.text)), evidence: "note listed" }) } : {})
  });
  const registry = new ToolRegistry([tool("read_inbox", false, "mail:read"), tool("read_calendar", false, "reminders:read"), tool("add_note", true, "reminders:write"), tool("read_notes", false, "reminders:read")]);
  const jobs = new InMemoryJobRepository();
  const perms = new InMemoryPermissionStore();
  const skills = new InMemorySkillRepository();
  const chats = new InMemoryJarvisRepository();
  const gateway = new Scripted();
  const runner = new JobRunner({ repo: jobs, gateway, tools: registry, toolsFor: skillToolsResolver({ repo: skills, registry }), permissions: new PermissionEngine(perms), modelLog: chats });
  const authRepo = new InMemoryAuthRepository();
  const app = await buildApp({
    config, authRepo, notificationRepo: new InMemoryNotificationRepository(), jarvisRepo: chats, jarvisGateway: gateway, jarvisJobs: jobs, jarvisPermissions: perms,
    jarvisTools: registry, jarvisSkills: skills, enqueueJarvisJob: (id) => runner.advance(id),
    healthChecker: { async checkDatabase() { return "ok"; }, async checkRedis() { return "ok"; } }
  });
  await app.inject({ method: "POST", url: "/api/v1/auth/bootstrap", payload: { username: "xtor", displayName: "XTor", password: "StrongNexusPassword!2026" } });
  const login = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: "xtor", password: "StrongNexusPassword!2026" } });
  const headers = { authorization: `Bearer ${login.json<AuthTokensResponse>().accessToken}` };
  const api = async (method: "GET" | "POST", url: string, payload?: unknown) => {
    const r = await app.inject({ method, url: `/api/v1/jarvis${url}`, headers, ...(payload ? { payload: payload as object } : {}) });
    return { status: r.statusCode, body: r.json<Record<string, any>>() };
  };
  /** creates, dry-run tests and approves a version; the scripted model turns cover the test run */
  const ship = async (name: string, body: Record<string, unknown>, testTurns: Array<ToolCall[] | string>) => {
    const created = await api("POST", `/skills/${name}/versions`, body);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const v = created.body.version.version as number;
    gateway.turns.push(...testTurns);
    expect((await api("POST", `/skills/${name}/versions/${v}/test`)).status).toBe(202);
    const after = await api("GET", `/skills/${name}/versions/${v}`);
    expect(after.body.version.status, JSON.stringify(after.body.version.testReport)).toBe("tested");
    expect((await api("POST", `/skills/${name}/versions/${v}/approve`)).body).toEqual({ active: v });
    return v;
  };
  return { app, api, ship, gateway, jobs, skills, runs, notes };
}


describe("Jarvis Job controls for the desktop", () => {
  it("an approval card carries the reason, tool and reversibility; pause holds an approved action until resume", async () => {
    const t = await harness();
    try {
      t.gateway.requests.length = 0;
      t.gateway.turns.push(
        { content: "You asked me to remember the milk, so I will add it as a note.", calls: [call("add_note", { text: "milk" })] },
        "Added the note."
      );
      const job = (await t.api("POST", "/jobs", { objective: "Note: buy milk" })).body.job;
      let view = await t.api("GET", `/jobs/${job.id}`);
      expect(view.body.job.state).toBe("AWAITING_APPROVAL");
      const step = view.body.steps.find((s: { toolId: string }) => s.toolId === "add_note");
      expect(step).toMatchObject({
        status: "awaiting_approval",
        reason: "You asked me to remember the milk, so I will add it as a note.",
        tool: { description: "add_note", scope: "reminders:write", reversible: "Yes: delete the note." }
      });

      expect((await t.api("POST", `/jobs/${job.id}/pause`)).body.job).toMatchObject({ state: "AWAITING_APPROVAL", pauseRequested: true });
      await t.api("POST", `/jobs/${job.id}/approve`, { stepId: step.id, approve: true, inputDigest: step.inputDigest });
      view = await t.api("GET", `/jobs/${job.id}`);
      expect(view.body.job.state).toBe("PAUSED");
      expect(t.runs.add_note ?? 0).toBe(0); // approved, but paused: not run

      const resumed = await t.api("POST", `/jobs/${job.id}/resume`);
      expect(resumed.status).toBe(200);
      view = await t.api("GET", `/jobs/${job.id}`);
      expect(view.body.job).toMatchObject({ state: "COMPLETED", pauseRequested: false });
      expect(t.runs.add_note).toBe(1);
      expect((await t.api("POST", `/jobs/${job.id}/pause`)).status).toBe(409);
      expect((await t.api("GET", "/activity")).body.activity.map((a: { event: string }) => a.event)).toEqual(expect.arrayContaining(["job_paused", "job_resumed"]));
    } finally {
      await t.app.close();
    }
  });
});
