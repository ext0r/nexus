import { describe, expect, it } from "vitest";
import { loadConfig } from "../env.js";

const VALID_ENV = {
  NODE_ENV: "test",
  API_HOST: "127.0.0.1",
  API_PORT: "3001",
  LOG_LEVEL: "silent",
  DATABASE_URL: "postgresql://nexus:dev@127.0.0.1:5432/nexus",
  REDIS_URL: "redis://127.0.0.1:6379",
  JWT_ACCESS_SECRET: "test-access-secret-minimum-32-characters-long",
  JWT_REFRESH_SECRET: "test-refresh-secret-minimum-32-characters-long",
  NEXUS_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
};

describe("loadConfig", () => {
  it("defaults to Claude Haiku 5.5, then Gemini 4 Hydrogen, then Qwen through OpenRouter, with GPT only through AgentRouter", () => {
    expect(loadConfig(VALID_ENV).JARVIS_MODEL_ROUTES).toEqual([
      { provider: "anthropic", model: "claude-haiku-5-5" },
      { provider: "google", model: "gemini-4-hydrogen" },
      { provider: "openrouter", model: "qwen/qwen4-35b-a3b" },
      { provider: "agentrouter", model: "gpt-6.2-sol" }
    ]);
    // an empty value copied from .env.example still gets the default
    expect(loadConfig({ ...VALID_ENV, JARVIS_MODEL_ROUTES: "" }).JARVIS_MODEL_ROUTES[0]).toEqual({ provider: "anthropic", model: "claude-haiku-5-5" });
  });

  it("allows no Anthropic model but Haiku 5.5, and nothing but GPT through AgentRouter", () => {
    expect(() => loadConfig({ ...VALID_ENV, JARVIS_MODEL_ROUTES: "anthropic:claude-haiku-4-5" })).toThrow(/only Anthropic model is claude-haiku-5-5/);
    expect(() => loadConfig({ ...VALID_ENV, JARVIS_MODEL_ROUTES: "anthropic:claude-opus-5-5" })).toThrow(/only Anthropic model/);
    expect(() => loadConfig({ ...VALID_ENV, JARVIS_VISION_ROUTES: "anthropic:claude-haiku-4-5" })).toThrow(/only Anthropic model/);
    expect(() => loadConfig({ ...VALID_ENV, JARVIS_MODEL_ROUTES: "agentrouter:qwen/qwen4-35b-a3b" })).toThrow(/AgentRouter carries GPT only/);
  });

  it("refuses GPT models through OpenRouter and unknown providers", () => {
    expect(() => loadConfig({ ...VALID_ENV, JARVIS_MODEL_ROUTES: "openrouter:openai/gpt-6.2-sol" })).toThrow(/GPT models go through agentrouter only/);
    expect(() => loadConfig({ ...VALID_ENV, JARVIS_MODEL_ROUTES: "openrouter:qwen/qwen4-35b-a3b,openrouter:gpt-6.2-sol" })).toThrow(/agentrouter only/);
    expect(() => loadConfig({ ...VALID_ENV, JARVIS_MODEL_ROUTES: "openai:gpt-6.2-sol" })).toThrow(/unknown Jarvis provider/);
  });

  it("loads and parses valid configuration", () => {
    const config = loadConfig({
      ...VALID_ENV,
      NTFY_ENABLED: "true",
      CORS_ORIGINS: "http://localhost:1420, https://nexus.example.com"
    });
    expect(config.API_PORT).toBe(3001);
    expect(config.NTFY_ENABLED).toBe(true);
    expect(config.APNS_ENABLED).toBe(false);
    expect(config.CORS_ORIGINS).toEqual([
      "http://localhost:1420",
      "https://nexus.example.com"
    ]);
  });

  it("rejects short JWT secrets", () => {
    expect(() =>
      loadConfig({
        ...VALID_ENV,
        JWT_ACCESS_SECRET: "too-short"
      })
    ).toThrow(/Invalid Nexus API configuration/);
  });

  it("rejects invalid encryption key format", () => {
    expect(() =>
      loadConfig({
        ...VALID_ENV,
        NEXUS_ENCRYPTION_KEY: "not-64-hex-chars"
      })
    ).toThrow(/Invalid Nexus API configuration/);
  });
});
