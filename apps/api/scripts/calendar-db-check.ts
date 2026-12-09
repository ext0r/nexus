// Exercises DrizzleCalendarStore on a THROWAWAY Postgres (never production): migration 0023, events, lease, sync merge.
// Usage: npx tsx scripts/calendar-db-check.ts postgresql://user:pass@host:port/db
import assert from "node:assert/strict";
import { createDbClient } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrate.js";
import { users } from "../src/db/schema.js";
import { DrizzleCalendarStore } from "../src/modules/calendar/store.js";

const url = process.argv[2]!;
await runMigrations(url);
const client = createDbClient(url);
const db = client.db;
const ok = (what: string) => console.log("PASS", what);
const [u] = await db.insert(users).values({ username: "cal", displayName: "Cal", passwordHash: "x", totpSecretEnc: "x" }).returning();
const userId = u!.id;
const store = new DrizzleCalendarStore(db);
const store2 = new DrizzleCalendarStore(createDbClient(url).db);

const local = await store.createEvent(userId, null, { title: "Dentist", location: null, notes: null, allDay: false, start: "2026-12-10T13:00:00.000Z", end: "2026-12-10T14:00:00.000Z" }, "local");
const trip = await store.createEvent(userId, null, { title: "Trip", location: "Valencia", notes: null, allDay: true, start: "2026-12-24", end: "2026-12-27" }, "local");
assert.deepEqual([trip.start, trip.end], ["2026-12-24", "2026-12-27"]); ok("all-day events come back as the same dates");
assert.equal(local.start, "2026-12-10T13:00:00.000Z"); ok("timed events come back as the same instant");
const dec = await store.listEvents(userId, new Date("2026-12-01T00:00:00Z"), new Date("2026-12-31T00:00:00Z"));
assert.deepEqual(dec.map((e) => e.title), ["Dentist", "Trip"]); ok("listEvents orders timed and all-day together");
assert.deepEqual((await store.listEvents(userId, new Date("2026-12-26T04:00:00Z"), new Date("2026-12-27T04:00:00Z"))).map((e) => e.title), ["Trip"]); ok("an all-day event shows on its last day in a GMT-4 window");
assert.equal((await store.listEvents(userId, new Date("2026-12-11T00:00:00Z"), new Date("2026-12-20T00:00:00Z"))).length, 0); ok("events outside the range are not listed");

const a = await store.saveAccount(userId, "owner@example.com", "enc1");
const again = await store.saveAccount(userId, "owner@example.com", "enc2");
assert.equal(again.id, a.id); assert.equal(again.credentialsEnc, "enc2"); ok("signing in again replaces the one account");
const now = new Date();
const claims = await Promise.all([store.claimSync(a.id, now, 60_000), store2.claimSync(a.id, now, 60_000)]);
assert.equal(claims.filter(Boolean).length, 1); ok("sync lease racing from two pools: one wins");
await store.releaseSync(a.id);
assert.equal(await store.claimSync(a.id, now, 60_000), true); ok("a released lease can be claimed");

await store.applyRemote(userId, a.id, { id: "g1", cancelled: false, title: "Standup", location: null, notes: null, allDay: false, start: "2026-12-09T13:00:00.000Z", end: "2026-12-09T13:15:00.000Z" });
await store.applyRemote(userId, a.id, { id: "g1", cancelled: false, title: "Standup (moved)", location: null, notes: null, allDay: false, start: "2026-12-09T14:00:00.000Z", end: "2026-12-09T14:15:00.000Z" });
let synced = (await store.listEvents(userId, new Date("2026-12-09T00:00:00Z"), new Date("2026-12-10T00:00:00Z"))).filter((e) => e.externalId === "g1");
assert.equal(synced.length, 1); assert.equal(synced[0]!.title, "Standup (moved)"); ok("applyRemote upserts by Google's id");
await store.updateEvent(synced[0]!.id, { title: "Mine", syncState: "pending_update" });
await store.applyRemote(userId, a.id, { id: "g1", cancelled: false, title: "Theirs", location: null, notes: null, allDay: false, start: "2026-12-09T14:00:00.000Z", end: "2026-12-09T14:15:00.000Z" });
assert.equal((await store.getEvent(synced[0]!.id, userId))!.title, "Mine"); ok("an unpushed change is not overwritten");
assert.deepEqual((await store.pendingEvents(a.id)).map((e) => e.title), ["Mine"]); ok("pendingEvents lists unpushed changes");
await store.updateEvent(synced[0]!.id, { syncState: "synced" });
await store.applyRemote(userId, a.id, { id: "g1", cancelled: true, title: "", location: null, notes: null, allDay: false, start: "", end: "" });
assert.equal(await store.getEvent(synced[0]!.id, userId), null); ok("a cancelled Google event is removed");

await store.applyRemote(userId, a.id, { id: "g2", cancelled: false, title: "Kept", location: null, notes: null, allDay: true, start: "2026-12-12", end: "2026-12-13" });
const gone = await store.createEvent(userId, a.id, { title: "Deleting", location: null, notes: null, allDay: true, start: "2026-12-14", end: "2026-12-15" }, "pending_delete");
await store.removeAccount(userId);
assert.equal(await store.getAccount(userId), null);
assert.equal(await store.getEvent(gone.id, userId), null);
const kept = (await store.listEvents(userId, new Date("2026-12-01T00:00:00Z"), new Date("2026-12-31T00:00:00Z"))).find((e) => e.title === "Kept")!;
assert.equal(kept.accountId, null); assert.equal(kept.syncState, "local"); ok("disconnecting keeps events as Nexus's own and drops pending deletes");

await db.delete(users);
assert.equal((await store.listEvents(userId, new Date("2026-01-01T00:00:00Z"), new Date("2027-01-01T00:00:00Z"))).length, 0); ok("deleting the user deletes the calendar");
await client.pool.end();
process.exit(0);
