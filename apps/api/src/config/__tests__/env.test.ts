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
  it("falls back to the OpenRouter key when JARVIS_LLM_API_KEY is empty", () => {
    expect(loadConfig({ ...VALID_ENV, OPENROUTER_API_KEY: "or-key", JARVIS_LLM_API_KEY: "" }).JARVIS_LLM_API_KEY).toBe("or-key");
    expect(loadConfig({ ...VALID_ENV, OPENROUTER_API_KEY: "or-key", JARVIS_LLM_API_KEY: "own" }).JARVIS_LLM_API_KEY).toBe("own");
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
