import { randomBytes } from "node:crypto";
import type { AppConfig } from "../../config/env.js";
import type { NotificationRecord, NotificationRepository } from "../notifications/notification.repository.js";
import type { NotificationDispatcher } from "../notifications/dispatcher.js";
import { synthesizeJarvis } from "../voice/routes.js";

/**
 * Jarvis phones the owner at fixed times (CALL_TIMES, default 12:30 and 17:00) and only when something
 * VERY urgent arrived since the last call: a package out for delivery, delivered or with an exception,
 * or an AI-flagged urgent email about a payment. Sign-in and security alerts never trigger a call.
 * The script is built from the items themselves (no model), so it cannot invent anything.
 */

export const CALL_AUDIO_PREFIX = "nexus:calls:audio:";
const LAST_CALL_PREFIX = "nexus:calls:last:";
const AUDIO_TTL_SECONDS = 3600;
const MAX_SPOKEN_ITEMS = 3;

/** The slice of ioredis the call job needs. */
export interface CallStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: "EX", seconds: number): Promise<unknown>;
}

export interface UrgentItem {
  kind: "delivery" | "payment";
  line: string;
  at: Date;
}

const PAYMENT = /\b(payment|paid|pay|invoice|bill|billing|charge[ds]?|declined|overdue|past due|due (today|tomorrow)|refund|transaction|direct debit|card ending|bank)\b/i;
const SECURITY = /\b(sign[- ]?in|log[- ]?in|login|security|verification code|verify|2-step|two[- ]factor|2fa|new device|password|suspicious|google account|one-time code|otp)\b/i;

export function pickUrgent(items: NotificationRecord[], since: Date): UrgentItem[] {
  const out: UrgentItem[] = [];
  for (const n of items) {
    if (n.createdAt <= since) continue;
    const text = `${n.title}\n${n.body}`;
    if (n.category === "package_delivered" || (n.category === "package_status" && /^(Out for Delivery|Delivery Exception):/.test(n.title))) {
      out.push({ kind: "delivery", line: deliveryLine(n.title), at: n.createdAt });
    } else if (n.category === "email_important" && n.title.startsWith("Urgent: ") && PAYMENT.test(text) && !SECURITY.test(text)) {
      out.push({ kind: "payment", line: paymentLine(n), at: n.createdAt });
    }
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

function deliveryLine(title: string): string {
  const [status, ...rest] = title.split(": ");
  const what = rest.join(": ").trim();
  if (status === "Delivered") return `${what} has been delivered.`;
  if (status === "Delivery Exception") return `There is a problem with the delivery of ${what}.`;
  return `${what} is out for delivery today.`;
}

function paymentLine(n: NotificationRecord): string {
  const from = n.title.replace(/^Urgent: /, "").replace(/<[^>]*>/g, "").trim();
  const subject = (n.body.split("\n")[0] ?? "").trim();
  return `An urgent payment email from ${spokenSender(from)}: ${subject || "no subject"}.`;
}

function spokenSender(from: string): string {
  const name = from.split("@")[0] ?? from;
  return name.replace(/[._-]+/g, " ").trim() || "an unknown sender";
}

export function callScript(items: UrgentItem[], now: Date, timeZone: string): string {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone }).format(now));
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const count = items.length === 1 ? "One matter needs" : `${items.length} matters need`;
  const spoken = items.slice(0, MAX_SPOKEN_ITEMS).map((i) => i.line).join(" ");
  const more = items.length > MAX_SPOKEN_ITEMS ? ` And ${items.length - MAX_SPOKEN_ITEMS} more in Nexus.` : "";
  return `${greeting}, sir. ${count} your attention. ${spoken}${more} That is all for now.`;
}

const E164 = /^\+[1-9]\d{6,14}$/;

export function callingConfigured(config: AppConfig): boolean {
  return (
    config.TWILIO_ACCOUNT_SID.length > 0 &&
    config.TWILIO_AUTH_TOKEN.length > 0 &&
    E164.test(config.TWILIO_FROM_NUMBER) &&
    E164.test(config.OWNER_PHONE_NUMBER)
  );
}

export async function placeTwilioCall(config: AppConfig, audioUrl: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const twiml = `<Response><Pause length="1"/><Play>${audioUrl}</Play></Response>`;
  const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(config.TWILIO_ACCOUNT_SID)}/Calls.json`, {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(`${config.TWILIO_ACCOUNT_SID}:${config.TWILIO_AUTH_TOKEN}`).toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams({ To: config.OWNER_PHONE_NUMBER, From: config.TWILIO_FROM_NUMBER, Twiml: twiml }),
    signal: AbortSignal.timeout(20_000)
  });
  const body = (await res.json().catch(() => ({}))) as { sid?: string; message?: string };
  if (!res.ok || !body.sid) throw new Error(`Twilio refused the call (${res.status}): ${body.message ?? "no details"}`);
  return body.sid;
}

export interface UrgentCallDeps {
  config: AppConfig;
  notificationRepo: Pick<NotificationRepository, "listNotifications">;
  dispatcher: Pick<NotificationDispatcher, "emit">;
  store: CallStore;
  userIds: string[];
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

/** One call window. Returns what happened per user, for logs and tests. */
export async function runUrgentCalls(deps: UrgentCallDeps): Promise<Array<{ userId: string; outcome: "nothing" | "called" | "test-mode"; script?: string }>> {
  const now = deps.now?.() ?? new Date();
  const results: Array<{ userId: string; outcome: "nothing" | "called" | "test-mode"; script?: string }> = [];
  for (const userId of deps.userIds) {
    const lastRaw = await deps.store.get(LAST_CALL_PREFIX + userId);
    const dayAgo = new Date(now.getTime() - 24 * 3600 * 1000);
    const since = lastRaw ? new Date(Math.max(Number(lastRaw), dayAgo.getTime())) : dayAgo;
    const recent = await deps.notificationRepo.listNotifications({ userId, unreadOnly: false, limit: 200 });
    const urgent = pickUrgent(recent, since);
    if (urgent.length === 0) {
      results.push({ userId, outcome: "nothing" });
      continue;
    }
    const script = callScript(urgent, now, deps.config.CALL_TZ);
    // whatever happens next, these items have been handled for this window and won't repeat
    await deps.store.set(LAST_CALL_PREFIX + userId, String(now.getTime()), "EX", 7 * 24 * 3600);

    if (!callingConfigured(deps.config)) {
      await deps.dispatcher.emit({
        userId,
        category: "ai_summary",
        priority: "normal",
        title: "Jarvis would have called you (test mode)",
        body: script,
        deepLink: null
      });
      results.push({ userId, outcome: "test-mode", script });
      continue;
    }

    const audio = await synthesizeJarvis(deps.config, script, deps.fetchImpl);
    const token = randomBytes(24).toString("hex");
    await deps.store.set(CALL_AUDIO_PREFIX + token, audio.toString("base64"), "EX", AUDIO_TTL_SECONDS);
    const audioUrl = `${deps.config.API_PUBLIC_URL.replace(/\/+$/, "")}/api/v1/calls/audio/${token}`;
    await placeTwilioCall(deps.config, audioUrl, deps.fetchImpl);
    results.push({ userId, outcome: "called", script });
  }
  return results;
}
