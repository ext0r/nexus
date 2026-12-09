// Exercises the Jarvis Drizzle stores on a THROWAWAY Postgres (never production): migrations, memory, history, skills, jobs.
// Usage: npx tsx scripts/jarvis-db-check.ts postgresql://user:pass@host:port/db
import assert from "node:assert/strict";
import { createDbClient } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrate.js";
import { eq } from "drizzle-orm";
import { devices, jarvisDeviceCommands, users } from "../src/db/schema.js";
import { DrizzleDeviceCommandStore } from "../src/modules/jarvis/device-commands.js";
import { DrizzleAuthRepository } from "../src/repositories/auth.repository.js";
import { DrizzleJarvisRepository } from "../src/modules/jarvis/conversations.js";
import { DrizzleJobRepository } from "../src/modules/jarvis/jobs.js";
import { DrizzleMemoryStore, MemoryService } from "../src/modules/jarvis/memory.js";
import { DrizzleSkillRepository, resolveSkill } from "../src/modules/jarvis/skills.js";
import { ToolRegistry } from "../src/modules/jarvis/tools.js";
import { CompanionCommandService } from "../src/modules/jarvis/companion-service.js";
import { deviceTools } from "../src/modules/jarvis/device-tools.js";
import { DrizzleQuotaStore } from "../src/modules/jarvis/quota.js";
import { FakeEmbedder } from "../src/test/in-memory-jarvis-memory.js";
import { DrizzleInputSessionStore } from "../src/modules/jarvis/input-sessions.js";
import { DrizzleDreamStore } from "../src/modules/jarvis/dreaming.js";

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

// device commands: two pools stand in for two PC polls (or an API and a worker) racing on the same rows
const [pc] = await db.insert(devices).values({ userId, name: "PC", platform: "windows_companion", deviceFingerprint: "pc-1", tokenHash: "h-pc-1", scopes: ["companion:desktop"] }).returning();
const ca = new DrizzleDeviceCommandStore(db), cb = new DrizzleDeviceCommandStore(second.db);
const cmdJob = await jobs.createJob({ userId, objective: "pc", conversationId: null, transcript: [] });
const cmdSteps = await jobs.addSteps(cmdJob, Array.from({ length: 10 }, (_, i) => ({ seq: i, toolId: "pc_disk_usage", toolCallId: `p${i}`, input: {}, inputDigest: "d", idempotencyKey: `${cmdJob.id}:${i}`, sideEffect: false })), {});
const now = new Date();
const twice = await Promise.all([ca, cb].map((s) => s.dispatch({ userId, deviceId: pc.id, jobId: cmdJob.id, stepId: cmdSteps[0]!.id, key: cmdSteps[0]!.idempotencyKey, kind: "pc_disk_usage", input: {} }, now)));
assert.equal(twice[0]!.id, twice[1]!.id); ok("dispatching one step twice at once makes one command");
for (const s of cmdSteps.slice(1)) await ca.dispatch({ userId, deviceId: pc.id, jobId: cmdJob.id, stepId: s.id, key: s.idempotencyKey, kind: "pc_disk_usage", input: {} }, now);
const polls = await Promise.all(Array.from({ length: 8 }, (_, i) => (i % 2 ? ca : cb).lease(pc.id, new Date(), 3)));
const leased = polls.flat().map((c) => c.id);
assert.equal(leased.length, 10); assert.equal(new Set(leased).size, 10); ok("8 concurrent polls from 2 pools: each of 10 commands delivered exactly once");
const [k] = await Promise.all([ca.get(leased[0]!, pc.id)]);
await ca.transition(k!.id, ["leased"], { state: "acknowledged" }, new Date());
const [started, cancelled] = await Promise.all([
  ca.transition(k!.id, ["acknowledged"], { state: "executing" }, new Date()),
  cb.transition(k!.id, ["pending", "leased", "acknowledged"], { state: "cancelled" })
]);
assert.equal([started, cancelled].filter(Boolean).length, 1); ok(`start racing cancel: exactly one wins (${started ? "start" : "cancel"})`);
const r = leased[1]!;
await ca.transition(r, ["leased"], { state: "acknowledged" }, new Date());
await ca.transition(r, ["acknowledged"], { state: "executing" }, new Date());
const results = await Promise.all([ca.transition(r, ["executing", "uncertain"], { state: "succeeded" }), cb.transition(r, ["executing", "uncertain"], { state: "failed" })]);
assert.equal(results.filter(Boolean).length, 1); ok("two results for one key at once: exactly one recorded");
await db.update(jarvisDeviceCommands).set({ leaseExpiresAt: new Date(Date.now() - 1000) }).where(eq(jarvisDeviceCommands.state, "leased"));
await ca.transition(leased[2]!, ["leased"], { state: "executing", leaseExpiresAt: new Date(Date.now() - 1000) });
const swept = await Promise.all([ca.sweep(new Date()), cb.sweep(new Date())]);
const states = (await db.select().from(jarvisDeviceCommands)).map((c: { id: string; state: string }) => [c.id, c.state]);
const byId = Object.fromEntries(states);
assert.equal(byId[leased[2]!], "uncertain"); assert.ok(swept.flat().includes(cmdJob.id));
assert.equal(states.filter(([, st]: string[]) => st === "pending").length, 7); ok("sweep: lost leases back to pending, a silent running one uncertain");
// attempt fencing: a handler of an expired delivery races the handler of the newer one
const fenceJob = await jobs.createJob({ userId, objective: "fence", conversationId: null, transcript: [] });
const [fenceStep] = await jobs.addSteps(fenceJob, [{ seq: 0, toolId: "pc_disk_usage", toolCallId: "f", input: {}, inputDigest: "d", idempotencyKey: `${fenceJob.id}:0`, sideEffect: false }], {});
await ca.dispatch({ userId, deviceId: pc.id, jobId: fenceJob.id, stepId: fenceStep!.id, key: fenceStep!.idempotencyKey, kind: "pc_disk_usage", input: {} }, new Date());
const [d1] = await ca.lease(pc.id, new Date(), 1);
await db.update(jarvisDeviceCommands).set({ leaseExpiresAt: new Date(Date.now() - 1000) }).where(eq(jarvisDeviceCommands.id, d1!.id));
await cb.sweep(new Date());
const [d2] = await cb.lease(pc.id, new Date(), 1);
assert.equal(d2!.id, d1!.id); assert.equal(d2!.attempts, d1!.attempts + 1);
const acks = await Promise.all([
  ca.transition(d1!.id, ["leased"], { state: "acknowledged" }, new Date(), d1!.attempts),
  cb.transition(d2!.id, ["leased"], { state: "acknowledged" }, new Date(), d2!.attempts)
]);
assert.equal(acks[0], null); assert.ok(acks[1]); ok("stale delivery (attempt 1) racing the new one (attempt 2): only attempt 2 acknowledges");
assert.equal(await ca.transition(d1!.id, ["acknowledged"], { state: "executing" }, new Date(), d1!.attempts), null); ok("the stale delivery can not start it either");

// companion credential rotation on real SQL: conditional on the presented token, old token valid only in its grace
const authA = new DrizzleAuthRepository(db), authB = new DrizzleAuthRepository(second.db);
const comp = await authA.createDevice({ userId, name: "PC2", platform: "windows_companion", deviceFingerprint: "pc-2", tokenHash: "h-old", scopes: ["companion:desktop"], tokenExpiresAt: new Date(Date.now() + 3 * 86_400_000) });
const grace = new Date(Date.now() + 300_000);
const rot = await Promise.all([
  authA.rotateDeviceToken(comp.id, { presentedHash: "h-old", tokenHash: "h-new-a", tokenExpiresAt: new Date(Date.now() + 30 * 86_400_000), previousValidUntil: grace }),
  authB.rotateDeviceToken(comp.id, { presentedHash: "h-old", tokenHash: "h-new-b", tokenExpiresAt: new Date(Date.now() + 30 * 86_400_000), previousValidUntil: grace })
]);
assert.equal(rot.filter(Boolean).length, 1); ok("two rotations racing with the same token: exactly one wins");
const winner = rot[0] ? "h-new-a" : "h-new-b";
assert.equal((await authA.findDeviceByTokenHash(winner))?.id, comp.id);
assert.equal((await authA.findDeviceByTokenHash("h-old"))?.previousTokenHash, "h-old"); ok("after rotation the new token works and the old one works during its grace");
await db.update(devices).set({ previousTokenExpiresAt: new Date(Date.now() - 1000) }).where(eq(devices.id, comp.id));
assert.equal(await authA.findDeviceByTokenHash("h-old"), null); ok("the old token stops at the end of its grace");
assert.equal(await authA.rotateDeviceToken(comp.id, { presentedHash: "h-old", tokenHash: "h-x", tokenExpiresAt: new Date(), previousValidUntil: grace }), false); ok("a superseded token can not rotate again");
await authA.revokeDevice(comp.id, userId, new Date());
assert.equal(await authA.findDeviceByTokenHash(winner), null); ok("revoked: the current token is refused too");

// D3, migration 0019: the machine key and the owner's switch, on real SQL
const keyed = await authA.createDevice({ userId, name: "Keyed PC", platform: "windows_companion", deviceFingerprint: "keyed-0001", tokenHash: "h-keyed", scopes: ["companion:desktop"], tokenExpiresAt: new Date(Date.now() + 86_400_000), publicKey: "MFkw-test-key" });
assert.equal((await authB.findDeviceByTokenHash("h-keyed"))?.publicKey, "MFkw-test-key"); ok("devices.public_key is stored and read back");
assert.equal((await authB.findUserById(userId))?.companionDisabled, false); ok("users.companion_disabled defaults to false for existing rows");
await authA.setCompanionDisabled(userId, true);
assert.equal((await authB.findUserById(userId))?.companionDisabled, true); ok("the owner's switch is durable and seen by another process");
await authA.setCompanionDisabled(userId, false);

// D3: the socket and HTTPS are two callers of one service; from two pools at once they never share a command
const svcSocket = new CompanionCommandService({ commands: ca, jobs, tools: new ToolRegistry(deviceTools()), enqueue: async () => {} });
const svcHttps = new CompanionCommandService({ commands: cb, jobs: new DrizzleJobRepository(second.db), tools: new ToolRegistry(deviceTools()), enqueue: async () => {} });
const shared = await jobs.createJob({ userId, objective: "shared queue", conversationId: null, transcript: [] });
const sharedSteps = await jobs.addSteps(shared, Array.from({ length: 8 }, (_, i) => ({ seq: i, toolId: "pc_disk_usage", toolCallId: `s${i}`, input: {}, inputDigest: "d", idempotencyKey: `${shared.id}:${i}`, sideEffect: false })), {});
for (const st of sharedSteps) await ca.dispatch({ userId, deviceId: keyed.id, jobId: shared.id, stepId: st.id, key: st.idempotencyKey, kind: "pc_disk_usage", input: {} }, new Date());
assert.equal(await cb.hasPending(keyed.id), true); ok("hasPending sees the queue from another process");
const both = await Promise.all([svcSocket.poll(keyed.id), svcHttps.poll(keyed.id), svcSocket.poll(keyed.id), svcHttps.poll(keyed.id)]);
const delivered = both.flat().map((c) => c.id);
assert.equal(delivered.length, 8); assert.equal(new Set(delivered).size, 8); ok("socket and HTTPS polling at once from 2 pools: 8 commands, each delivered once");
const one = both.flat()[0]!;
await svcSocket.ack(keyed.id, one.id, one.attempt);
const starts = await Promise.allSettled([svcSocket.start(keyed.id, one.id, one.attempt), svcHttps.start(keyed.id, one.id, one.attempt)]);
assert.ok(starts.some((r) => r.status === "fulfilled"));
const [row] = await db.select().from(jarvisDeviceCommands).where(eq(jarvisDeviceCommands.id, one.id));
assert.equal(row!.state, "executing"); assert.equal(row!.attempts, one.attempt); ok("start racing over both transports: one executing row, same delivery");

// D6, migration 0021: control sessions and input commands on real SQL
{
  const sessions = new DrizzleInputSessionStore(db);
  const sessions2 = new DrizzleInputSessionStore(second.db);
  const sjob = await jobs.createJob({ userId, objective: "d6", conversationId: null, transcript: [] });
  const [sstep, istep, pstep] = await jobs.addSteps(sjob, [
    { seq: 0, toolId: "pc_control_session", toolCallId: "d6s", input: {}, inputDigest: "d", idempotencyKey: `${sjob.id}:0`, sideEffect: true },
    { seq: 1, toolId: "pc_input", toolCallId: "d6i", input: {}, inputDigest: "d", idempotencyKey: `${sjob.id}:1`, sideEffect: true },
    { seq: 2, toolId: "pc_disk_usage", toolCallId: "d6p", input: {}, inputDigest: "d", idempotencyKey: `${sjob.id}:2`, sideEffect: false }
  ], {});
  const t0 = new Date();
  const base = { userId, deviceId: keyed.id, jobId: sjob.id, stepId: sstep!.id, purpose: "test", capabilities: ["keyboard" as const], window: { pid: 1, title: "T" }, minutes: 5 };
  const [s1, s1b] = await Promise.all([sessions.create(base, t0), sessions2.create(base, t0)]);
  assert.equal(s1.id, s1b.id); ok("one session per approval, even created from two pools at once");
  assert.equal((await sessions.open(userId, { deviceId: keyed.id })).length, 1); ok("open() finds it by device");
  assert.equal((await sessions.due(new Date(t0.getTime() + 3 * 60_000), 2 * 60_000)).map((x) => x.id).includes(s1.id), true); ok("due(): approved and never started past the start window");
  const act = await sessions.activate(s1.id, t0, new Date(t0.getTime() + 5 * 60_000));
  assert.equal(act?.state, "active"); assert.equal(await sessions2.activate(s1.id, t0, t0), null); ok("activate only from approved");
  assert.equal((await sessions.due(new Date(t0.getTime() + 60_000), 2 * 60_000)).some((x) => x.id === s1.id), false); ok("an active session inside its time is not due");
  assert.equal((await sessions.due(new Date(t0.getTime() + 6 * 60_000), 2 * 60_000)).some((x) => x.id === s1.id), true); ok("due(): active past its expiry");
  await sessions.countAction(s1.id, true); await sessions2.countAction(s1.id, false);
  const ends = await Promise.all([sessions.end(s1.id, "hotkey", new Date()), sessions2.end(s1.id, "expired", new Date())]);
  assert.equal(ends.filter(Boolean).length, 1); ok("end racing from two pools: the first reason wins, once");
  const ended = (await sessions.get(s1.id))!;
  assert.equal(ended.actions, 2); assert.equal(ended.failedActions, 1); assert.equal(ended.state, "ended"); ok("action counts (total and failed) from two pools and the end are stored");

  // a lapsed input delivery is expired, never pending again; other kinds go back to pending
  const past = new Date(Date.now() - 60_000);
  const inp = await ca.dispatch({ userId, deviceId: keyed.id, jobId: sjob.id, stepId: istep!.id, key: `${sjob.id}:in`, kind: "pc_input", input: { session: s1.id } }, past, 3_600_000);
  const plain = await ca.dispatch({ userId, deviceId: keyed.id, jobId: sjob.id, stepId: pstep!.id, key: `${sjob.id}:plain`, kind: "pc_disk_usage", input: {} }, past, 3_600_000);
  await db.update(jarvisDeviceCommands).set({ state: "leased", leaseExpiresAt: past }).where(eq(jarvisDeviceCommands.jobId, sjob.id));
  const advanced = await cb.sweep(new Date());
  const st = async (id: string) => (await db.select().from(jarvisDeviceCommands).where(eq(jarvisDeviceCommands.id, id)))[0]!.state;
  assert.equal(await st(inp.id), "expired"); assert.equal(await st(plain.id), "pending");
  assert.match((await db.select().from(jarvisDeviceCommands).where(eq(jarvisDeviceCommands.id, inp.id)))[0]!.error, /never sent again/); assert.ok(advanced.includes(sjob.id)); ok("sweep: lapsed input expires (never replayed), other kinds re-pend");
}

// M4, migration 0022: dreaming state, claims, the watermark and proposals on real SQL
{
  const dreams = new DrizzleDreamStore(db);
  const dreams2 = new DrizzleDreamStore(second.db);
  const chat = new DrizzleJarvisRepository(db);
  assert.equal(await dreams.claim(userId, new Date(), "2026-12-08", 3, 60_000), null); ok("no claim while dreaming was never switched on");
  const on = await dreams.setEnabled(userId, true);
  assert.equal(on.enabled, true); assert.ok(on.watermark); ok("switching on sets the watermark to now (old chats are not mined)");
  const conv = await chat.createConversation(userId, "dream");
  await chat.addMessage({ conversationId: conv.id, userId, role: "user", content: "I live in York.", model: null });
  await chat.addMessage({ conversationId: conv.id, userId, role: "assistant", content: "Noted.", model: "m" });
  const otherConv = await chat.createConversation(other.id, "x");
  await chat.addMessage({ conversationId: otherConv.id, userId: other.id, role: "user", content: "not yours", model: null });
  assert.deepEqual(await dreams.dueUsers(new Date()), [userId]); ok("dueUsers: switched on with new owner messages (the other user is off)");
  const msgs = await dreams.ownerMessagesSince(userId, on.watermark, 60);
  assert.deepEqual(msgs.map((m) => m.content), ["I live in York."]); ok("ownerMessagesSince: the owner's own messages only, after the watermark");
  const now = new Date();
  const claims = await Promise.all([dreams.claim(userId, now, "2026-12-08", 3, 60_000), dreams2.claim(userId, now, "2026-12-08", 3, 60_000)]);
  assert.equal(claims.filter(Boolean).length, 1); ok("claim racing from two pools: one wins");
  assert.deepEqual(await dreams.dueUsers(now), []); ok("a claimed owner is not due");
  await dreams.finish(userId, now, "2026-12-08", true, msgs[0]!.createdAt);
  assert.deepEqual(await dreams.dueUsers(new Date()), []); ok("finish moves the watermark: nothing new, not due");
  for (let i = 0; i < 2; i++) { assert.ok(await dreams.claim(userId, new Date(), "2026-12-08", 3, 60_000)); await dreams.finish(userId, new Date(), "2026-12-08", true, null); }
  assert.equal(await dreams.claim(userId, new Date(), "2026-12-08", 3, 60_000), null); ok("the day's cap holds at 3 counted runs");
  assert.ok(await dreams.claim(userId, new Date(), "2026-12-09", 3, 60_000)); await dreams.finish(userId, new Date(), "2026-12-09", true, null);
  assert.equal((await dreams.getState(userId))!.runsToday, 1); ok("a new day resets the count");

  const p = await dreams.addProposal({ userId, kind: "merge", memoryIds: [v3.id], content: "x", category: "fact", entity: null, reason: "r", source: { kind: "conversation" } });
  assert.deepEqual((await dreams.listProposals(userId, "pending", 10)).map((x) => x.id), [p.id]); ok("proposals are stored with memory_ids jsonb");
  const decided = await Promise.all([dreams.decide(p.id, userId, "accepted", new Date()), dreams2.decide(p.id, userId, "rejected", new Date())]);
  assert.equal(decided.filter(Boolean).length, 1); ok("decide racing from two pools: decided once");
  assert.equal(await dreams.decide(p.id, other.id, "accepted", new Date()), false); ok("another user can not decide it");

  // merges: several rows point at one memory; history and forgetting walk the whole tree
  const m1 = (await memory.remember({ userId, content: "Ana is my sister.", category: "person", status: "inferred", confidence: 0.6, source: { kind: "conversation" } })).memory;
  const m2 = (await memory.remember({ userId, content: "My sister is called Ana.", category: "person", status: "inferred", confidence: 0.6, source: { kind: "conversation" } })).memory;
  const merged = await memory.correct({ userId, id: m1.id, content: "The owner's sister is Ana.", status: "confirmed", confidence: 1, source: { kind: "owner" } });
  await store.markSuperseded([m2.id], merged.id, userId);
  assert.deepEqual((await store.previousVersions(merged.id, userId)).map((m) => m.id).sort(), [m1.id, m2.id].sort()); ok("previousVersions follows every branch of a merge");
  assert.equal(await store.deleteChain(merged.id, userId), 3); ok("forgetting a merged memory deletes its sources too");
}

await second.close();
await close();
console.log("all live checks passed");
