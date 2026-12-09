import type { AppConfig } from "../../config/env.js";
import type { NotificationRepository } from "../notifications/notification.repository.js";
import type { PlacedCalls } from "../phone/call.js";
import { phoneCallsConfigured, placeOwnerCall } from "../phone/dialer.js";
import { alertText, type CallStore, pickUrgent } from "./urgent-calls.js";

/**
 * Jarvis phones the owner once a day at PHONE_CALL_TIME (PHONE_CALL_TZ), and only when something SUPER urgent came in
 * since the last call: a delivery exception, or a payment that failed or is late. Everything else stays a text and a
 * push. The items count as handled before dialing, so a failed call never repeats them or loops.
 */

const LAST_CALL_PREFIX = "nexus:phone:last-call:";
const MIN_GAP_MS = 20 * 3600 * 1000; // never twice in a day, even if the schedule ran twice

/** The BullMQ scheduler for the daily call. */
export function phoneCallSchedule(config: AppConfig): { pattern: string; tz: string } {
  const [hour, minute] = config.PHONE_CALL_TIME.split(":").map(Number);
  return { pattern: `${minute} ${hour} * * *`, tz: config.PHONE_CALL_TZ };
}

export interface UrgentPhoneDeps {
  config: AppConfig;
  notificationRepo: Pick<NotificationRepository, "listNotifications">;
  store: CallStore;
  placed: PlacedCalls;
  ownerUserId: string | undefined;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

export type UrgentPhoneOutcome = "off" | "no_owner" | "too_soon" | "nothing" | "called" | "failed";

export async function runUrgentPhoneCall(deps: UrgentPhoneDeps): Promise<{ outcome: UrgentPhoneOutcome; items?: number; error?: string }> {
  const { config } = deps;
  if (!config.PHONE_AUTO_CALL || !phoneCallsConfigured(config)) return { outcome: "off" };
  const userId = deps.ownerUserId;
  if (!userId) return { outcome: "no_owner" };
  const now = deps.now?.() ?? new Date();
  const lastRaw = await deps.store.get(LAST_CALL_PREFIX + userId);
  const last = lastRaw ? Number(lastRaw) : 0;
  if (now.getTime() - last < MIN_GAP_MS) return { outcome: "too_soon" };
  const since = new Date(Math.max(last, now.getTime() - 24 * 3600 * 1000));
  const recent = await deps.notificationRepo.listNotifications({ userId, unreadOnly: false, limit: 200 });
  const items = pickUrgent(recent, since).filter((i) => i.superUrgent);
  if (items.length === 0) return { outcome: "nothing" };
  await deps.store.set(LAST_CALL_PREFIX + userId, String(now.getTime()), "EX", 7 * 24 * 3600);
  const greeting = `${alertText(items, now, config.PHONE_CALL_TZ)} That's all that needed a call. Ask me anything, or just hang up.`;
  try {
    await placeOwnerCall(config, deps.placed, greeting, deps.fetchImpl);
    return { outcome: "called", items: items.length };
  } catch (err) {
    return { outcome: "failed", items: items.length, error: err instanceof Error ? err.message : String(err) };
  }
}
