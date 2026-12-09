import { describe, expect, it } from "vitest";
import { buildApp } from "../../../app.js";
import { loadConfig } from "../../../config/env.js";
import { decryptSecret, encryptSecret } from "../../../crypto/encryption.js";
import { InMemoryAuthRepository } from "../../../test/in-memory-auth-repository.js";
import { InMemoryCalendarStore } from "../../../test/in-memory-calendar.js";
import { InMemoryNotificationRepository } from "../../../test/in-memory-notification-repository.js";
import { fromGoogle, type GoogleCredentials } from "../google.js";
import { eventFields } from "../routes.js";
import { CalendarService } from "../service.js";

const KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const config = loadConfig({
  NODE_ENV: "test", LOG_LEVEL: "silent", DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x",
  JWT_ACCESS_SECRET: "test-access-secret-minimum-32-characters-long", JWT_REFRESH_SECRET: "test-refresh-secret-minimum-32-characters-long",
  NEXUS_ENCRYPTION_KEY: KEY, API_PUBLIC_URL: "https://nexus.example.com", GMAIL_CLIENT_ID: "cid", GMAIL_CLIENT_SECRET: "csecret"
});

/** Google Calendar's primary calendar, as far as Nexus uses it. */
class FakeGoogle {
  events = new Map<string, Record<string, unknown>>();
  calls: string[] = [];
  syncTokenExpired = false;
  refreshFails = false;
  private seq = 0;
  private changedSince = new Set<string>();

  fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const method = init?.method ?? "GET";
    this.calls.push(`${method} ${u.pathname}${u.searchParams.has("syncToken") ? "?sync" : ""}`);
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (u.hostname === "oauth2.googleapis.com") {
      return this.refreshFails ? json({ error: "invalid_grant" }, 400) : json({ access_token: "fresh-token", expires_in: 3600 });
    }
    const id = decodeURIComponent(u.pathname.split("/events/")[1] ?? "");
    if (method === "POST") {
      const ev = { ...(JSON.parse(String(init!.body)) as object), id: `g${++this.seq}`, status: "confirmed" };
      this.events.set(ev.id, ev);
      return json(ev);
    }
    if (method === "PATCH") {
      this.events.set(id, { ...this.events.get(id), ...(JSON.parse(String(init!.body)) as object) });
      return json(this.events.get(id));
    }
    if (method === "DELETE") {
      this.events.delete(id);
      return new Response(null, { status: 204 });
    }
    if (u.searchParams.has("syncToken")) {
      if (this.syncTokenExpired) return json({ error: { message: "Sync token is no longer valid" } }, 410);
      const items = [...this.changedSince].map((k) => this.events.get(k) ?? { id: k, status: "cancelled" });
      this.changedSince.clear();
      return json({ items, nextSyncToken: "tok2" });
    }
    this.changedSince.clear();
    return json({ items: [...this.events.values()], nextSyncToken: "tok1" });
  }) as typeof fetch;

  /** the owner changes something in Google itself */
  edit(id: string, ev: Record<string, unknown> | null) {
    if (ev) this.events.set(id, { id, status: "confirmed", ...ev });
    else this.events.delete(id);
    this.changedSince.add(id);
  }
}

const creds = (expiresAt = Date.now() + 3600_000): GoogleCredentials => ({ accessToken: "tok", refreshToken: "refresh-secret", expiresAt });

async function connected(google = new FakeGoogle()) {
  const store = new InMemoryCalendarStore();
  const service = new CalendarService(config, store, google.fetch);
  await service.saveGoogle("u1", "owner@example.com", creds());
  return { store, service, google };
}

describe("calendar events", () => {
  it("keeps all-day events as dates and timed ones as instants, and refuses bad ones", () => {
    expect(eventFields({ title: " Trip ", allDay: true, start: "2026-12-24", end: "2026-12-27" })).toEqual({ title: "Trip", location: null, notes: null, allDay: true, start: "2026-12-24", end: "2026-12-27" });
    expect(eventFields({ title: "Call", allDay: false, start: "2026-12-09T10:00:00-04:00", end: "2026-12-09T10:30:00-04:00" })).toMatchObject({ start: "2026-12-09T14:00:00.000Z", end: "2026-12-09T14:30:00.000Z" });
    for (const bad of [
      { title: "x", allDay: true, start: "2026-12-24", end: "2026-12-24" },
      { title: "x", allDay: true, start: "2026-12-24T10:00", end: "2026-12-25" },
      { title: "x", allDay: false, start: "2026-12-09T10:00:00Z", end: "2026-12-09T09:00:00Z" },
      { title: "x", allDay: false, start: "2026-12-09", end: "2026-12-10" },
      { title: "   ", allDay: true, start: "2026-12-24", end: "2026-12-25" }
    ]) expect(() => eventFields(bad)).toThrow();
  });

  it("reads Google's all-day events as dates, never as UTC midnights", () => {
    expect(fromGoogle({ id: "a", summary: "Holiday", start: { date: "2026-12-25" }, end: { date: "2026-12-26" } })).toMatchObject({ allDay: true, start: "2026-12-25", end: "2026-12-26" });
    expect(fromGoogle({ id: "b", start: { dateTime: "2026-12-09T10:00:00-04:00" }, end: { dateTime: "2026-12-09T11:00:00-04:00" } })).toMatchObject({ title: "(no title)", allDay: false, start: "2026-12-09T14:00:00.000Z" });
    expect(fromGoogle({ id: "c", status: "cancelled" })).toMatchObject({ cancelled: true });
  });

  it("without Google, events are Nexus's own and stay on the server", async () => {
    const store = new InMemoryCalendarStore();
    const service = new CalendarService(config, store);
    const e = await service.create("u1", eventFields({ title: "Dentist", allDay: false, start: "2026-12-10T13:00:00Z", end: "2026-12-10T14:00:00Z" }));
    expect(e).toMatchObject({ syncState: "local", accountId: null });
    expect(await service.sync("u1")).toBe("no_account");
    expect(await service.list("u1", new Date("2026-12-10T00:00:00Z"), new Date("2026-12-11T00:00:00Z"))).toHaveLength(1);
  });
});

describe("syncing with Google", () => {
  it("first sync copies Google's events; changes in Nexus go to Google; changes in Google come back", async () => {
    const google = new FakeGoogle();
    google.edit("x1", { summary: "Standup", start: { dateTime: "2026-12-09T13:00:00Z" }, end: { dateTime: "2026-12-09T13:15:00Z" } });
    const { store, service } = await connected(google);
    expect(await service.sync("u1")).toBe("synced");
    const range = [new Date("2026-12-01T00:00:00Z"), new Date("2026-12-31T00:00:00Z")] as const;
    expect((await service.list("u1", ...range)).map((e) => e.title)).toEqual(["Standup"]);

    // made in Nexus: saved first, then pushed
    const made = await service.create("u1", eventFields({ title: "Trip", allDay: true, start: "2026-12-24", end: "2026-12-27" }));
    expect(made.syncState).toBe("pending_create");
    await service.sync("u1");
    const pushed = (await store.getEvent(made.id, "u1"))!;
    expect(pushed).toMatchObject({ syncState: "synced", externalId: "g1" });
    expect(google.events.get("g1")).toMatchObject({ summary: "Trip", start: { date: "2026-12-24" }, end: { date: "2026-12-27" } });

    await service.update("u1", made.id, eventFields({ title: "Trip to Valencia", allDay: true, start: "2026-12-24", end: "2026-12-28" }));
    await service.sync("u1");
    expect(google.events.get("g1")).toMatchObject({ summary: "Trip to Valencia", end: { date: "2026-12-28" } });

    // changed and deleted in Google itself
    google.edit("x1", { summary: "Standup (moved)", start: { dateTime: "2026-12-09T14:00:00Z" }, end: { dateTime: "2026-12-09T14:15:00Z" } });
    await service.sync("u1");
    expect((await service.list("u1", ...range)).map((e) => e.title)).toContain("Standup (moved)");
    google.edit("x1", null);
    await service.sync("u1");
    expect((await service.list("u1", ...range)).map((e) => e.title)).toEqual(["Trip to Valencia"]);

    await service.remove("u1", made.id);
    expect(await service.list("u1", ...range)).toHaveLength(0); // gone at once in Nexus
    await service.sync("u1");
    expect(google.events.has("g1")).toBe(false);
    expect(store.events.size).toBe(0);
  });

  it("an unpushed change in Nexus is not overwritten by Google's older copy", async () => {
    const google = new FakeGoogle();
    google.edit("x1", { summary: "Lunch", start: { dateTime: "2026-12-09T16:00:00Z" }, end: { dateTime: "2026-12-09T17:00:00Z" } });
    const { store, service } = await connected(google);
    await service.sync("u1");
    const [lunch] = [...store.events.values()];
    await store.updateEvent(lunch!.id, { title: "Lunch with Ana", syncState: "pending_update" });
    google.edit("x1", { summary: "Lunch (old)", start: { dateTime: "2026-12-09T16:00:00Z" }, end: { dateTime: "2026-12-09T17:00:00Z" } });
    const shortLived = new CalendarService(config, store, (async (u: string | URL, i?: RequestInit) => {
      if (i?.method === "PATCH") return new Response("{}", { status: 503 }); // the push fails this time
      return google.fetch(u, i);
    }) as typeof fetch);
    expect(await shortLived.sync("u1")).toBe("failed");
    expect((await store.getEvent(lunch!.id, "u1"))!.title).toBe("Lunch with Ana");
    expect(await service.sync("u1")).toBe("synced");
    expect(google.events.get("x1")).toMatchObject({ summary: "Lunch with Ana" });
  });

  it("an expired sync token starts over; an expired access token is refreshed and kept encrypted", async () => {
    const google = new FakeGoogle();
    google.edit("x1", { summary: "A", start: { date: "2026-12-10" }, end: { date: "2026-12-11" } });
    const store = new InMemoryCalendarStore();
    const service = new CalendarService(config, store, google.fetch);
    await service.saveGoogle("u1", "owner@example.com", creds(Date.now() - 1000));
    await service.sync("u1");
    expect(google.calls[0]).toBe("POST /token");
    const account = (await store.getAccount("u1"))!;
    expect(account.credentialsEnc).not.toContain("fresh-token");
    expect(JSON.parse(decryptSecret(account.credentialsEnc, KEY))).toMatchObject({ accessToken: "fresh-token", refreshToken: "refresh-secret" });

    google.edit("x2", { summary: "B", start: { date: "2026-12-12" }, end: { date: "2026-12-13" } });
    google.syncTokenExpired = true;
    google.calls = [];
    expect(await service.sync("u1")).toBe("synced");
    expect(google.calls).toEqual(["GET /calendar/v3/calendars/primary/events?sync", "GET /calendar/v3/calendars/primary/events"]);
    expect([...store.events.values()].map((e) => e.title).sort()).toEqual(["A", "B"]);
  });

  it("a revoked Google sign-in is reported as needing a new sign-in, and the events stay", async () => {
    const google = new FakeGoogle();
    google.edit("x1", { summary: "Kept", start: { date: "2026-12-10" }, end: { date: "2026-12-11" } });
    const store = new InMemoryCalendarStore();
    const service = new CalendarService(config, store, google.fetch);
    await service.saveGoogle("u1", "owner@example.com", creds());
    await service.sync("u1");
    await store.updateAccount((await store.getAccount("u1"))!.id, { credentialsEnc: encryptSecret(JSON.stringify(creds(Date.now() - 1000)), KEY) });
    google.refreshFails = true;
    expect(await service.sync("u1")).toBe("failed");
    expect(await store.getAccount("u1")).toMatchObject({ status: "error", lastError: "Google needs you to sign in again." });
    expect(store.events.size).toBe(1);
  });

  it("an event edited in Nexus but deleted in Google meanwhile is put back, and syncing carries on", async () => {
    const google = new FakeGoogle();
    google.edit("x1", { summary: "Lunch", start: { date: "2026-12-10" }, end: { date: "2026-12-11" } });
    const { store, service } = await connected(google);
    await service.sync("u1");
    const [lunch] = [...store.events.values()];
    await service.update("u1", lunch!.id, eventFields({ title: "Lunch moved", allDay: true, start: "2026-12-11", end: "2026-12-12" }));
    google.events.delete("x1"); // gone in Google; PATCH now answers 404
    const patch404 = (async (u: string | URL, i?: RequestInit) =>
      i?.method === "PATCH" ? new Response(JSON.stringify({ error: { message: "Not Found" } }), { status: 404 }) : google.fetch(u, i)) as typeof fetch;
    google.edit("x9", { summary: "New in Google", start: { date: "2026-12-15" }, end: { date: "2026-12-16" } });
    expect(await new CalendarService(config, store, patch404).sync("u1")).toBe("synced");
    expect(await store.getEvent(lunch!.id, "u1")).toMatchObject({ title: "Lunch moved", syncState: "synced", externalId: "g1" });
    expect(google.events.get("g1")).toMatchObject({ summary: "Lunch moved" });
    expect([...store.events.values()].map((e) => e.title)).toContain("New in Google");
  });

  it("only one sync runs at a time", async () => {
    const { service } = await connected();
    const [a, b] = await Promise.all([service.sync("u1"), service.sync("u1")]);
    expect([a, b].sort()).toEqual(["busy", "synced"]);
  });

  it("disconnecting keeps every event as Nexus's own", async () => {
    const google = new FakeGoogle();
    google.edit("x1", { summary: "Kept", start: { date: "2026-12-10" }, end: { date: "2026-12-11" } });
    const { store, service } = await connected(google);
    await service.sync("u1");
    await store.removeAccount("u1");
    expect([...store.events.values()]).toMatchObject([{ title: "Kept", accountId: null, externalId: null, syncState: "local" }]);
  });
});

describe("calendar routes", () => {
  it("signed in only; Google sign-in carries a signed state and lands back on the calendar", async () => {
    const authRepo = new InMemoryAuthRepository();
    const store = new InMemoryCalendarStore();
    const google = new FakeGoogle();
    const app = await buildApp({
      config, authRepo, notificationRepo: new InMemoryNotificationRepository(), calendarStore: store, calendarFetch: google.fetch,
      healthChecker: { async checkDatabase() { return "ok"; }, async checkRedis() { return "ok"; } }
    });
    expect((await app.inject({ method: "GET", url: "/api/v1/calendar/events?from=2026-12-01T00:00:00Z&to=2026-12-31T00:00:00Z" })).statusCode).toBe(401);
    await app.inject({ method: "POST", url: "/api/v1/auth/bootstrap", payload: { username: "owner", displayName: "Owner", password: "StrongNexusPassword!2026" } });
    const login = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: "owner", password: "StrongNexusPassword!2026" } });
    const headers = { authorization: `Bearer ${login.json().accessToken as string}` };

    const made = await app.inject({ method: "POST", url: "/api/v1/calendar/events", headers, payload: { title: "Dentist", allDay: false, start: "2026-12-10T13:00:00Z", end: "2026-12-10T14:00:00Z" } });
    expect(made.statusCode, made.body).toBe(201);
    expect(made.json().event).toMatchObject({ title: "Dentist", source: "nexus", pending: false });
    expect((await app.inject({ method: "POST", url: "/api/v1/calendar/events", headers, payload: { title: "Bad", allDay: true, start: "2026-12-10", end: "2026-12-10" } })).statusCode).toBe(400);
    const list = await app.inject({ method: "GET", url: "/api/v1/calendar/events?from=2026-12-01T00:00:00Z&to=2026-12-31T00:00:00Z", headers });
    expect(list.json().events).toHaveLength(1);
    expect((await app.inject({ method: "GET", url: "/api/v1/calendar/events?from=2026-01-01T00:00:00Z&to=2027-12-31T00:00:00Z", headers })).statusCode).toBe(400);

    const start = await app.inject({ method: "POST", url: "/api/v1/calendar/google/start", headers });
    const auth = new URL(start.json().authorizationUrl as string);
    expect(auth.searchParams.get("redirect_uri")).toBe("https://nexus.example.com/api/v1/calendar/google/callback");
    expect(auth.searchParams.get("scope")).toContain("calendar.events");
    expect((await app.inject({ method: "GET", url: "/api/v1/calendar/google/callback?code=c&state=forged" })).headers.location).toBe("/dashboard?view=calendar&calendar=expired");
    expect((await app.inject({ method: "GET", url: "/api/v1/calendar/google/callback?error=access_denied" })).headers.location).toBe("/dashboard?view=calendar&calendar=cancelled");

    const status = await app.inject({ method: "GET", url: "/api/v1/calendar", headers });
    expect(status.json()).toEqual({ googleAvailable: true, google: null });
    const id = made.json().event.id as string;
    expect((await app.inject({ method: "DELETE", url: `/api/v1/calendar/events/${id}`, headers })).statusCode).toBe(204);
    expect(store.events.size).toBe(0);
    await app.close();
  });
});
