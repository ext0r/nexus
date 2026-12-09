import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import type { AppConfig } from "../../config/env.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import { type EventFields, exchangeCalendarCode, googleCalendarAuthUrl, googleCalendarConfigured, signCalendarState, verifyCalendarState } from "./google.js";
import type { CalendarService } from "./service.js";
import type { CalendarEventRecord, CalendarStore } from "./store.js";

const EventBody = Type.Object(
  {
    title: Type.String({ minLength: 1, maxLength: 200 }),
    location: Type.Optional(Type.String({ maxLength: 200 })),
    notes: Type.Optional(Type.String({ maxLength: 2000 })),
    allDay: Type.Boolean(),
    start: Type.String({ minLength: 10, maxLength: 40 }),
    end: Type.String({ minLength: 10, maxLength: 40 })
  },
  { additionalProperties: false }
);
type EventInput = { title: string; location?: string; notes?: string; allDay: boolean; start: string; end: string };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** Checks and normalises an event: all-day as dates (end exclusive), timed as ISO instants; end after start. */
export function eventFields(b: EventInput): EventFields {
  const fail = (msg: string) => {
    throw new AppHttpError(400, "CALENDAR_EVENT_INVALID", msg);
  };
  const base = { title: b.title.trim(), location: b.location?.trim() || null, notes: b.notes?.trim() || null };
  if (!base.title) fail("The event needs a title.");
  if (b.allDay) {
    if (!DATE.test(b.start) || !DATE.test(b.end) || Number.isNaN(Date.parse(b.start)) || Number.isNaN(Date.parse(b.end))) fail("All-day events take dates (YYYY-MM-DD).");
    const span = Date.parse(b.end) - Date.parse(b.start);
    if (span < DAY_MS || span > 366 * DAY_MS) fail("An all-day event ends 1 to 366 days after it starts (the end date is not included).");
    return { ...base, allDay: true, start: b.start, end: b.end };
  }
  const s = Date.parse(b.start);
  const e = Date.parse(b.end);
  if (DATE.test(b.start) || Number.isNaN(s) || Number.isNaN(e)) fail("Timed events take a date and time.");
  if (e <= s || e - s > 31 * DAY_MS) fail("A timed event ends after it starts, within 31 days.");
  return { ...base, allDay: false, start: new Date(s).toISOString(), end: new Date(e).toISOString() };
}

const view = (e: CalendarEventRecord) => ({
  id: e.id,
  title: e.title,
  location: e.location,
  notes: e.notes,
  allDay: e.allDay,
  start: e.start,
  end: e.end,
  source: e.accountId ? "google" : "nexus",
  pending: e.syncState.startsWith("pending")
});

export function registerCalendarRoutes(
  app: FastifyInstance,
  deps: { config: AppConfig; authRepo: AuthRepository; service: CalendarService; store: CalendarStore; exchange?: typeof exchangeCalendarCode }
): void {
  const { config, service, store } = deps;
  const exchange = deps.exchange ?? exchangeCalendarCode;
  const requireClient = requireScopes(config, deps.authRepo, ["client:full"]);
  const kick = (userId: string) => void service.sync(userId).catch(() => undefined); // changes go to Google right away when it answers

  app.get("/api/v1/calendar", { preHandler: requireClient }, async (request) => {
    const a = await store.getAccount(request.auth!.userId);
    return {
      googleAvailable: googleCalendarConfigured(config),
      google: a ? { email: a.emailAddress, status: a.status, lastError: a.lastError, lastSyncedAt: a.lastSyncedAt?.toISOString() ?? null } : null
    };
  });

  app.get(
    "/api/v1/calendar/events",
    { preHandler: requireClient, schema: { querystring: Type.Object({ from: Type.String({ maxLength: 40 }), to: Type.String({ maxLength: 40 }) }) } },
    async (request) => {
      const q = request.query as { from: string; to: string };
      const from = new Date(q.from);
      const to = new Date(q.to);
      if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from || to.getTime() - from.getTime() > 400 * DAY_MS) {
        throw new AppHttpError(400, "CALENDAR_RANGE_INVALID", "Ask for a range of up to 400 days.");
      }
      return { events: (await service.list(request.auth!.userId, from, to)).map(view) };
    }
  );

  app.post("/api/v1/calendar/events", { preHandler: requireClient, schema: { body: EventBody } }, async (request, reply) => {
    const userId = request.auth!.userId;
    const e = await service.create(userId, eventFields(request.body as EventInput));
    kick(userId);
    return reply.code(201).send({ event: view(e) });
  });

  app.put("/api/v1/calendar/events/:id", { preHandler: requireClient, schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }), body: EventBody } }, async (request) => {
    const userId = request.auth!.userId;
    const e = await service.update(userId, (request.params as { id: string }).id, eventFields(request.body as EventInput));
    if (!e) throw new AppHttpError(404, "CALENDAR_EVENT_NOT_FOUND", "No such event.");
    kick(userId);
    return { event: view(e) };
  });

  app.delete("/api/v1/calendar/events/:id", { preHandler: requireClient, schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }) } }, async (request, reply) => {
    const userId = request.auth!.userId;
    if (!(await service.remove(userId, (request.params as { id: string }).id))) throw new AppHttpError(404, "CALENDAR_EVENT_NOT_FOUND", "No such event.");
    kick(userId);
    return reply.code(204).send();
  });

  app.post("/api/v1/calendar/sync", { preHandler: requireClient, config: { rateLimit: { max: 6, timeWindow: "1 minute" } } }, async (request) => ({
    outcome: await service.sync(request.auth!.userId)
  }));

  app.post("/api/v1/calendar/google/start", { preHandler: requireClient }, async (request) => {
    if (!googleCalendarConfigured(config)) throw new AppHttpError(503, "CALENDAR_GOOGLE_UNAVAILABLE", "Google sign-in is not set up on this server.");
    return { authorizationUrl: googleCalendarAuthUrl(config, await signCalendarState(request.auth!.userId, config.JWT_ACCESS_SECRET)) };
  });

  const back = (outcome: string) => `/dashboard?${new URLSearchParams({ view: "calendar", calendar: outcome }).toString()}`;
  app.get(
    "/api/v1/calendar/google/callback",
    { schema: { querystring: Type.Object({ code: Type.Optional(Type.String({ maxLength: 2048 })), state: Type.Optional(Type.String({ maxLength: 2048 })), error: Type.Optional(Type.String({ maxLength: 200 })) }) } },
    async (request, reply) => {
      const { code, state, error } = request.query as { code?: string; state?: string; error?: string };
      if (error || !code || !state) return reply.redirect(back(error === "access_denied" ? "cancelled" : "error"));
      let userId: string;
      try {
        userId = await verifyCalendarState(state, config.JWT_ACCESS_SECRET);
      } catch {
        return reply.redirect(back("expired"));
      }
      try {
        const got = await exchange(config, code);
        await service.saveGoogle(userId, got.emailAddress, got.credentials);
      } catch (err) {
        request.log.warn({ errMessage: err instanceof Error ? err.message : "exchange failed" }, "calendar sign-in failed");
        return reply.redirect(back("error"));
      }
      await deps.authRepo.appendSecurityEvent({ actorType: "user", actorId: userId, eventType: "calendar_connected", ipAddress: request.ip, metadata: { provider: "google" } });
      kick(userId);
      return reply.redirect(back("connected"));
    }
  );

  app.delete("/api/v1/calendar/google", { preHandler: requireClient }, async (request, reply) => {
    const userId = request.auth!.userId;
    await store.removeAccount(userId);
    await deps.authRepo.appendSecurityEvent({ actorType: "user", actorId: userId, eventType: "calendar_disconnected", ipAddress: request.ip, metadata: { provider: "google" } });
    return reply.code(204).send();
  });
}
