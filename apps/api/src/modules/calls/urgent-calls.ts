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
  return config.INFOBIP_API_KEY.length > 0 && /^https:\/\/[\w.-]+$/.test(config.INFOBIP_BASE_URL.replace(/\/+$/, "")) && E164.test(config.OWNER_PHONE_NUMBER);
}

/**
 * Calls the owner through Infobip's voice messages and plays the Jarvis clip. The destination is always
 * OWNER_PHONE_NUMBER: nothing in Nexus can make it call anyone else.
 */
export async function placeInfobipCall(config: AppConfig, audioUrl: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const message: Record<string, unknown> = {
    destinations: [{ to: config.OWNER_PHONE_NUMBER.replace(/^\+/, "") }],
    audioFileUrl: audioUrl,
    language: "en"
  };
  if (config.INFOBIP_FROM) message.from = config.INFOBIP_FROM.replace(/^\+/, "");
  const res = await fetchImpl(`${config.INFOBIP_BASE_URL.replace(/\/+$/, "")}/tts/3/advanced`, {
    method: "POST",
    headers: { Authorization: `App ${config.INFOBIP_API_KEY}`, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ messages: [message] }),
    signal: AbortSignal.timeout(20_000)
  });
  const body = (await res.json().catch(() => ({}))) as {
    messages?: Array<{ messageId?: string; status?: { groupName?: string; description?: string } }>;
    requestError?: { serviceException?: { text?: string } };
  };
  const sent = body.messages?.[0];
  if (!res.ok || !sent?.messageId || sent.status?.groupName === "REJECTED") {
    const why = sent?.status?.description ?? body.requestError?.serviceException?.text ?? "no details";
    throw new Error(`Infobip refused the call (${res.status}): ${why}`);
  }
  return sent.messageId;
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
    await placeInfobipCall(deps.config, audioUrl, deps.fetchImpl);
    results.push({ userId, outcome: "called", script });
  }
  return results;
}
