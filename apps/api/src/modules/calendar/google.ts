import { SignJWT, jwtVerify } from "jose";
import type { AppConfig } from "../../config/env.js";

/** Google Calendar for one owner: the primary calendar's events, through the calendar.events scope only. */

export const GOOGLE_CALENDAR_SCOPES = ["https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/userinfo.email"];
const API = "https://www.googleapis.com/calendar/v3/calendars/primary/events";

export interface GoogleCredentials {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // ms
}

/** An event as Google and Nexus both describe it. Timed: ISO date-times. All day: YYYY-MM-DD, end exclusive. */
export interface EventFields {
  title: string;
  location: string | null;
  notes: string | null;
  allDay: boolean;
  start: string;
  end: string;
}

export interface GoogleEvent extends EventFields {
  id: string;
  cancelled: boolean;
}

export class GoogleCalendarError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** the refresh token no longer works: the owner must sign in again */
    readonly signInAgain = false
  ) {
    super(message);
  }
}

export const calendarCallbackUrl = (config: AppConfig) => `${config.API_PUBLIC_URL.replace(/\/+$/, "")}/api/v1/calendar/google/callback`;
export const googleCalendarConfigured = (config: AppConfig) => Boolean(config.GMAIL_CLIENT_ID && config.GMAIL_CLIENT_SECRET);

export async function signCalendarState(userId: string, secret: string): Promise<string> {
  return new SignJWT({ purpose: "calendar_oauth" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuer("nexus-api")
    .setAudience("nexus-calendar-oauth")
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(new TextEncoder().encode(secret));
}

export async function verifyCalendarState(state: string, secret: string): Promise<string> {
  const { payload } = await jwtVerify(state, new TextEncoder().encode(secret), { issuer: "nexus-api", audience: "nexus-calendar-oauth" });
  if (typeof payload.sub !== "string" || payload.purpose !== "calendar_oauth") throw new Error("Invalid calendar OAuth state.");
  return payload.sub;
}

export function googleCalendarAuthUrl(config: AppConfig, state: string): string {
  const params = new URLSearchParams({
    client_id: config.GMAIL_CLIENT_ID,
    redirect_uri: calendarCallbackUrl(config),
    response_type: "code",
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "false",
    scope: GOOGLE_CALENDAR_SCOPES.join(" "),
    state
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

async function tokenRequest(config: AppConfig, body: Record<string, string>, fetchImpl: typeof fetch) {
  const res = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: config.GMAIL_CLIENT_ID, client_secret: config.GMAIL_CLIENT_SECRET, ...body }),
    signal: AbortSignal.timeout(15_000)
  });
  const json = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string; scope?: string };
  if (!res.ok || !json.access_token) throw new GoogleCalendarError(`Google sign-in failed (${res.status}${json.error ? `, ${json.error}` : ""}).`, res.status, json.error === "invalid_grant");
  return json;
}

export async function exchangeCalendarCode(config: AppConfig, code: string, fetchImpl: typeof fetch = fetch): Promise<{ emailAddress: string; credentials: GoogleCredentials }> {
  const t = await tokenRequest(config, { code, grant_type: "authorization_code", redirect_uri: calendarCallbackUrl(config) }, fetchImpl);
  if (!t.refresh_token) throw new GoogleCalendarError("Google gave no refresh token.", 400);
  if (t.scope && !t.scope.includes("calendar.events")) throw new GoogleCalendarError("Calendar access was not granted.", 403);
  const who = await fetchImpl("https://www.googleapis.com/oauth2/v2/userinfo", { headers: { Authorization: `Bearer ${t.access_token}` }, signal: AbortSignal.timeout(15_000) });
  const profile = (await who.json().catch(() => ({}))) as { email?: string };
  return {
    emailAddress: profile.email ?? "Google Calendar",
    credentials: { accessToken: t.access_token!, refreshToken: t.refresh_token, expiresAt: Date.now() + (t.expires_in ?? 3600) * 1000 }
  };
}

export async function refreshCalendarToken(config: AppConfig, c: GoogleCredentials, fetchImpl: typeof fetch = fetch): Promise<GoogleCredentials> {
  const t = await tokenRequest(config, { refresh_token: c.refreshToken, grant_type: "refresh_token" }, fetchImpl);
  return { accessToken: t.access_token!, refreshToken: t.refresh_token ?? c.refreshToken, expiresAt: Date.now() + (t.expires_in ?? 3600) * 1000 };
}

interface RawEvent {
  id?: string;
  status?: string;
  summary?: string;
  location?: string;
  description?: string;
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
}

export function fromGoogle(e: RawEvent): GoogleEvent | null {
  if (!e.id) return null;
  if (e.status === "cancelled") return { id: e.id, cancelled: true, title: "", location: null, notes: null, allDay: false, start: "", end: "" };
  const allDay = Boolean(e.start?.date);
  const start = allDay ? e.start?.date : e.start?.dateTime;
  const end = allDay ? e.end?.date : e.end?.dateTime;
  if (!start || !end) return null;
  return {
    id: e.id,
    cancelled: false,
    title: (e.summary ?? "").slice(0, 200) || "(no title)",
    location: e.location?.slice(0, 200) || null,
    notes: e.description?.slice(0, 2000) || null,
    allDay,
    start: allDay ? start : new Date(start).toISOString(),
    end: allDay ? end : new Date(end).toISOString()
  };
}

export function toGoogle(f: EventFields): Record<string, unknown> {
  const when = (v: string) => (f.allDay ? { date: v } : { dateTime: v });
  return { summary: f.title, location: f.location ?? "", description: f.notes ?? "", start: when(f.start), end: when(f.end) };
}

export class GoogleCalendarClient {
  constructor(
    private readonly accessToken: string,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  private async call(method: string, url: string, body?: unknown): Promise<unknown> {
    const res = await this.fetchImpl(url, {
      method,
      headers: { Authorization: `Bearer ${this.accessToken}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(20_000)
    });
    if (res.status === 204) return null;
    const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    if (!res.ok) throw new GoogleCalendarError(`Google Calendar answered ${res.status}${json.error?.message ? `: ${json.error.message}` : ""}.`, res.status);
    return json;
  }

  /**
   * Changes since the sync token, or (without one) every event from 30 days back to a year ahead. 410: the token
   * expired and the caller starts over. Recurring events come as their single occurrences.
   */
  async changes(syncToken: string | null, now: Date): Promise<{ events: GoogleEvent[]; nextSyncToken: string | null }> {
    const events: GoogleEvent[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < 40; page++) {
      const q = new URLSearchParams({ singleEvents: "true", maxResults: "250" });
      if (syncToken) q.set("syncToken", syncToken);
      else {
        q.set("timeMin", new Date(now.getTime() - 30 * 86_400_000).toISOString());
        q.set("timeMax", new Date(now.getTime() + 365 * 86_400_000).toISOString());
      }
      if (pageToken) q.set("pageToken", pageToken);
      const res = (await this.call("GET", `${API}?${q.toString()}`)) as { items?: RawEvent[]; nextPageToken?: string; nextSyncToken?: string };
      for (const raw of res.items ?? []) {
        const e = fromGoogle(raw);
        if (e) events.push(e);
      }
      if (!res.nextPageToken) return { events, nextSyncToken: res.nextSyncToken ?? null };
      pageToken = res.nextPageToken;
    }
    return { events, nextSyncToken: null }; // too many pages: the next run starts over
  }

  async insert(f: EventFields): Promise<string> {
    const res = (await this.call("POST", API, toGoogle(f))) as { id?: string };
    if (!res?.id) throw new GoogleCalendarError("Google Calendar gave no event id.", 502);
    return res.id;
  }

  async patch(externalId: string, f: EventFields): Promise<void> {
    await this.call("PATCH", `${API}/${encodeURIComponent(externalId)}`, toGoogle(f));
  }

  async remove(externalId: string): Promise<void> {
    try {
      await this.call("DELETE", `${API}/${encodeURIComponent(externalId)}`);
    } catch (err) {
      if (err instanceof GoogleCalendarError && (err.status === 404 || err.status === 410)) return; // already gone
      throw err;
    }
  }
}
