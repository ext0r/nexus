import { describe, expect, it } from "vitest";
import { loadConfig } from "../../../config/env.js";
import type { NotificationRecord } from "../../notifications/notification.repository.js";
import { MemoryPlacedCalls } from "../../phone/call.js";
import { placeOwnerCall } from "../../phone/dialer.js";
import { pickUrgent, type CallStore } from "../urgent-calls.js";
import { phoneCallSchedule, runUrgentPhoneCall } from "../urgent-phone-call.js";

const OWNER = "+15550001111";
const env = {
  NODE_ENV: "test", DATABASE_URL: "postgres://x", REDIS_URL: "redis://x",
  JWT_ACCESS_SECRET: "a".repeat(32), JWT_REFRESH_SECRET: "b".repeat(32), NEXUS_ENCRYPTION_KEY: "c".repeat(64),
  OWNER_PHONE_NUMBER: OWNER, DIAL_API_KEY: "sk_test", DIAL_FROM_NUMBER: "+15559990000", DIAL_AUDIO_SECRET: "s"
};

let seq = 0;
const note = (category: NotificationRecord["category"], title: string, body: string, at: string): NotificationRecord => ({
  id: String(++seq), userId: "u1", category, priority: "high", title, body, deepLink: null, sourceRef: null, readAt: null, deliveredChannels: [], createdAt: new Date(at)
});

const noon = new Date("2026-12-08T16:00:00Z"); // 12:00 at GMT-4
const routine = [
  note("package_status", "Out for Delivery: Desk lamp", "arriving today", "2026-12-08T13:00:00Z"),
  note("package_delivered", "Delivered: USPS 9400", "delivered", "2026-12-08T13:10:00Z"),
  note("email_important", "Urgent: billing@shop.example", "Your invoice is ready\nPayment due next month", "2026-12-08T13:20:00Z")
];
const superUrgent = [
  note("package_status", "Delivery Exception: Passport", "address problem", "2026-12-08T14:00:00Z"),
  note("email_important", "Urgent: billing@bank.example", "Your card payment was declined\nCard ending 4242 declined", "2026-12-08T14:05:00Z")
];

function memoryStore(): CallStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, get: async (k) => data.get(k) ?? null, set: async (k, v) => void data.set(k, v) };
}

function setup(feed: NotificationRecord[], over: Record<string, string> = {}, dialStatus = 201) {
  const config = loadConfig({ ...env, ...over });
  const store = memoryStore();
  const placed = new MemoryPlacedCalls();
  const dialed: Array<Record<string, unknown>> = [];
  const fetchImpl = (async (_u: string, init: RequestInit) => {
    dialed.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return new Response(JSON.stringify(dialStatus === 201 ? { call: { id: `call_${dialed.length}` } } : { error: { code: "insufficient_credit" } }), { status: dialStatus });
  }) as unknown as typeof fetch;
  const run = (now = noon) => runUrgentPhoneCall({ config, notificationRepo: { listNotifications: async () => feed }, store, placed, ownerUserId: "u1", fetchImpl, now: () => now });
  return { run, store, placed, dialed };
}

describe("Jarvis phoning the owner", () => {
  it("defaults to 12:00 at GMT-4, which is 16:00 UTC", () => {
    const config = loadConfig(env);
    expect(phoneCallSchedule(config)).toEqual({ pattern: "0 12 * * *", tz: "Etc/GMT+4" });
    expect(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Etc/GMT+4" }).format(noon)).toBe("12:00");
  });

  it("marks only delivery exceptions and failed or late payments as worth a call", () => {
    expect(pickUrgent([...routine, ...superUrgent], new Date("2026-12-08T00:00:00Z")).filter((i) => i.superUrgent).map((i) => i.line)).toEqual([
      "There is a problem with the delivery of Passport.",
      "An urgent payment email from billing: Your card payment was declined."
    ]);
  });

  it("does not call for routine urgent items", async () => {
    const t = setup(routine);
    expect(await t.run()).toEqual({ outcome: "nothing" });
    expect(t.dialed).toHaveLength(0);
  });

  it("calls the owner's number with the super-urgent items as its greeting, once a day", async () => {
    const t = setup([...routine, ...superUrgent]);
    expect(await t.run()).toEqual({ outcome: "called", items: 2 });
    expect(t.dialed).toHaveLength(1);
    expect(t.dialed[0]).toMatchObject({ to: OWNER, fromNumber: "+15559990000" });
    const greeting = await t.placed.take("call_1");
    expect(greeting).toContain("There is a problem with the delivery of Passport.");
    expect(greeting).toContain("Your card payment was declined.");
    expect(greeting).not.toContain("Desk lamp");
    expect(await t.run(new Date(noon.getTime() + 3600_000))).toEqual({ outcome: "too_soon" });
    expect(t.dialed).toHaveLength(1);
  });

  it("a failed call is reported and its items are not called about again", async () => {
    const t = setup(superUrgent, {}, 402);
    expect(await t.run()).toMatchObject({ outcome: "failed", items: 2, error: expect.stringContaining("insufficient_credit") });
    expect(await t.run(new Date(noon.getTime() + 24 * 3600_000))).toEqual({ outcome: "nothing" });
  });

  it("calls the second phone when Dial refuses the first, and never anyone else", async () => {
    const config = loadConfig({ ...env, OWNER_PHONE_NUMBER_2: "+15554443333" });
    const placed = new MemoryPlacedCalls();
    const tried: string[] = [];
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      const to = (JSON.parse(String(init.body)) as { to: string }).to;
      tried.push(to);
      return to === OWNER
        ? new Response(JSON.stringify({ error: "Calls to this destination are not available due to regional restrictions.", code: "unsupported_region" }), { status: 403 })
        : new Response(JSON.stringify({ call: { id: "call_2" } }), { status: 201 });
    }) as unknown as typeof fetch;
    expect(await placeOwnerCall(config, placed, "hi", fetchImpl)).toBe("call_2");
    expect(tried).toEqual([OWNER, "+15554443333"]);
    expect(await placed.take("call_2")).toBe("hi");

    const allRefuse = (async () => new Response(JSON.stringify({ code: "unsupported_region" }), { status: 403 })) as unknown as typeof fetch;
    await expect(placeOwnerCall(config, placed, "hi", allRefuse)).rejects.toThrow("phone 1: 403, unsupported_region; phone 2: 403, unsupported_region");
  });

  it("stays silent when switched off or when Dial is not set up", async () => {
    for (const over of [{ PHONE_AUTO_CALL: "false" }, { DIAL_API_KEY: "" }]) {
      const t = setup(superUrgent, over);
      expect(await t.run()).toEqual({ outcome: "off" });
      expect(t.dialed).toHaveLength(0);
    }
  });
});
