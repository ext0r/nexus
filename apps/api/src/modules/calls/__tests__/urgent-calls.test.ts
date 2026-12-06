import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../../config/env.js";
import type { NotificationRecord } from "../../notifications/notification.repository.js";
import { registerCallRoutes } from "../routes.js";
import { callScript, pickUrgent, runUrgentCalls, type CallStore } from "../urgent-calls.js";

const base = {
  NODE_ENV: "test",
  DATABASE_URL: "postgres://x",
  REDIS_URL: "redis://x",
  JWT_ACCESS_SECRET: "a".repeat(32),
  JWT_REFRESH_SECRET: "b".repeat(32),
  NEXUS_ENCRYPTION_KEY: "c".repeat(64),
  CALL_TZ: "America/La_Paz",
  API_PUBLIC_URL: "https://n3xusapp.dev"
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
    const lines = pickUrgent(feed, since).map((i) => i.line);
    expect(lines).toEqual([
      "Desk lamp is out for delivery today.",
      "USPS 9400 has been delivered.",
      "An urgent payment email from billing: Your card payment was declined."
    ]);
  });

  it("speaks like Jarvis, in the owner's time zone", () => {
    const script = callScript(pickUrgent(feed, since), new Date("2026-12-06T16:30:00Z"), "America/La_Paz");
    expect(script).toMatch(/^Good afternoon, sir\. 3 matters need your attention\. Desk lamp is out for delivery today\./);
    expect(script.endsWith("That is all for now.")).toBe(true);
  });

  it("reports Infobip's refusal (for example no credit) instead of failing silently", async () => {
    const { placeInfobipCall } = await import("../urgent-calls.js");
    const config = loadConfig({ ...base, INFOBIP_API_KEY: "k", INFOBIP_BASE_URL: "https://abc.api.infobip.com", OWNER_PHONE_NUMBER: "+17873753621" });
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ messages: [{ messageId: "m", status: { groupName: "REJECTED", description: "Not enough credit" } }] }), { status: 200 })) as unknown as typeof fetch;
    await expect(placeInfobipCall(config, "https://n3xusapp.dev/x", fetchImpl)).rejects.toThrow(/Not enough credit/);
  });
});

function memoryStore(): CallStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, async get(k) { return data.get(k) ?? null; }, async set(k, v) { data.set(k, v); return "OK"; } };
}

describe("call windows", () => {
  const now = () => new Date("2026-12-06T16:30:00Z");

  it("in test mode sends the script as a notification once, and stays quiet when nothing new arrived", async () => {
    const config = loadConfig(base);
    const store = memoryStore();
    const emitted: Array<{ title: string; body: string }> = [];
    const deps = {
      config,
      notificationRepo: { listNotifications: async () => feed },
      dispatcher: { emit: async (n: { title: string; body: string }) => { emitted.push(n); return n as never; } },
      store,
      userIds: ["u1"],
      now
    };
    const first = await runUrgentCalls(deps);
    const second = await runUrgentCalls(deps);

    expect(first[0]!.outcome).toBe("test-mode");
    expect(emitted[0]!.title).toBe("Jarvis would have called you (test mode)");
    expect(second[0]!.outcome).toBe("nothing");
  });

  it("with Infobip set up, renders the Jarvis voice and asks Infobip to call the owner", async () => {
    const config = loadConfig({
      ...base,
      ELEVENLABS_API_KEY: "el",
      ELEVENLABS_VOICE_ID: "v1",
      INFOBIP_API_KEY: "ib-key",
      INFOBIP_BASE_URL: "https://abc123.api.infobip.com",
      OWNER_PHONE_NUMBER: "+17873753621"
    });
    const store = memoryStore();
    const calls: Array<{ url: string; body: string }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body) });
      if (url.includes("elevenlabs")) return new Response(new Uint8Array([0x49, 0x44, 0x33]), { status: 200 });
      return new Response(JSON.stringify({ messages: [{ messageId: "m1", status: { groupName: "PENDING" } }] }), { status: 200 });
    }) as unknown as typeof fetch;

    const out = await runUrgentCalls({
      config,
      notificationRepo: { listNotifications: async () => feed },
      dispatcher: { emit: async () => { throw new Error("should not notify"); } },
      store,
      userIds: ["u1"],
      fetchImpl,
      now
    });

    expect(out[0]!.outcome).toBe("called");
    const infobip = calls.find((c) => c.url.includes("infobip.com"))!;
    expect(infobip.url).toBe("https://abc123.api.infobip.com/tts/3/advanced");
    const sent = JSON.parse(infobip.body).messages[0];
    expect(sent.destinations).toEqual([{ to: "17873753621" }]);
    const token = /audio\/([0-9a-f]{48})$/.exec(sent.audioFileUrl)![1]!;

    // the audio link Twilio fetches serves that clip
    const app = Fastify();
    registerCallRoutes(app, { store });
    const res = await app.inject({ method: "GET", url: `/api/v1/calls/audio/${token}` });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("audio/mpeg");
    expect((await app.inject({ method: "GET", url: `/api/v1/calls/audio/${"0".repeat(48)}` })).statusCode).toBe(404);
    await app.close();
  });

  it("reports Infobip's refusal (for example no credit) instead of failing silently", async () => {
    const { placeInfobipCall } = await import("../urgent-calls.js");
    const config = loadConfig({ ...base, INFOBIP_API_KEY: "k", INFOBIP_BASE_URL: "https://abc.api.infobip.com", OWNER_PHONE_NUMBER: "+17873753621" });
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ messages: [{ messageId: "m", status: { groupName: "REJECTED", description: "Not enough credit" } }] }), { status: 200 })) as unknown as typeof fetch;
    await expect(placeInfobipCall(config, "https://n3xusapp.dev/x", fetchImpl)).rejects.toThrow(/Not enough credit/);
  });
});
