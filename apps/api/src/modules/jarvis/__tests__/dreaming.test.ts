import { describe, expect, it } from "vitest";
import type { AuthTokensResponse } from "@nexus/shared-types";
import { buildApp } from "../../../app.js";
import { loadConfig } from "../../../config/env.js";
import { InMemoryAuthRepository } from "../../../test/in-memory-auth-repository.js";
import { InMemoryDreamStore } from "../../../test/in-memory-jarvis-dreams.js";
import { InMemoryJarvisRepository } from "../../../test/in-memory-jarvis-repository.js";
import { InMemoryJobRepository, InMemoryPermissionStore } from "../../../test/in-memory-jarvis-jobs.js";
import { InMemoryMemoryStore } from "../../../test/in-memory-jarvis-memory.js";
import { InMemoryNotificationRepository } from "../../../test/in-memory-notification-repository.js";
import { DREAM_MAX_CONFIDENCE, DREAM_RUNS_PER_DAY, Dreaming, isSensitive } from "../dreaming.js";
import type { CompletionRequest, CompletionResult, ModelGateway } from "../gateway.js";
import { MemoryService } from "../memory.js";

/** Plays back JSON answers; records exactly what it was sent. No live model is called. */
class Scripted implements ModelGateway {
  configured = true;
  requests: CompletionRequest[] = [];
  answers: Array<object | string> = [];
  async complete(req: CompletionRequest): Promise<CompletionResult> {
    this.requests.push(structuredClone(req));
    const a = this.answers.shift() ?? { facts: [], corrections: [], merges: [] };
    return { model: "anthropic:claude-haiku-5-5", message: { content: typeof a === "string" ? a : JSON.stringify(a) }, attempts: [{ model: "anthropic:claude-haiku-5-5", ok: true, latencyMs: 1 }] };
  }
}

const sent = (g: Scripted, i = -1) => JSON.parse(String(g.requests.at(i)!.messages[1]!.content)) as { memories: Array<{ id: string; content: string }>; messages: Array<{ n: number; text: string }> };

function setup() {
  const chats = new InMemoryJarvisRepository();
  const memories = new InMemoryMemoryStore(() => chats.messages);
  const memory = new MemoryService({ store: memories });
  const jobs = new InMemoryJobRepository();
  const store = new InMemoryDreamStore(() => chats, () => new Date(Date.UTC(2026, 11, 7)));
  const gateway = new Scripted();
  let now = new Date(Date.UTC(2026, 11, 8, 12));
  const dreaming = new Dreaming({ store, memories, memory, gateway, modelLog: chats, audit: (e) => jobs.audit(e), now: () => now });
  const say = async (text: string, conversationId?: string) => {
    const c = conversationId ? (await chats.getConversation(conversationId, "u1"))! : await chats.createConversation("u1", "chat");
    await chats.addMessage({ conversationId: c.id, userId: "u1", role: "user", content: text, model: null });
    await chats.addMessage({ conversationId: c.id, userId: "u1", role: "assistant", content: "ASSISTANT-REPLY " + text, model: "m" });
    return c.id;
  };
  return { chats, memories, memory, jobs, store, gateway, dreaming, say, setNow: (d: Date) => (now = d) };
}

describe("Jarvis dreaming (M4)", () => {
  it("is off by default: no model call, nothing read", async () => {
    const t = setup();
    await t.say("I live in Leeds.");
    expect(await t.dreaming.dream("u1")).toEqual({ ran: false, reason: "off" });
    await t.dreaming.dreamDue();
    expect(t.gateway.requests).toHaveLength(0);
  });

  it("saves stated facts as inferred, capped, with provenance; reads only the owner's own chat messages", async () => {
    const t = setup();
    await t.store.setEnabled("u1", true);
    const conv = await t.say("I live in Leeds and my sister is called Ana.");
    await t.say("my bank password is hunter2"); // never sent, never saved
    // a Job (where PC-observed data and tool output live) is never read
    await t.jobs.createJob({ userId: "u1", objective: "SCREEN-SECRET window title", conversationId: null, transcript: [{ role: "tool", tool_call_id: "c1", content: "SCREEN-SECRET" }] });
    t.gateway.answers.push({
      facts: [
        { content: "The owner lives in Leeds.", category: "fact", from: 1, confidence: 0.95, certain: true },
        { content: "The owner's sister is called Ana.", category: "person", entity: "Ana", from: 1, confidence: 0.9, certain: true },
        { content: "The owner's password is hunter2", category: "fact", from: 2, confidence: 1, certain: true },
        { content: "Ghost fact from nowhere", category: "fact", from: 99, confidence: 1, certain: true }
      ],
      corrections: [],
      merges: []
    });
    const out = await t.dreaming.dream("u1");
    expect(out).toMatchObject({ ran: true, messages: 2, saved: 2, proposed: 0, skipped: 2 });

    const req = t.gateway.requests[0]!;
    expect(req.priority).toBe("background");
    expect(req.effort).toBe("low");
    expect(req.jsonSchema?.name).toBe("memory_dream");
    // Haiku 5.5 structured outputs answer 400 to these keywords; the adapter sends the schema as it is
    expect(JSON.stringify(req.jsonSchema?.schema)).not.toMatch(/"(minimum|maximum|multipleOf|minLength|maxLength|minItems|maxItems|pattern)"/);
    const body = JSON.stringify(req.messages);
    expect(body).not.toContain("hunter2");
    expect(body).not.toContain("SCREEN-SECRET");
    expect(body).not.toContain("ASSISTANT-REPLY");
    expect(sent(t.gateway).messages.map((m) => m.text)).toEqual(["I live in Leeds and my sister is called Ana.", "(withheld: looked like a secret)"]);

    const saved = await t.memories.list("u1", 10);
    expect(saved.map((m) => m.content).sort()).toEqual(["The owner lives in Leeds.", "The owner's sister is called Ana."]);
    for (const m of saved) {
      expect(m.status).toBe("inferred");
      expect(m.confidence).toBeLessThanOrEqual(DREAM_MAX_CONFIDENCE);
      expect(m.source).toEqual({ kind: "conversation", conversationId: conv });
    }
    expect(t.chats.modelCalls.filter((c) => c.purpose === "dream")).toHaveLength(1);
    expect((await t.jobs.listAudit("u1", 100)).some((a) => a.event === "memory_dreamed")).toBe(true);
  });

  it("a re-run reads nothing twice; new messages only", async () => {
    const t = setup();
    await t.store.setEnabled("u1", true);
    const conv = await t.say("I start work at 9.");
    await t.dreaming.dream("u1");
    expect(await t.dreaming.dream("u1")).toEqual({ ran: false, reason: "nothing_new" });
    expect(await t.store.dueUsers(new Date(Date.UTC(2026, 11, 8, 12)))).toEqual([]);
    await t.say("I moved to Manchester.", conv);
    await t.dreaming.dreamDue();
    expect(t.gateway.requests).toHaveLength(2);
    expect(sent(t.gateway).messages.map((m) => m.text)).toEqual(["I moved to Manchester."]);
  });

  it("stops at the daily cap; a failed answer counts and keeps the messages for next time", async () => {
    const t = setup();
    await t.store.setEnabled("u1", true);
    await t.say("one");
    t.gateway.answers.push("not json");
    expect(await t.dreaming.dream("u1")).toMatchObject({ ran: true, error: expect.stringContaining("not valid JSON") });
    for (let i = 1; i < DREAM_RUNS_PER_DAY; i++) {
      await t.say(`more ${i}`);
      await t.dreaming.dream("u1");
    }
    expect(sent(t.gateway, 1).messages[0]!.text).toBe("one"); // the failed run's message was read again
    await t.say("over the cap");
    expect(await t.dreaming.dream("u1")).toEqual({ ran: false, reason: "busy_or_capped" });
    expect(t.gateway.requests).toHaveLength(DREAM_RUNS_PER_DAY);
    t.setNow(new Date(Date.UTC(2026, 11, 9, 1))); // a new UTC day
    expect(await t.dreaming.dream("u1")).toMatchObject({ ran: true });
  });

  it("instructions, uncertain facts, corrections and merges become proposals; confirmed memories never change on their own", async () => {
    const t = setup();
    await t.store.setEnabled("u1", true);
    const tea = (await t.memory.remember({ userId: "u1", category: "preference", content: "The owner likes tea.", status: "confirmed", confidence: 1, source: { kind: "owner" } })).memory;
    const tea2 = (await t.memory.remember({ userId: "u1", category: "preference", content: "Owner enjoys tea a lot.", status: "inferred", confidence: 0.6, source: { kind: "conversation" } })).memory;
    await t.say("Actually I only drink coffee now. Always answer me in Spanish. Maybe I'll get a dog.");
    t.gateway.answers.push({
      facts: [
        { content: "Always answer the owner in Spanish.", category: "instruction", from: 1, confidence: 0.9, certain: true },
        { content: "The owner may get a dog.", category: "fact", from: 1, confidence: 0.4, certain: false }
      ],
      corrections: [{ id: tea.id, content: "The owner drinks only coffee now.", reason: "They said so." }, { id: "not-a-memory", content: "x", reason: "y" }],
      merges: [{ ids: [tea.id, tea2.id], content: "The owner likes tea.", reason: "Same thing." }]
    });
    expect(await t.dreaming.dream("u1")).toMatchObject({ ran: true, saved: 0, proposed: 4, skipped: 1 });
    expect((await t.memories.get(tea.id, "u1"))).toMatchObject({ content: "The owner likes tea.", status: "confirmed", supersededBy: null });
    const pending = await t.store.listProposals("u1", "pending", 10);
    expect(pending.map((p) => p.kind).sort()).toEqual(["add", "add", "correct", "merge"]);
  });

  it("accepting applies as the owner; rejecting changes nothing; a proposal about a changed memory goes stale", async () => {
    const t = setup();
    await t.store.setEnabled("u1", true);
    const a = (await t.memory.remember({ userId: "u1", category: "person", content: "Ana is the owner's sister.", status: "inferred", confidence: 0.6, source: { kind: "conversation" } })).memory;
    const b = (await t.memory.remember({ userId: "u1", category: "person", content: "Owner has a sister named Ana.", status: "inferred", confidence: 0.6, source: { kind: "conversation" } })).memory;
    const c = (await t.memory.remember({ userId: "u1", category: "fact", content: "The owner lives in Leeds.", status: "inferred", confidence: 0.6, source: { kind: "conversation" } })).memory;
    await t.say("I moved to York. Please call me Al.");
    t.gateway.answers.push({
      facts: [{ content: "Call the owner Al.", category: "instruction", from: 1, confidence: 0.9, certain: true }],
      corrections: [{ id: c.id, content: "The owner lives in York.", reason: "Moved." }],
      merges: [{ ids: [a.id, b.id], content: "The owner's sister is Ana.", reason: "Same." }]
    });
    await t.dreaming.dream("u1");
    const byKind = Object.fromEntries((await t.store.listProposals("u1", "pending", 10)).map((p) => [p.kind, p]));

    // merge: the first memory carries the merged text (confirmed), the other drops out of recall as its history
    const merged = await t.dreaming.accept("u1", byKind.merge!.id);
    expect(merged.state).toBe("accepted");
    expect(merged.memory).toMatchObject({ content: "The owner's sister is Ana.", status: "confirmed" });
    expect((await t.memories.list("u1", 10)).map((m) => m.id)).not.toContain(b.id);
    const history = (await t.memories.previousVersions(merged.memory!.id, "u1")).map((m) => m.id).sort();
    expect(history).toEqual([a.id, b.id].sort());
    expect(await t.memories.deleteChain(merged.memory!.id, "u1")).toBe(3); // forgetting it forgets every source too

    // the owner corrected Leeds themselves first: the dream's correction is stale and is not applied
    await t.memory.correct({ userId: "u1", id: c.id, content: "The owner lives in Hull.", status: "confirmed", confidence: 1, source: { kind: "owner" } });
    expect(await t.dreaming.accept("u1", byKind.correct!.id)).toEqual({ state: "stale" });
    expect((await t.memories.list("u1", 10)).map((m) => m.content)).toEqual(["The owner lives in Hull."]);

    await t.dreaming.reject("u1", byKind.add!.id);
    await expect(t.dreaming.accept("u1", byKind.add!.id)).rejects.toThrow(/already rejected/);
    expect((await t.memories.list("u1", 10)).some((m) => m.content.includes("Al"))).toBe(false);
    const events = (await t.jobs.listAudit("u1", 100)).map((e) => e.event);
    expect(events).toEqual(expect.arrayContaining(["memory_proposal_accepted", "memory_proposal_stale", "memory_proposal_rejected"]));
  });

  it("only one run at a time per owner", async () => {
    const t = setup();
    await t.store.setEnabled("u1", true);
    await t.say("hello there");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = t.gateway.complete.bind(t.gateway);
    t.gateway.complete = async (req) => { await gate; return slow(req); };
    const first = t.dreaming.dream("u1");
    await new Promise((r) => setTimeout(r, 0));
    expect(await t.dreaming.dream("u1")).toEqual({ ran: false, reason: "busy_or_capped" });
    release();
    expect(await first).toMatchObject({ ran: true });
  });

  it("recognises secrets", () => {
    for (const s of ["my api key is abc", "card 4111 1111 1111 1111", "ssn 123-45-6789", "token sk-abcdefghijkl", "the OTP is 1234"]) expect(isSensitive(s)).toBe(true);
    for (const s of ["I live in Leeds", "my sister Ana is 34", "I have 2 cats"]) expect(isSensitive(s)).toBe(false);
  });

  it("routes: switch, run now, proposals, accept and reject; signed-in owner only", async () => {
    const chats = new InMemoryJarvisRepository();
    const memories = new InMemoryMemoryStore(() => chats.messages);
    const store = new InMemoryDreamStore(() => chats, () => new Date(Date.UTC(2026, 11, 7)));
    const gateway = new Scripted();
    const authRepo = new InMemoryAuthRepository();
    const config = loadConfig({
      NODE_ENV: "test", LOG_LEVEL: "silent", DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x",
      JWT_ACCESS_SECRET: "test-access-secret-minimum-32-characters-long", JWT_REFRESH_SECRET: "test-refresh-secret-minimum-32-characters-long",
      NEXUS_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", API_PUBLIC_URL: "https://nexus.example.com"
    });
    const app = await buildApp({
      config, authRepo, notificationRepo: new InMemoryNotificationRepository(), jarvisRepo: chats, jarvisGateway: gateway, jarvisJobs: new InMemoryJobRepository(),
      jarvisPermissions: new InMemoryPermissionStore(), jarvisMemoryStore: memories, jarvisDreams: store, enqueueJarvisJob: async () => {},
      healthChecker: { async checkDatabase() { return "ok"; }, async checkRedis() { return "ok"; } }
    });
    expect((await app.inject({ method: "GET", url: "/api/v1/jarvis/dreaming" })).statusCode).toBe(401);
    await app.inject({ method: "POST", url: "/api/v1/auth/bootstrap", payload: { username: "xtor", displayName: "XTor", password: "StrongNexusPassword!2026" } });
    const login = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: "xtor", password: "StrongNexusPassword!2026" } });
    const headers = { authorization: `Bearer ${login.json<AuthTokensResponse>().accessToken}` };
    const userId = (await authRepo.findUserByUsername("xtor"))!.id;

    const st = await app.inject({ method: "GET", url: "/api/v1/jarvis/dreaming", headers });
    expect(st.json(), st.body).toMatchObject({ dreaming: { enabled: false, runsToday: 0, runsPerDay: DREAM_RUNS_PER_DAY } });
    expect((await app.inject({ method: "POST", url: "/api/v1/jarvis/dreaming/run", headers })).statusCode).toBe(409);
    expect((await app.inject({ method: "PUT", url: "/api/v1/jarvis/dreaming", headers, payload: { enabled: true } })).json()).toMatchObject({ dreaming: { enabled: true } });

    const conv = await chats.createConversation(userId, "c");
    await chats.addMessage({ conversationId: conv.id, userId, role: "user", content: "Always call me Captain.", model: null });
    gateway.answers.push({ facts: [{ content: "Call the owner Captain.", category: "instruction", from: 1, confidence: 0.9, certain: true }], corrections: [], merges: [] });
    expect((await app.inject({ method: "POST", url: "/api/v1/jarvis/dreaming/run", headers })).json()).toMatchObject({ outcome: { ran: true, proposed: 1 } });
    const list = (await app.inject({ method: "GET", url: "/api/v1/jarvis/memory/proposals", headers })).json() as { proposals: Array<{ id: string; kind: string }> };
    expect(list.proposals).toHaveLength(1);
    const accepted = await app.inject({ method: "POST", url: `/api/v1/jarvis/memory/proposals/${list.proposals[0]!.id}/accept`, headers });
    expect(accepted.json()).toMatchObject({ state: "accepted" });
    expect((await app.inject({ method: "POST", url: `/api/v1/jarvis/memory/proposals/${list.proposals[0]!.id}/reject`, headers })).statusCode).toBe(409);
    const mem = (await app.inject({ method: "GET", url: "/api/v1/jarvis/memory", headers })).json() as { memories: Array<{ content: string; status: string }> };
    expect(mem.memories).toEqual([expect.objectContaining({ content: "Call the owner Captain.", status: "confirmed" })]);
    await app.close();
  });
});
