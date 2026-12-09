import type { AppConfig } from "../../config/env.js";
import type { NotificationRecord, NotificationRepository } from "../notifications/notification.repository.js";
import type { NotificationDispatcher } from "../notifications/dispatcher.js";

/**
 * Jarvis messages the owner at fixed times (CALL_TIMES, default 12:30 and 17:00) and only when something
 * VERY urgent arrived since the last message: a package out for delivery, delivered or with an exception,
 * or an AI-flagged urgent email about a payment. Sign-in and security alerts never count.
 * Every alert goes out as a push notification (ntfy / app), plus a text from the Infobip number when set.
 * The text is built from the items themselves (no model), so it cannot invent anything.
 */

const LAST_ALERT_PREFIX = "nexus:calls:last:";
const MAX_LISTED_ITEMS = 3;

/** The slice of ioredis the call job needs. */
export interface CallStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: "EX", seconds: number): Promise<unknown>;
}

export interface UrgentItem {
  kind: "delivery" | "payment";
  line: string;
  at: Date;
  /** worth a phone call: a delivery exception, or a payment that failed or is late. The rest is texted only. */
  superUrgent: boolean;
}

const SUPER_PAYMENT = /\b(declined|failed|failure|overdue|past due|final notice|suspend(ed|ion)?|collections?|disconnect(ed|ion)?|returned payment|insufficient funds|late fee)\b/i;

const PAYMENT = /\b(payment|paid|pay|invoice|bill|billing|charge[ds]?|declined|overdue|past due|due (today|tomorrow)|refund|transaction|direct debit|card ending|bank)\b/i;
const SECURITY = /\b(sign[- ]?in|log[- ]?in|login|security|verification code|verify|2-step|two[- ]factor|2fa|new device|password|suspicious|google account|one-time code|otp)\b/i;

export function pickUrgent(items: NotificationRecord[], since: Date): UrgentItem[] {
  const out: UrgentItem[] = [];
  for (const n of items) {
    if (n.createdAt <= since) continue;
    const text = `${n.title}\n${n.body}`;
    if (n.category === "package_delivered" || (n.category === "package_status" && /^(Out for Delivery|Delivery Exception):/.test(n.title))) {
      out.push({ kind: "delivery", line: deliveryLine(n.title), at: n.createdAt, superUrgent: n.title.startsWith("Delivery Exception:") });
    } else if (n.category === "email_important" && n.title.startsWith("Urgent: ") && PAYMENT.test(text) && !SECURITY.test(text)) {
      out.push({ kind: "payment", line: paymentLine(n), at: n.createdAt, superUrgent: SUPER_PAYMENT.test(text) });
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

export function alertText(items: UrgentItem[], now: Date, timeZone: string): string {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone }).format(now));
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const listed = items.slice(0, MAX_LISTED_ITEMS).map((i) => i.line).join(" ");
  const more = items.length > MAX_LISTED_ITEMS ? ` And ${items.length - MAX_LISTED_ITEMS} more in Nexus.` : "";
  return `${greeting}, sir. ${listed}${more}`;
}

const E164 = /^\+[1-9]\d{6,14}$/;

export function textingConfigured(config: AppConfig): boolean {
  return (
    config.INFOBIP_API_KEY.length > 0 &&
    /^https:\/\/[\w.-]+$/.test(config.INFOBIP_BASE_URL.replace(/\/+$/, "")) &&
    E164.test(config.INFOBIP_SMS_FROM) &&
    E164.test(config.OWNER_PHONE_NUMBER)
  );
}

/** Texts the owner through Infobip. The destination is always OWNER_PHONE_NUMBER: Nexus can text no one else. */
export async function sendInfobipText(config: AppConfig, text: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const res = await fetchImpl(`${config.INFOBIP_BASE_URL.replace(/\/+$/, "")}/sms/2/text/advanced`, {
    method: "POST",
    headers: { Authorization: `App ${config.INFOBIP_API_KEY}`, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      messages: [
        {
          from: config.INFOBIP_SMS_FROM.replace(/^\+/, ""),
          destinations: [{ to: config.OWNER_PHONE_NUMBER.replace(/^\+/, "") }],
          text
        }
      ]
    }),
    signal: AbortSignal.timeout(20_000)
  });
  const body = (await res.json().catch(() => ({}))) as {
    messages?: Array<{ messageId?: string; status?: { groupName?: string; description?: string } }>;
    requestError?: { serviceException?: { text?: string } };
  };
  const sent = body.messages?.[0];
  if (!res.ok || !sent?.messageId || sent.status?.groupName === "REJECTED") {
    const why = sent?.status?.description ?? body.requestError?.serviceException?.text ?? "no details";
    throw new Error(`Infobip refused the text (${res.status}): ${why}`);
  }
  return sent.messageId;
}

export interface UrgentAlertDeps {
  config: AppConfig;
  notificationRepo: Pick<NotificationRepository, "listNotifications">;
  dispatcher: Pick<NotificationDispatcher, "emit">;
  store: CallStore;
  userIds: string[];
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

/** One alert window. Returns what happened per user, for logs and tests. */
export async function runUrgentAlerts(
  deps: UrgentAlertDeps
): Promise<Array<{ userId: string; outcome: "nothing" | "sent"; texted: boolean; text?: string; textError?: string }>> {
  const now = deps.now?.() ?? new Date();
  const results: Array<{ userId: string; outcome: "nothing" | "sent"; texted: boolean; text?: string; textError?: string }> = [];
  for (const userId of deps.userIds) {
    const lastRaw = await deps.store.get(LAST_ALERT_PREFIX + userId);
    const dayAgo = new Date(now.getTime() - 24 * 3600 * 1000);
    const since = lastRaw ? new Date(Math.max(Number(lastRaw), dayAgo.getTime())) : dayAgo;
    const recent = await deps.notificationRepo.listNotifications({ userId, unreadOnly: false, limit: 200 });
    const urgent = pickUrgent(recent, since);
    if (urgent.length === 0) {
      results.push({ userId, outcome: "nothing", texted: false });
      continue;
    }
    const text = alertText(urgent, now, deps.config.CALL_TZ);
    // these items are handled for this window and won't repeat, whatever happens next
    await deps.store.set(LAST_ALERT_PREFIX + userId, String(now.getTime()), "EX", 7 * 24 * 3600);

    // push first: ntfy and the apps are the dependable channel
    await deps.dispatcher.emit({
      userId,
      category: "ai_summary",
      priority: "high",
      title: "Jarvis",
      body: text,
      deepLink: `nexus://jarvis?alert=${encodeURIComponent(text.slice(0, 600))}`
    });
    let texted = false;
    let textError: string | undefined;
    if (textingConfigured(deps.config)) {
      try {
        await sendInfobipText(deps.config, text, deps.fetchImpl);
        texted = true;
      } catch (err) {
        textError = err instanceof Error ? err.message : "text failed";
      }
    }
    results.push({ userId, outcome: "sent", texted, text, ...(textError ? { textError } : {}) });
  }
  return results;
}
