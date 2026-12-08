// Exercises the Jarvis Drizzle stores on a THROWAWAY Postgres (never production): migrations, memory, history, skills, jobs.
// Usage: npx tsx scripts/jarvis-db-check.ts postgresql://user:pass@host:port/db
import assert from "node:assert/strict";
import { createDbClient } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrate.js";
import { users } from "../src/db/schema.js";
import { DrizzleJarvisRepository } from "../src/modules/jarvis/conversations.js";
import { DrizzleJobRepository } from "../src/modules/jarvis/jobs.js";
import { DrizzleMemoryStore, MemoryService } from "../src/modules/jarvis/memory.js";
import { DrizzleSkillRepository, resolveSkill } from "../src/modules/jarvis/skills.js";
import { ToolRegistry } from "../src/modules/jarvis/tools.js";
import { DrizzleQuotaStore } from "../src/modules/jarvis/quota.js";
import { FakeEmbedder } from "../src/test/in-memory-jarvis-memory.js";

const url = process.argv[2]!;
await runMigrations(url);
const { db, close } = createDbClient(url) as unknown as { db: any; close: () => Promise<void> };
const ok = (what: string) => console.log("PASS", what);
const [u] = await db.insert(users).values({ username: "live", displayName: "Live", passwordHash: "x", totpSecretEnc: "x" }).returning();
const [other] = await db.insert(users).values({ username: "other", displayName: "Other", passwordHash: "x", totpSecretEnc: "x" }).returning();
const userId = u.id as string;

// memory
const store = new DrizzleMemoryStore(db);
const memory = new MemoryService({ store, embedder: new FakeEmbedder() });
const { memory: v1 } = await memory.remember({ userId, content: "The owner works at Acme.", category: "fact", status: "inferred", confidence: 0.7, source: { kind: "conversation" } });
const dup = await memory.remember({ userId, content: "the owner works at ACME", category: "fact", status: "inferred", confidence: 0.7, source: { kind: "conversation" } });
assert.equal(dup.created, false); ok("dedupe on normalized text (partial unique index)");
const v2 = await memory.correct({ userId, id: v1.id, content: "The owner works at Globex.", status: "confirmed", confidence: 1, source: { kind: "owner" } });
const v3 = await memory.correct({ userId, id: v2.id, content: "The owner works at Initech.", status: "confirmed", confidence: 1, source: { kind: "owner" } });
assert.equal((await store.get(v1.id, userId))!.supersededBy, v2.id); ok("supersede links old -> new in a transaction");
assert.deepEqual((await store.previousVersions(v3.id, userId)).map((m) => m.content), ["The owner works at Globex.", "The owner works at Acme."]); ok("previousVersions walks the chain");
assert.deepEqual((await memory.recall(userId, "where does the owner work")).map((r) => r.memory.content), ["The owner works at Initech."]); ok("recall ignores superseded versions (full-text + vector)");
await memory.remember({ userId, content: "The owner prefers tea.", category: "preference", status: "confirmed", confidence: 1, source: { kind: "owner" } });
assert.deepEqual((await memory.recall(userId, "favourite beverage")).map((r) => r.memory.content), ["The owner prefers tea."]); ok("vector-only match with real pgvector <=> and the bound cut-off");
assert.deepEqual(await memory.recall(other.id, "tea"), []); ok("another user's recall is empty");
assert.equal(await store.deleteChain(v3.id, other.id), 0); ok("another user can not delete");
assert.equal(await store.deleteChain(v3.id, userId), 3); ok("deleteChain removes all 3 versions");

// history search
const chats = new DrizzleJarvisRepository(db);
const conv = await chats.createConversation(userId, "t");
await chats.addMessage({ conversationId: conv.id, userId, role: "user", content: "My dentist is Dr Okafor on Mill Lane.", model: null });
assert.equal((await memory.searchHistory(userId, "dentists"))[0]?.content, "My dentist is Dr Okafor on Mill Lane."); ok("searchMessages full-text with stemming (dentists -> dentist)");
assert.deepEqual(await memory.searchHistory(other.id, "dentist"), []); ok("history search is per user");

// skills
const skills = new DrizzleSkillRepository(db);
const registry = new ToolRegistry([{ id: "read_inbox", description: "", parameters: { type: "object", properties: {} }, scope: "mail:read", sideEffect: false, timeoutMs: 1, run: async () => ({}) }]);
const a1 = await skills.addVersion(userId, "mail-count", "d", { instructions: "a", tools: ["read_inbox"], inputs: [], uses: [], tests: [] });
const a2 = await skills.addVersion(userId, "mail-count", "d2", { instructions: "b", tools: ["read_inbox"], inputs: [], uses: [], tests: [] });
assert.deepEqual([a1.version, a2.version], [1, 2]); ok("addVersion numbers versions per skill (upsert + max)");
await skills.updateVersion(a1.id, { status: "approved", approvedAt: new Date() });
await skills.updateVersion(a2.id, { status: "approved", approvedAt: new Date() });
const brief = await skills.addVersion(userId, "brief", "d", { instructions: "c", tools: ["read_inbox"], inputs: [], uses: [{ skill: "mail-count", version: 1 }], tests: [] });
const resolved = await resolveSkill(userId, "brief", brief, { repo: skills, registry });
assert.deepEqual(resolved.chain.map((c) => `${c.name}@${c.version.version}`), ["mail-count@1", "brief@1"]); ok("getVersion join resolves a pinned stack");
const skill = (await skills.getSkill(userId, "mail-count"))!;
await skills.setActive(skill.id, a2.id);
await skills.setActive(skill.id, a1.id);
assert.equal((await skills.getSkill(userId, "mail-count"))!.activeVersionId, a1.id); ok("setActive rollback to v1");
assert.equal(await skills.getVersion(other.id, "mail-count", 1), null); ok("skills are per user");

// jobs: approval expiry and the conditional step update
const jobs = new DrizzleJobRepository(db);
const job = await jobs.createJob({ userId, objective: "x", conversationId: null, transcript: [], skillVersionId: brief.id, skillInputs: { a: 1 }, dryRun: true });
assert.deepEqual([job.skillVersionId, job.skillInputs, job.dryRun], [brief.id, { a: 1 }, true]); ok("Job stores skill version, inputs and dry-run flag");
const [step] = await jobs.addSteps(job, [{ seq: 0, toolId: "read_inbox", toolCallId: "c", input: {}, inputDigest: "d", idempotencyKey: `${job.id}:0`, sideEffect: true }], {});
await jobs.updateStep(step!.id, { status: "awaiting_approval", approvalExpiresAt: new Date(Date.now() - 1000) });
assert.deepEqual(await jobs.expireApprovals(new Date()), [job.id]); ok("expireApprovals");
assert.equal(await jobs.updateStep(step!.id, { status: "approved" }, "awaiting_approval"), false); ok("a late approval can not overwrite an expiry");
await assert.rejects(jobs.addSteps(job, [{ seq: 0, toolId: "read_inbox", toolCallId: "c2", input: {}, inputDigest: "d", idempotencyKey: `${job.id}:0`, sideEffect: false }], {})); ok("unique idempotency key");

// quota: two connection pools stand in for the API and a worker, racing for the same Gemini cap
const second = createDbClient(url) as unknown as { db: any; close: () => Promise<void> };
const qa = new DrizzleQuotaStore(db), qb = new DrizzleQuotaStore(second.db);
const lim = { perDay: 15, perMinute: 1000, tokensPerMinute: 10_000_000, interactiveReserve: 0.2 };
const at = new Date("2026-12-08T20:00:00Z");
const race = await Promise.all(Array.from({ length: 24 }, (_, i) => (i % 2 ? qa : qb).reserve("google:test", { at, tokens: 10, priority: "interactive", limits: lim })));
assert.equal(race.filter((r) => r.ok).length, 15); ok("24 concurrent reservations from 2 pools: exactly 15 granted (cap 15)");
const bg = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? qa : qb).reserve("google:bg", { at, tokens: 10, priority: "background", limits: lim })));
assert.equal(bg.filter((r) => r.ok).length, 12); ok("20 concurrent background reservations: exactly 12 (80% of 15)");
await qa.block("google:test", new Date("2026-12-09T08:00:00Z"), "429 PerDay");
const blocked = await qb.reserve("google:test", { at: new Date("2026-12-09T07:00:00Z"), tokens: 1, priority: "interactive", limits: lim });
assert.equal(blocked.ok, false); ok("a 429 block written by one process stops the other");
assert.equal((await qb.usage("google:test", at)).today, 15); ok("usage survives in Postgres");
await second.close();

await close();
console.log("all live checks passed");
