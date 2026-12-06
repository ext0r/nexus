import { describe, expect, it } from "vitest";
import { loadConfig } from "../../../config/env.js";
import type { NotificationRecord } from "../../notifications/notification.repository.js";
import { alertText, pickUrgent, runUrgentAlerts, type CallStore } from "../urgent-calls.js";

const base = {
  NODE_ENV: "test",
  DATABASE_URL: "postgres://x",
  REDIS_URL: "redis://x",
  JWT_ACCESS_SECRET: "a".repeat(32),
  JWT_REFRESH_SECRET: "b".repeat(32),
  NEXUS_ENCRYPTION_KEY: "c".repeat(64),
  CALL_TZ: "America/La_Paz"
};

let seq = 0;
const note = (category: NotificationRecord["category"], title: string, body: string, at: string): NotificationRecord => ({
  id: String(++seq),
  userId: "u1",
  category,
  priority: "high",
  title,
  body,
  deepLink: null,
  sourceRef: null,
  readAt: null,
  deliveredChannels: [],
  createdAt: new Date(at)
});

const since = new Date("2026-12-06T12:00:00Z");
const feed = [
  note("package_status", "Out for Delivery: Desk lamp", "UPS status is now out for delivery.", "2026-12-06T13:00:00Z"),
  note("package_delivered", "Delivered: USPS 9400", "delivered", "2026-12-06T13:10:00Z"),
  note("package_status", "In Transit: Socks", "in transit", "2026-12-06T13:20:00Z"),
  note("email_important", "Urgent: billing@bank.example", "Your card payment was declined\nCard ending 4242 declined", "2026-12-06T14:00:00Z"),
  note("email_important", "Urgent: no-reply@accounts.google.com", "Security alert: new sign-in on Windows\nCheck activity", "2026-12-06T14:05:00Z"),
  note("email_important", "billing@shop.example", "Invoice paid", "2026-12-06T14:10:00Z"),
  note("email_important", "Urgent: alice@example.com", "Dinner tonight?\nshe needs an answer", "2026-12-06T14:15:00Z"),
  note("package_delivered", "Delivered: Old box", "delivered", "2026-12-06T11:00:00Z")
];

describe("what counts as very urgent", () => {
  it("keeps deliveries and urgent payment mail; drops sign-in alerts, non-urgent mail, other mail and old items", () => {
    expect(pickUrgent(feed, since).map((i) => i.line)).toEqual([
      "Desk lamp is out for delivery today.",
      "USPS 9400 has been delivered.",
      "An urgent payment email from billing: Your card payment was declined."
    ]);
  });

  it("writes like Jarvis, in the owner's time zone", () => {
    expect(alertText(pickUrgent(feed, since), new Date("2026-12-06T16:30:00Z"), "America/La_Paz")).toBe(
      "Good afternoon, sir. Desk lamp is out for delivery today. USPS 9400 has been delivered. An urgent payment email from billing: Your card payment was declined."
    );
  });
});

function memoryStore(): CallStore {
  const data = new Map<string, string>();
  return { async get(k) { return data.get(k) ?? null; }, async set(k, v) { data.set(k, v); return "OK"; } };
}

describe("alert windows", () => {
  const now = () => new Date("2026-12-06T16:30:00Z");
  const textingEnv = {
    ...base,
    INFOBIP_API_KEY: "ib",
    INFOBIP_BASE_URL: "https://abc.api.infobip.com",
    INFOBIP_SMS_FROM: "+447491163443",
    OWNER_PHONE_NUMBER: "+17873753621"
  };

  it("pushes once, and stays quiet when nothing new arrived", async () => {
    const emitted: Array<{ title: string; body: string; priority: string }> = [];
    const deps = {
      config: loadConfig(base),
      notificationRepo: { listNotifications: async () => feed },
      dispatcher: { emit: async (n: { title: string; body: string; priority: string }) => { emitted.push(n); return n as never; } },
      store: memoryStore(),
      userIds: ["u1"],
      now
    };
    const first = await runUrgentAlerts(deps);
    const second = await runUrgentAlerts(deps);

    expect(first[0]).toMatchObject({ outcome: "sent", texted: false });
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({ title: "Jarvis", priority: "high" });
    expect(second[0]!.outcome).toBe("nothing");
  });

  it("also texts the owner, only the owner, from the Infobip number", async () => {
    const sent: Array<{ url: string; body: string }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      sent.push({ url, body: String(init.body) });
      return new Response(JSON.stringify({ messages: [{ messageId: "m1", status: { groupName: "PENDING" } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const out = await runUrgentAlerts({
      config: loadConfig(textingEnv),
      notificationRepo: { listNotifications: async () => feed },
      dispatcher: { emit: async (n) => n as never },
      store: memoryStore(),
      userIds: ["u1"],
      fetchImpl,
      now
    });

    expect(out[0]).toMatchObject({ outcome: "sent", texted: true });
    expect(sent[0]!.url).toBe("https://abc.api.infobip.com/sms/2/text/advanced");
    const msg = JSON.parse(sent[0]!.body).messages[0];
    expect(msg.from).toBe("447491163443");
    expect(msg.destinations).toEqual([{ to: "17873753621" }]);
    expect(msg.text).toContain("Desk lamp is out for delivery today.");
  });

  it("a refused text never blocks the push, and the reason is kept", async () => {
    const emitted: unknown[] = [];
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ messages: [{ messageId: "m", status: { groupName: "REJECTED", description: "Not enough credit" } }] }), {
        status: 200
      })) as unknown as typeof fetch;
    const out = await runUrgentAlerts({
      config: loadConfig(textingEnv),
      notificationRepo: { listNotifications: async () => feed },
      dispatcher: { emit: async (n) => { emitted.push(n); return n as never; } },
      store: memoryStore(),
      userIds: ["u1"],
      fetchImpl,
      now
    });
    expect(emitted).toHaveLength(1);
    expect(out[0]).toMatchObject({ texted: false, textError: expect.stringContaining("Not enough credit") });
  });
});
