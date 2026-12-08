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
  turns: Array<ToolCall[] | string> = [];
  async complete(req: CompletionRequest): Promise<CompletionResult> {
    this.requests.push(structuredClone(req));
    const t = this.turns.shift() ?? "Done.";
    const attempts = [{ model: "openrouter:m", ok: true, latencyMs: 1 }];
    return typeof t === "string" ? { model: "openrouter:m", message: { content: t }, attempts } : { model: "openrouter:m", message: { content: null, tool_calls: t }, attempts };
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

describe("Jarvis skills", () => {
  it("row 5: a completed Job becomes a draft skill, passes its dry-run test without side effects, and is approved", async () => {
    const t = await harness();
    try {
      t.gateway.turns.push([call("read_inbox")], [call("add_note", { text: "3 unread" })], "Noted 3 unread.");
      const job = (await t.api("POST", "/jobs", { objective: "Count my unread mail and note it" })).body.job;
      const waiting = await t.api("GET", `/jobs/${job.id}`);
      const step = waiting.body.steps.find((s: { status: string }) => s.status === "awaiting_approval");
      await t.api("POST", `/jobs/${job.id}/approve`, { stepId: step.id, approve: true, inputDigest: step.inputDigest });
      expect((await t.api("GET", `/jobs/${job.id}`)).body.job.state).toBe("COMPLETED");

      const draft = await t.api("POST", `/skills/from-job/${job.id}`, { name: "inbox-note", description: "Note the unread count" });
      expect(draft.body.version).toMatchObject({ version: 1, status: "draft", tools: ["read_inbox", "add_note"], createdFrom: { jobId: job.id } });
      expect(draft.body.version.instructions).toContain("Count my unread mail and note it");

      expect((await t.api("POST", "/skills/inbox-note/versions/1/approve")).status).toBe(409); // untested
      const before = t.runs.add_note;
      t.gateway.turns.push([call("read_inbox")], [call("add_note", { text: "3 unread" })], "Noted (dry run).");
      const test = await t.api("POST", "/skills/inbox-note/versions/1/test");
      const testJob = (await t.api("GET", `/jobs/${test.body.testJobs[0]}`)).body;
      expect(testJob.job.dryRun).toBe(true);
      expect(testJob.steps.find((s: { toolId: string }) => s.toolId === "add_note")).toMatchObject({ status: "succeeded" });
      expect(t.runs.add_note).toBe(before); // simulated, never executed
      expect((await t.api("GET", "/skills/inbox-note/versions/1")).body.version).toMatchObject({ status: "tested", testReport: { passed: true } });
      expect((await t.api("POST", "/skills/inbox-note/versions/1/approve")).body).toEqual({ active: 1 });
    } finally {
      await t.app.close();
    }
  });

  it("row 6: an approved skill runs in another conversation with only its own tools, and its changes still need approval", async () => {
    const t = await harness();
    try {
      await t.ship("note-taker", { description: "d", instructions: "Write the given text as a note.", tools: ["add_note"], inputs: [{ name: "text", description: "", required: true }], tests: [{ name: "t", inputs: { text: "x" }, expectTools: ["add_note"] }] }, [[call("add_note", { text: "x" })], "ok"]);
      const conv = (await t.api("POST", "/chat", { message: "hello" })).body; // a different conversation
      t.gateway.turns.push([call("add_note", { text: "buy milk" })], "Noted.");
      const run = await t.api("POST", "/jobs", { skill: "note-taker", inputs: { text: "buy milk" }, ...(conv.conversation?.id ? { conversationId: conv.conversation.id } : {}) });
      expect(run.status).toBe(202);
      const sent = t.gateway.requests.at(-1)!;
      expect(sent.tools!.map((x) => x.function.name)).toEqual(["add_note"]);
      expect(String(sent.messages[1]!.content)).toContain('Inputs (data): {"text":"buy milk"}');
      const view = await t.api("GET", `/jobs/${run.body.job.id}`);
      expect(view.body.job.state).toBe("AWAITING_APPROVAL"); // approving the skill did not approve its actions
      expect((await t.api("POST", "/jobs", { skill: "note-taker", inputs: {} })).status).toBe(400); // required input missing
      expect((await t.api("POST", "/jobs", { objective: "Add a note", dryRun: true })).status).toBe(400); // dry run without a skill never runs for real
    } finally {
      await t.app.close();
    }
  });

  it("row 7: a stack runs pinned skills in order with their combined tools; loops, unapproved pins and missing inputs are refused", async () => {
    const t = await harness();
    try {
      await t.ship("mail-count", { description: "d", instructions: "Count unread mail.", tools: ["read_inbox"], tests: [{ name: "t", inputs: {}, expectTools: ["read_inbox"] }] }, [[call("read_inbox")], "3"]);
      await t.ship("calendar-peek", { description: "d", instructions: "Look at today's calendar.", tools: ["read_calendar"], tests: [{ name: "t", inputs: {}, expectTools: ["read_calendar"] }] }, [[call("read_calendar")], "free"]);
      await t.ship(
        "morning-brief",
        { description: "d", instructions: "Summarise both in two lines.", tools: ["read_notes"], uses: [{ skill: "mail-count", version: 1 }, { skill: "calendar-peek", version: 1 }], tests: [{ name: "t", inputs: {}, expectTools: ["read_inbox", "read_calendar"], expectInOutcome: "unread" }] },
        [[call("read_inbox"), call("read_calendar")], "3 unread, calendar free."]
      );
      t.gateway.turns.push([call("read_inbox"), call("read_calendar")], "3 unread; nothing on today.");
      const run = await t.api("POST", "/jobs", { skill: "morning-brief" });
      const sent = t.gateway.requests.at(-1)!;
      expect(sent.tools!.map((x) => x.function.name).sort()).toEqual(["read_calendar", "read_inbox", "read_notes"]);
      const objective = String(sent.messages[1]!.content);
      expect(objective.indexOf("1. mail-count (v1)")).toBeLessThan(objective.indexOf("2. calendar-peek (v1)"));
      expect(objective).toContain("3. morning-brief (v1)");
      expect((await t.api("GET", `/jobs/${run.body.job.id}`)).body.job.state).toBe("COMPLETED");

      const loop = await t.api("POST", "/skills/mail-count/versions", { description: "d", instructions: "x", tools: ["read_inbox"], uses: [{ skill: "morning-brief", version: 1 }] });
      expect(loop).toMatchObject({ status: 400, body: { error: { message: expect.stringMatching(/not approved|loop/) } } });
      await t.api("POST", "/skills/draft-only/versions", { description: "d", instructions: "x", tools: ["read_inbox"] });
      expect((await t.api("POST", "/skills/uses-draft/versions", { description: "d", instructions: "x", tools: ["read_inbox"], uses: [{ skill: "draft-only", version: 1 }] })).body.error.message).toMatch(/not approved/);
      await t.ship("needs-text", { description: "d", instructions: "x", tools: ["add_note"], inputs: [{ name: "text", description: "", required: true }], tests: [{ name: "t", inputs: { text: "a" } }] }, [[call("add_note", { text: "a" })], "ok"]);
      expect((await t.api("POST", "/skills/wrapper/versions", { description: "d", instructions: "x", tools: ["read_inbox"], uses: [{ skill: "needs-text", version: 1 }] })).body.error.message).toMatch(/needs inputs/);
      expect((await t.api("POST", "/skills/bad/versions", { description: "d", instructions: "x", tools: ["rm_rf"] })).body.error.message).toBe("Unknown tools: rm_rf.");
    } finally {
      await t.app.close();
    }
  });

  it("versions never change; a failed test blocks approval; rollback makes an earlier approved version active again", async () => {
    const t = await harness();
    try {
      await t.ship("reader", { description: "d", instructions: "v1: read the inbox.", tools: ["read_inbox"], tests: [{ name: "t", inputs: {}, expectTools: ["read_inbox"] }] }, [[call("read_inbox")], "ok"]);
      await t.ship("reader", { description: "d", instructions: "v2: read the inbox carefully.", tools: ["read_inbox"], tests: [{ name: "t", inputs: {}, expectTools: ["read_inbox"] }] }, [[call("read_inbox")], "ok"]);

      await t.api("POST", "/skills/reader/versions", { description: "d", instructions: "v3", tools: ["read_inbox"], tests: [{ name: "t", inputs: {}, expectTools: ["read_inbox"] }] });
      t.gateway.turns.push("I did nothing.");
      await t.api("POST", "/skills/reader/versions/3/test");
      const v3 = (await t.api("GET", "/skills/reader/versions/3")).body.version;
      expect(v3).toMatchObject({ status: "failed", testReport: { passed: false, results: [{ reasons: ["did not use read_inbox"] }] } });
      expect((await t.api("POST", "/skills/reader/versions/3/approve")).status).toBe(409);

      expect((await t.api("GET", "/skills/reader")).body.activeVersion).toBe(2);
      expect((await t.api("POST", "/skills/reader/activate", { version: 1 })).body).toEqual({ active: 1 });
      t.gateway.turns.push("done");
      await t.api("POST", "/jobs", { skill: "reader" });
      expect(String(t.gateway.requests.at(-1)!.messages[1]!.content)).toContain("v1: read the inbox.");
      expect((await t.api("POST", "/skills/reader/activate", { version: 3 })).status).toBe(409);
      expect((await t.api("POST", "/jobs", { skill: "reader", version: 3 })).status).toBe(409); // not approved: no real run
    } finally {
      await t.app.close();
    }
  });
});
