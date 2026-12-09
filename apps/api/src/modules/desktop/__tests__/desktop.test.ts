import { describe, expect, it } from "vitest";
import { buildApp } from "../../../app.js";
import { loadConfig } from "../../../config/env.js";
import { InMemoryAuthRepository } from "../../../test/in-memory-auth-repository.js";
import { InMemoryDesktopStore } from "../../../test/in-memory-desktop.js";
import { InMemoryNotificationRepository } from "../../../test/in-memory-notification-repository.js";
import { ActionRefused, costUsd, DesktopRunner, pruneScreenshots, type DesktopAgent, type ModelReply } from "../runner.js";

const config = loadConfig({
  NODE_ENV: "test", LOG_LEVEL: "silent", DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x",
  JWT_ACCESS_SECRET: "test-access-secret-minimum-32-characters-long", JWT_REFRESH_SECRET: "test-refresh-secret-minimum-32-characters-long",
  NEXUS_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  DESKTOP_AGENT_URL: "http://claude-desktop:8000/", DESKTOP_AGENT_TOKEN: "agent-token-agent-token-agent-token"
});

const usage = { input_tokens: 10_000, output_tokens: 200 };
const reply = (content: Array<Record<string, unknown>>): ModelReply => ({ model: "claude-haiku-5-5", stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn", content: content as ModelReply["content"], usage });
const use = (id: string, name: string, input: Record<string, unknown> = {}, computer = true) => ({ type: "tool_use", id, name, input, ...(computer ? { toolset_name: "computer" } : {}) });

class FakeAgent implements DesktopAgent {
  actions: string[] = [];
  refuse = new Set<string>();
  async act(name: string) {
    this.actions.push(name);
    if (this.refuse.has(name)) throw new ActionRefused("coordinate (5000, 1) is outside the 1280x800 screen");
    return name === "screenshot" ? { image: Buffer.from("jpeg").toString("base64") } : { text: "OK" };
  }
}

function setup(script: ModelReply[], opts: { cap?: number; maxSteps?: number } = {}) {
  const store = new InMemoryDesktopStore();
  const agent = new FakeAgent();
  const requests: Array<Record<string, unknown>> = [];
  const notes: string[] = [];
  const runner = new DesktopRunner({
    store,
    agent,
    model: async (body) => {
      requests.push(structuredClone(body));
      const next = script.shift();
      if (!next) throw new Error("script ran out");
      return next;
    },
    maxSteps: opts.maxSteps ?? 10,
    dailyCapUsd: opts.cap ?? 1,
    notify: async (_u, title) => void notes.push(title),
    sleep: async () => {}
  });
  return { store, agent, runner, requests, notes };
}

describe("Claude's desktop runner", () => {
  it("runs the computer-use loop to a summary, logging each action and answering with toolset results", async () => {
    const s = setup([
      reply([use("t1", "screenshot")]),
      reply([{ type: "text", text: "Opening Firefox." }, use("t2", "left_click", { coordinate: [10, 10] }), use("t3", "type", { text: "hi" })]),
      reply([{ type: "text", text: "Found it: $120 on JetBlue." }])
    ]);
    const task = await s.store.create("u1", "find a flight");
    await s.runner.run(task.id);

    const done = (await s.store.get(task.id))!;
    expect(done).toMatchObject({ state: "completed", result: "Found it: $120 on JetBlue.", steps: 3 });
    expect(done.costUsd).toBeCloseTo(3 * costUsd(usage));
    expect(s.agent.actions).toEqual(["screenshot", "left_click", "type", "screenshot"]); // the last one is the final screen
    const req = s.requests[0]!;
    expect(req.model).toBe("claude-haiku-5-5");
    expect(req.tools).toEqual([{ type: "computer_toolset_20260801" }, expect.objectContaining({ name: "ask_owner" })]);
    expect(req).not.toHaveProperty("temperature");
    const second = s.requests[1]!.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    expect(second.at(-1)!.content[0]).toMatchObject({ type: "tool_result", tool_use_id: "t1", toolset_name: "computer", content: [{ type: "image", source: { media_type: "image/jpeg" } }] });
    const steps = await s.store.steps(task.id);
    expect(steps.map((x) => x.kind)).toEqual(["action", "say", "action", "action", "answer"]);
    expect(steps[0]!.hasScreenshot).toBe(true);
    expect(s.notes).toEqual(["Claude's desktop: task done"]);
  });

  it("a refused action fails the rest of that turn with the documented text; Claude hears it and goes on", async () => {
    const s = setup([reply([use("a", "left_click", { coordinate: [5000, 1] }), use("b", "type", { text: "x" })]), reply([{ type: "text", text: "Gave up." }])]);
    s.agent.refuse.add("left_click");
    const task = await s.store.create("u1", "x");
    await s.runner.run(task.id);
    const results = (s.requests[1]!.messages as Array<{ content: Array<Record<string, unknown>> }>).at(-1)!.content;
    expect(results[0]).toMatchObject({ tool_use_id: "a", toolset_name: "computer", is_error: true });
    expect(results[1]).toMatchObject({ tool_use_id: "b", toolset_name: "computer", is_error: true, content: [{ text: "Not executed: an earlier computer action in this turn failed." }] });
    expect(s.agent.actions).not.toContain("type");
    expect((await s.store.get(task.id))!.state).toBe("completed");
  });

  it("ask_owner waits for the owner's answer and passes it on", async () => {
    const s = setup([reply([use("q", "ask_owner", { question: "Pay $120 for the JetBlue flight?" }, false)]), reply([{ type: "text", text: "Booked." }])]);
    const task = await s.store.create("u1", "book it");
    let polls = 0;
    (s.runner as unknown as { deps: { sleep: () => Promise<void> } }).deps.sleep = async () => {
      if (++polls === 2) {
        const t = (await s.store.get(task.id))!;
        expect(t).toMatchObject({ state: "awaiting_approval", question: "Pay $120 for the JetBlue flight?" });
        expect(await s.store.decide(task.id, "someone-else", "approved")).toBe(false);
        expect(await s.store.decide(task.id, "u1", "approved")).toBe(true);
      }
    };
    await s.runner.run(task.id);
    const result = (s.requests[1]!.messages as Array<{ content: Array<{ content: Array<{ text: string }> }> }>).at(-1)!.content[0]!;
    expect(result.content[0]!.text).toMatch(/said yes/);
    expect(s.notes).toEqual(["Claude's desktop needs your answer", "Claude's desktop: task done"]);
    expect((await s.store.get(task.id))!).toMatchObject({ state: "completed", question: null });
  });

  it("cancelling while it waits for an answer ends the task", async () => {
    const s = setup([reply([use("q", "ask_owner", { question: "Send the email?" }, false)])]);
    const task = await s.store.create("u1", "email");
    (s.runner as unknown as { deps: { sleep: () => Promise<void> } }).deps.sleep = async () => void (await s.store.requestCancel("u1"));
    await s.runner.run(task.id);
    expect((await s.store.get(task.id))!).toMatchObject({ state: "cancelled", result: "Cancelled by the owner." });
  });

  it("stops at the step limit and at the daily cap, and runs a task only once", async () => {
    const loop = () => reply([use(String(Math.random()), "screenshot")]);
    const a = setup([loop(), loop(), loop()], { maxSteps: 2 });
    const t = await a.store.create("u1", "x");
    await a.runner.run(t.id);
    expect((await a.store.get(t.id))!).toMatchObject({ state: "failed", result: "Stopped after 2 steps without finishing.", steps: 2 });
    await a.runner.run(t.id); // a retried queue job
    expect(a.requests).toHaveLength(2);

    const b = setup([loop()], { cap: 0.001 });
    const spent = await b.store.create("u1", "earlier");
    await b.store.update(spent.id, { costUsd: 0.002, state: "completed" });
    const t2 = await b.store.create("u1", "x");
    await b.runner.run(t2.id);
    expect((await b.store.get(t2.id))!.result).toMatch(/spending cap/);
    expect(b.requests).toHaveLength(0);
  });

  it("keeps only the newest screenshots in the request", () => {
    const shot = () => ({ role: "user", content: [{ type: "tool_result", content: [{ type: "image" }] }] });
    const msgs = [shot(), shot(), shot()];
    pruneScreenshots(msgs, 2);
    expect(msgs.map((m) => (m.content[0]!.content as Array<{ type: string }>)[0]!.type)).toEqual(["text", "image", "image"]);
  });
});

describe("Claude's desktop routes", () => {
  it("owner only; tasks, answers, cancel, and the live view ticket -> cookie -> check", async () => {
    const authRepo = new InMemoryAuthRepository();
    const store = new InMemoryDesktopStore();
    const queued: string[] = [];
    const app = await buildApp({
      config, authRepo, notificationRepo: new InMemoryNotificationRepository(), desktopStore: store, enqueueDesktopTask: async (id) => void queued.push(id),
      healthChecker: { async checkDatabase() { return "ok"; }, async checkRedis() { return "ok"; } }
    });
    expect((await app.inject({ method: "GET", url: "/api/v1/desktop" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/v1/desktop/view/check" })).statusCode).toBe(401);
    await app.inject({ method: "POST", url: "/api/v1/auth/bootstrap", payload: { username: "owner", displayName: "Owner", password: "StrongNexusPassword!2026" } });
    const login = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: "owner", password: "StrongNexusPassword!2026" } });
    const headers = { authorization: `Bearer ${login.json().accessToken as string}` };

    const created = await app.inject({ method: "POST", url: "/api/v1/desktop/tasks", headers, payload: { instruction: "look something up" } });
    expect(created.statusCode).toBe(201);
    const id = created.json().task.id as string;
    expect(queued).toEqual([id]);
    expect((await app.inject({ method: "GET", url: "/api/v1/desktop", headers })).json()).toMatchObject({ enabled: true, capUsd: 1, tasks: [{ id, state: "queued" }] });

    expect((await app.inject({ method: "POST", url: `/api/v1/desktop/tasks/${id}/decision`, headers, payload: { decision: "approved" } })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: `/api/v1/desktop/tasks/${id}/cancel`, headers })).json()).toEqual({ cancelled: 1 });
    expect((await store.get(id))!.state).toBe("cancelled");

    const view = await app.inject({ method: "POST", url: "/api/v1/desktop/view", headers });
    const open = await app.inject({ method: "GET", url: view.json().url as string });
    expect(open.statusCode).toBe(302);
    expect(open.headers.location).toBe("/claude-desktop/vnc.html?path=claude-desktop%2Fwebsockify&autoconnect=1&resize=scale&reconnect=1");
    const cookie = String(open.headers["set-cookie"]);
    expect(cookie).toMatch(/HttpOnly; Secure; SameSite=Strict/);
    expect(cookie).toMatch(/Path=\/claude-desktop\//);
    const value = cookie.split(";")[0]!;
    expect((await app.inject({ method: "GET", url: "/api/v1/desktop/view/check", headers: { cookie: value } })).statusCode).toBe(204);
    // the cookie is not a ticket, and the ticket is not a cookie
    expect((await app.inject({ method: "GET", url: `/api/v1/desktop/view/open?ticket=${value.split("=")[1]}` })).statusCode).toBe(401);
    const ticket = new URL(view.json().url as string, "https://x").searchParams.get("ticket")!;
    expect((await app.inject({ method: "GET", url: "/api/v1/desktop/view/check", headers: { cookie: `nexus_desktop_view=${ticket}` } })).statusCode).toBe(401);
    await app.close();
  });
});
