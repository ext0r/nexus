import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../../../config/env.js";
import type { Assistant } from "../../assistant/assistant.js";
import type { AuthRepository } from "../../../repositories/auth.repository.js";
import { registerSmsRoutes } from "../routes.js";

const SECRET = "s3cret-s3cret-s3cret";
const config = {
  SMS_INBOUND_SECRET: SECRET,
  INFOBIP_API_KEY: "k",
  INFOBIP_BASE_URL: "https://x.api.infobip.com",
  INFOBIP_SMS_FROM: "+447491163443",
  OWNER_PHONE_NUMBER: "+17873753621",
  CALL_TZ: "America/La_Paz"
} as AppConfig;

function setup() {
  const app = Fastify();
  const run = vi.fn(async () => ({ reply: "Two packages arrive today, sir.", actions: [], model: "m", pending: [], screenshots: [] }));
  const send = vi.fn(async () => "id");
  registerSmsRoutes(app, {
    config,
    authRepo: { listUserIds: async () => ["u1"] } as unknown as AuthRepository,
    assistant: { run } as unknown as Assistant,
    send
  });
  return { app, run, send };
}

const sms = (from: string, text: string, messageId = "m1") => ({ results: [{ messageId, from, text }] });

describe("texting Jarvis", () => {
  it("answers the owner read-only and texts the reply back", async () => {
    const { app, run, send } = setup();
    const res = await app.inject({ method: "POST", url: `/api/v1/sms/inbound/${SECRET}`, payload: sms("17873753621", "Where are my packages?") });
    expect(res.statusCode).toBe(200);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith("Two packages arrive today, sir."));
    expect(run).toHaveBeenCalledWith("u1", [{ role: "user", content: "Where are my packages?" }], expect.objectContaining({ readOnly: true }));
  });

  it("ignores other senders, duplicates and a wrong secret", async () => {
    const { app, run } = setup();
    expect((await app.inject({ method: "POST", url: "/api/v1/sms/inbound/wrong-wrong-wrong-wro", payload: sms("17873753621", "hi") })).statusCode).toBe(404);
    await app.inject({ method: "POST", url: `/api/v1/sms/inbound/${SECRET}`, payload: sms("15550001111", "hi") });
    await app.inject({ method: "POST", url: `/api/v1/sms/inbound/${SECRET}`, payload: sms("17873753621", "hi", "dup") });
    await app.inject({ method: "POST", url: `/api/v1/sms/inbound/${SECRET}`, payload: sms("17873753621", "hi", "dup") });
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(run).toHaveBeenCalledTimes(1);
  });
});
