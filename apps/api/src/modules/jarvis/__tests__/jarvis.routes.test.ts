import { describe, expect, it } from "vitest";
import type { AuthTokensResponse } from "@nexus/shared-types";
import { buildApp } from "../../../app.js";
import { loadConfig } from "../../../config/env.js";
import { InMemoryAuthRepository } from "../../../test/in-memory-auth-repository.js";
import { InMemoryJarvisRepository } from "../../../test/in-memory-jarvis-repository.js";
import { InMemoryNotificationRepository } from "../../../test/in-memory-notification-repository.js";
import { ModelGatewayError, type CompletionRequest, type ModelGateway } from "../gateway.js";

const config = loadConfig({
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  DATABASE_URL: "postgresql://nexus:test@127.0.0.1:5432/nexus",
  REDIS_URL: "redis://127.0.0.1:6379",
  JWT_ACCESS_SECRET: "test-access-secret-minimum-32-characters-long",
  JWT_REFRESH_SECRET: "test-refresh-secret-minimum-32-characters-long",
  NEXUS_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  API_PUBLIC_URL: "https://nexus.example.com"
});

class FakeGateway implements ModelGateway {
  configured = true;
  requests: CompletionRequest[] = [];
  fail = false;
  async complete(req: CompletionRequest) {
    this.requests.push(req);
    if (this.fail) throw new ModelGatewayError("No model answered (primary: timed out).", [{ model: "primary", ok: false, error: "timed out", latencyMs: 5 }]);
    return { model: "primary", message: { content: `Reply ${this.requests.length}` }, attempts: [{ model: "primary", ok: true, latencyMs: 5 }] };
  }
}

async function setup() {
  const authRepo = new InMemoryAuthRepository();
  const jarvisRepo = new InMemoryJarvisRepository();
  const jarvisGateway = new FakeGateway();
  const app = await buildApp({
    config, authRepo, notificationRepo: new InMemoryNotificationRepository(), jarvisRepo, jarvisGateway,
    healthChecker: { async checkDatabase() { return "ok"; }, async checkRedis() { return "ok"; } }
  });
  await app.inject({ method: "POST", url: "/api/v1/auth/bootstrap", payload: { username: "xtor", displayName: "XTor", password: "StrongNexusPassword!2026" } });
  const login = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: "xtor", password: "StrongNexusPassword!2026" } });
  const headers = { authorization: `Bearer ${login.json<AuthTokensResponse>().accessToken}` };
  return { app, headers, jarvisRepo, jarvisGateway, authRepo };
}

describe("jarvis conversations", () => {
  it("persists a conversation and sends its history back to the model on the next turn", async () => {
    const { app, headers, jarvisRepo, jarvisGateway } = await setup();
    try {
      const first = await app.inject({ method: "POST", url: "/api/v1/jarvis/chat", headers, payload: { message: "My company is called Acme." } });
      expect(first.statusCode).toBe(200);
      const { conversation, message, model } = first.json<{ conversation: { id: string; title: string }; message: { content: string; model: string }; model: string }>();
      expect(conversation.title).toBe("My company is called Acme.");
      expect(message).toMatchObject({ content: "Reply 1", model: "primary" });
      expect(model).toBe("primary");

      const second = await app.inject({ method: "POST", url: "/api/v1/jarvis/chat", headers, payload: { conversationId: conversation.id, message: "What is it called?" } });
      expect(second.statusCode).toBe(200);
      const sentToModel = jarvisGateway.requests[1]!.messages.map((m) => [m.role, m.content]);
      expect(sentToModel.slice(1)).toEqual([
        ["user", "My company is called Acme."],
        ["assistant", "Reply 1"],
        ["user", "What is it called?"]
      ]);
      expect(sentToModel[0]![0]).toBe("system");

      const list = await app.inject({ method: "GET", url: "/api/v1/jarvis/conversations", headers });
      expect(list.json<{ conversations: Array<{ id: string }> }>().conversations.map((c) => c.id)).toEqual([conversation.id]);
      const detail = await app.inject({ method: "GET", url: `/api/v1/jarvis/conversations/${conversation.id}`, headers });
      expect(detail.json<{ messages: Array<{ role: string }> }>().messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
      expect(jarvisRepo.modelCalls.map((c) => [c.purpose, c.model, c.ok])).toEqual([["chat", "primary", true], ["chat", "primary", true]]);
    } finally {
      await app.close();
    }
  });

  it("keeps another user's conversation invisible and refuses to write into it", async () => {
    const { app, headers, jarvisRepo } = await setup();
    try {
      const other = await jarvisRepo.createConversation("00000000-0000-4000-8000-000000000001", "Someone else");
      expect((await app.inject({ method: "GET", url: `/api/v1/jarvis/conversations/${other.id}`, headers })).statusCode).toBe(404);
      const write = await app.inject({ method: "POST", url: "/api/v1/jarvis/chat", headers, payload: { conversationId: other.id, message: "hello" } });
      expect(write.statusCode).toBe(404);
      expect(jarvisRepo.messages).toEqual([]);
      expect((await app.inject({ method: "GET", url: "/api/v1/jarvis/conversations", headers })).json<{ conversations: unknown[] }>().conversations).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it("reports a model failure truthfully: the owner's message is kept, no reply is invented, the failed attempt is logged", async () => {
    const { app, headers, jarvisRepo, jarvisGateway } = await setup();
    try {
      jarvisGateway.fail = true;
      const res = await app.inject({ method: "POST", url: "/api/v1/jarvis/chat", headers, payload: { message: "Are you there?" } });
      expect(res.statusCode).toBe(502);
      expect(res.json<{ error: { code: string; message: string } }>().error).toMatchObject({ code: "JARVIS_UPSTREAM", message: expect.stringContaining("timed out") });
      expect(jarvisRepo.messages.map((m) => [m.role, m.content])).toEqual([["user", "Are you there?"]]);
      expect(jarvisRepo.modelCalls).toEqual([expect.objectContaining({ model: "primary", ok: false, error: "timed out" })]);
    } finally {
      await app.close();
    }
  });

  it("requires a login", async () => {
    const { app } = await setup();
    try {
      expect((await app.inject({ method: "POST", url: "/api/v1/jarvis/chat", payload: { message: "hi" } })).statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });
});
