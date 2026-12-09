import { generateKeyPairSync } from "node:crypto";
import { bindKey, newMachineKey, signed } from "../../../test/companion-signer.js";
import * as OTPAuth from "otpauth";
import { describe, expect, it } from "vitest";
import { buildApp } from "../../../app.js";
import { loadConfig } from "../../../config/env.js";
import { InMemoryAuthRepository } from "../../../test/in-memory-auth-repository.js";
import { InMemoryJarvisRepository } from "../../../test/in-memory-jarvis-repository.js";
import { InMemoryJobRepository, InMemoryPermissionStore } from "../../../test/in-memory-jarvis-jobs.js";
import { InMemorySkillRepository } from "../../../test/in-memory-jarvis-skills.js";
import { InMemoryNotificationRepository } from "../../../test/in-memory-notification-repository.js";
import { InMemoryMemoryStore } from "../../../test/in-memory-jarvis-memory.js";
import { InMemoryMailRepository } from "../../../test/in-memory-mail-repository.js";
import { InMemoryPackageRepository } from "../../../test/in-memory-package-repository.js";
import { InMemoryPcRepository } from "../../../test/in-memory-pc-repository.js";
import { InMemoryReminderRepository } from "../../../test/in-memory-reminder-repository.js";
import { InMemoryXccRepository } from "../../../test/in-memory-xcc-repository.js";
import type { ModelGateway } from "../gateway.js";
import { ToolRegistry } from "../tools.js";

const config = loadConfig({
  NODE_ENV: "test", LOG_LEVEL: "silent", DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x",
  JWT_ACCESS_SECRET: "test-access-secret-minimum-32-characters-long", JWT_REFRESH_SECRET: "test-refresh-secret-minimum-32-characters-long",
  NEXUS_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", API_PUBLIC_URL: "https://nexus.example.com", JARVIS_COMPANION_ENABLED: "true"
});
const PC = "pc-fingerprint-0001";
const gateway: ModelGateway = { configured: true, complete: async () => ({ model: "x", message: { content: "hi" }, attempts: [] }) };

async function setup(cfg = config) {
  const authRepo = new InMemoryAuthRepository();
  const app = await buildApp({
    config: cfg, authRepo, notificationRepo: new InMemoryNotificationRepository(), jarvisRepo: new InMemoryJarvisRepository(), jarvisGateway: gateway,
    jarvisJobs: new InMemoryJobRepository(), jarvisPermissions: new InMemoryPermissionStore(), jarvisTools: new ToolRegistry([]), jarvisSkills: new InMemorySkillRepository(),
    jarvisMemoryStore: new InMemoryMemoryStore(), enqueueJarvisJob: async () => {},
    // every route group registered; the scope check refuses before any handler (or these stand-in services) runs
    reminderRepo: new InMemoryReminderRepository(), mailRepo: new InMemoryMailRepository(), mailSyncService: {} as never,
    packageRepo: new InMemoryPackageRepository(), packageTrackingService: {} as never, pcRepo: new InMemoryPcRepository(), pcService: {} as never,
    statusService: {} as never, xccRepo: new InMemoryXccRepository(), xccService: {} as never,
    healthChecker: { async checkDatabase() { return "ok"; }, async checkRedis() { return "ok"; } }
  });
  const boot = (await app.inject({ method: "POST", url: "/api/v1/auth/bootstrap", payload: { username: "xtor", displayName: "XTor", password: "StrongNexusPassword!2026" } })).json<{ totp: { otpauthUri: string } }>();
  const code = (offset = 0) => OTPAuth.URI.parse(boot.totp.otpauthUri).generate({ timestamp: Date.now() + offset * 30_000 });
  const login = (await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: "xtor", password: "StrongNexusPassword!2026" } })).json<{ accessToken: string }>();
  const owner = { authorization: `Bearer ${login.accessToken}` };
  const call = (method: "GET" | "POST" | "DELETE", url: string, headers: Record<string, string>, payload?: object) =>
    app.inject(signed(method, url, headers, payload));
  return { app, authRepo, owner, code, call };
}

const PUB = newMachineKey().publicKey;

describe("turning 2FA on (needed to enroll a PC)", () => {
  it("reports it off, sets it up, turns it on with a code, and refuses a new secret once it is on", async () => {
    const t = await setup();
    try {
      expect((await t.call("GET", "/api/v1/auth/2fa", t.owner)).json()).toEqual({ enabled: false });
      const uri = (await t.call("POST", "/api/v1/auth/2fa/setup", t.owner, {})).json<{ otpauthUri: string }>().otpauthUri;
      expect(uri).toMatch(/^otpauth:\/\/totp\//);
      const code = OTPAuth.URI.parse(uri).generate();
      expect((await t.call("POST", "/api/v1/auth/2fa/enable", t.owner, { code })).statusCode).toBe(200);
      expect((await t.call("GET", "/api/v1/auth/2fa", t.owner)).json()).toEqual({ enabled: true });
      const again = await t.call("POST", "/api/v1/auth/2fa/setup", t.owner, {});
      expect(again.statusCode).toBe(409); // a stolen session can not switch 2FA off by asking for a new secret
      expect((await t.call("GET", "/api/v1/auth/2fa", t.owner)).json()).toEqual({ enabled: true });
    } finally {
      await t.app.close();
    }
  });
});

async function enrolled() {
  const t = await setup();
  expect((await t.call("POST", "/api/v1/auth/2fa/enable", t.owner, { code: t.code(-1) })).statusCode).toBe(200);
  const key = newMachineKey();
  const res = await t.call("POST", "/api/v1/jarvis/companion/enroll", t.owner, { code: t.code(0), deviceId: PC, name: "Desk PC", publicKey: key.publicKey });
  expect(res.statusCode, res.body).toBe(201);
  const body = res.json<{ token: string; deviceId: string; expiresAt: string }>();
  bindKey(PC, key.privateKey);
  return { ...t, ...body, companion: { authorization: `Bearer ${body.token}`, "x-nexus-device-id": PC } };
}

// one route per group that takes the owner's client:full session (plus the agents' ingest routes)
const OWNER_ROUTES: Array<["GET" | "POST", string, object?]> = [
  ["GET", "/api/v1/profile"],
  ["GET", "/api/v1/security/devices"],
  ["GET", "/api/v1/security/sessions"],
  ["POST", "/api/v1/devices/pair/init", { name: "x", platform: "ios" }],
  ["POST", "/api/v1/auth/2fa/setup", {}],
  ["GET", "/api/v1/reminders"],
  ["POST", "/api/v1/ws/ticket", {}],
  ["GET", "/api/v1/packages"],
  ["GET", "/api/v1/notifications"],
  ["GET", "/api/v1/mail/accounts"],
  ["GET", "/api/v1/control/devices"],
  ["POST", "/api/v1/ai/chat", { messages: [{ role: "user", content: "hi" }] }],
  ["POST", "/api/v1/voice/speak", { text: "hi" }],
  ["GET", "/api/v1/jarvis/conversations"],
  ["POST", "/api/v1/jarvis/chat", { message: "hi" }],
  ["GET", "/api/v1/jarvis/jobs"],
  ["POST", "/api/v1/jarvis/jobs", { objective: "x" }],
  ["POST", "/api/v1/jarvis/stop", {}],
  ["GET", "/api/v1/jarvis/activity"],
  ["GET", "/api/v1/jarvis/memory"],
  ["GET", "/api/v1/jarvis/skills"],
  ["GET", "/api/v1/pc/status"],
  ["GET", "/api/v1/xcc/nodes"],
  // ingest (agent) scope; status and PC-ingest routes validate their body before auth, so they are covered by these same requireScopes checks
  ["POST", "/api/v1/ingest/xcc/commands/poll", {}],
  ["POST", "/api/v1/jarvis/companion/enroll", { code: "123456", deviceId: PC, name: "again", publicKey: PUB }]
];

describe("Desktop companion credential", () => {
  it("is refused (403) by every route that takes the owner's session", async () => {
    const t = await enrolled();
    try {
      const results: string[] = [];
      for (const [method, url, payload] of OWNER_ROUTES) {
        const r = await t.call(method, url, t.companion, payload);
        results.push(`${method} ${url} ${r.statusCode}`);
      }
      expect(results.filter((r) => !r.endsWith(" 403"))).toEqual([]);
      expect((await t.call("GET", "/api/v1/jarvis/companion/status", t.companion)).statusCode).toBe(200);
      expect((await t.call("GET", "/api/v1/jarvis/companion/status", t.owner)).statusCode).toBe(403); // and the owner session is not a companion
    } finally {
      await t.app.close();
    }
  });

  it("is bound to its machine: a missing or different device id is refused and audited", async () => {
    const t = await enrolled();
    try {
      expect((await t.call("GET", "/api/v1/jarvis/companion/status", { authorization: t.companion.authorization })).statusCode).toBe(401);
      const other = await t.call("GET", "/api/v1/jarvis/companion/status", { ...t.companion, "x-nexus-device-id": "another-pc" });
      expect(other.json()).toMatchObject({ error: { code: "DEVICE_MISMATCH" } });
      expect((await t.authRepo.listSecurityEvents(100)).some((e: { eventType: string }) => e.eventType === "companion_device_mismatch")).toBe(true);
    } finally {
      await t.app.close();
    }
  });

  it("enrolment needs 2FA on and a fresh code; a code is accepted once, also across sign-in and enrolment; pairing can not mint one", async () => {
    const t = await setup();
    try {
      expect((await t.call("POST", "/api/v1/jarvis/companion/enroll", t.owner, { code: t.code(0), deviceId: PC, name: "PC", publicKey: PUB })).json()).toMatchObject({ error: { code: "TOTP_REQUIRED" } });
      await t.call("POST", "/api/v1/auth/2fa/enable", t.owner, { code: t.code(-1) });
      expect((await t.call("POST", "/api/v1/jarvis/companion/enroll", t.owner, { code: "000000", deviceId: PC, name: "PC", publicKey: PUB })).statusCode).toBe(401);
      for (let i = 0; i < 4; i++) await t.call("POST", "/api/v1/jarvis/companion/enroll", t.owner, { code: "000000", deviceId: PC, name: "PC", publicKey: PUB });
      expect((await t.call("POST", "/api/v1/jarvis/companion/enroll", t.owner, { code: t.code(0), deviceId: PC, name: "PC", publicKey: PUB })).statusCode).toBe(429); // locked, even with a good code
    } finally {
      await t.app.close();
    }
  });

  it("enrolment accepts a fresh code once, also across sign-in and enrolment; pairing can not mint one", async () => {
    const t = await setup();
    try {
      await t.call("POST", "/api/v1/auth/2fa/enable", t.owner, { code: t.code(-1) });
      expect((await t.call("POST", "/api/v1/jarvis/companion/enroll", t.owner, { code: t.code(0), deviceId: PC, name: "PC", publicKey: PUB })).statusCode).toBe(201);
      expect((await t.call("POST", "/api/v1/jarvis/companion/enroll", t.owner, { code: t.code(0), deviceId: PC, name: "PC", publicKey: PUB })).statusCode).toBe(401); // replay
      const challenge = (await t.call("POST", "/api/v1/auth/login", {}, { username: "xtor", password: "StrongNexusPassword!2026" })).json<{ challengeToken: string }>();
      expect((await t.call("POST", "/api/v1/auth/2fa/verify", {}, { challengeToken: challenge.challengeToken, code: t.code(1) })).statusCode).toBe(200);
      expect((await t.call("POST", "/api/v1/jarvis/companion/enroll", t.owner, { code: t.code(1), deviceId: PC, name: "PC", publicKey: PUB })).statusCode).toBe(401); // used to sign in
      expect((await t.call("POST", "/api/v1/devices/pair/init", t.owner, { name: "x", platform: "windows_companion" })).statusCode).toBe(400);
      expect((await t.call("POST", "/api/v1/devices/pair/init", t.owner, { name: "x", platform: "windows_desktop", scopes: ["companion:desktop"] })).statusCode).toBe(400);
    } finally {
      await t.app.close();
    }
  });

  it("two identical requests signed in the same millisecond are one message: the second is refused as a replay, even under another token", async () => {
    const t = await enrolled();
    try {
      const at = Date.now();
      const status = (headers: Record<string, string>) => t.app.inject(signed("GET", "/api/v1/jarvis/companion/status", headers, undefined, at));
      expect((await status(t.companion)).statusCode).toBe(200);
      expect((await status(t.companion)).json()).toMatchObject({ error: { code: "SIGNATURE_REPLAYED" } });
      expect((await t.app.inject(signed("GET", "/api/v1/jarvis/companion/status", t.companion, undefined, at + 1))).statusCode).toBe(200);
    } finally {
      await t.app.close();
    }
  });

  it("expires after 30 days; rotates only in the last 7; the old token lasts 5 minutes; revocation is independent of the owner's session", async () => {
    const t = await enrolled();
    try {
      const days = (Date.parse(t.expiresAt) - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(29.9);
      expect((await t.call("POST", "/api/v1/jarvis/companion/rotate", t.companion)).json()).toMatchObject({ error: { code: "COMPANION_ROTATE_TOO_EARLY" } });
      const device = (t.authRepo as unknown as { devices: Array<{ id: string; tokenExpiresAt: Date | null; previousTokenExpiresAt: Date | null }> }).devices.find((d) => d.id === t.deviceId)!;
      device.tokenExpiresAt = new Date(Date.now() + 6 * 86_400_000); // now inside the last 7 days
      const rotated = await t.call("POST", "/api/v1/jarvis/companion/rotate", t.companion);
      expect(rotated.statusCode).toBe(200);
      const fresh = { authorization: `Bearer ${rotated.json<{ token: string }>().token}`, "x-nexus-device-id": PC };
      expect((await t.call("GET", "/api/v1/jarvis/companion/status", fresh)).statusCode).toBe(200);
      expect((await t.call("GET", "/api/v1/jarvis/companion/status", t.companion)).statusCode).toBe(200); // grace
      expect((await t.call("POST", "/api/v1/jarvis/companion/rotate", t.companion)).json()).toMatchObject({ error: { code: "COMPANION_TOKEN_SUPERSEDED" } });
      device.previousTokenExpiresAt = new Date(Date.now() - 1);
      expect((await t.call("GET", "/api/v1/jarvis/companion/status", t.companion)).statusCode).toBe(401); // grace over

      device.tokenExpiresAt = new Date(Date.now() - 1);
      expect((await t.call("GET", "/api/v1/jarvis/companion/status", fresh)).json()).toMatchObject({ error: { code: "DEVICE_TOKEN_EXPIRED" } });
      device.tokenExpiresAt = new Date(Date.now() + 86_400_000);

      // signing the owner out (revoking the session) leaves the companion credential working
      const sessions = (await t.call("GET", "/api/v1/security/sessions", t.owner)).json<{ sessions: Array<{ id: string }> }>().sessions;
      const other = await t.app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: "xtor", password: "StrongNexusPassword!2026" } });
      expect(other.statusCode).toBe(200); // 2FA on: a challenge, not a session; revoke the owner's existing one instead
      expect((await t.call("DELETE", `/api/v1/security/sessions/${sessions[0]!.id}`, t.owner)).statusCode).toBe(200);
      expect((await t.call("GET", "/api/v1/jarvis/companion/status", fresh)).statusCode).toBe(200);
      expect((await t.call("GET", "/api/v1/jarvis/jobs", t.owner)).statusCode).toBe(401); // the owner is signed out
      const relog = (await t.call("POST", "/api/v1/auth/2fa/verify", {}, { challengeToken: other.json<{ challengeToken: string }>().challengeToken, code: t.code(1) })).json<{ accessToken: string }>();
      t.owner.authorization = `Bearer ${relog.accessToken}`;

      expect((await t.call("DELETE", `/api/v1/security/devices/${t.deviceId}`, t.owner)).statusCode).toBe(200);
      expect((await t.call("GET", "/api/v1/jarvis/companion/status", fresh)).statusCode).toBe(401);
      expect((await t.call("GET", "/api/v1/jarvis/jobs", t.owner)).statusCode).toBe(200); // the owner is still signed in
    } finally {
      await t.app.close();
    }
  });

  it("needs the machine key: enrolment takes a P-256 public key; a stolen token without the private key gets nowhere", async () => {
    const t = await setup();
    try {
      await t.call("POST", "/api/v1/auth/2fa/enable", t.owner, { code: t.code(-1) });
      const enroll = (extra: object) => t.call("POST", "/api/v1/jarvis/companion/enroll", t.owner, { code: t.code(0), deviceId: PC, name: "PC", ...extra });
      expect((await enroll({})).statusCode).toBe(400); // no key: there is no unsigned companion
      const rsa = generateKeyPairSync("rsa", { modulusLength: 1024 }).publicKey.export({ format: "der", type: "spki" }).toString("base64");
      expect((await enroll({ publicKey: rsa })).json()).toMatchObject({ error: { code: "INVALID_PUBLIC_KEY" } });
      expect((await enroll({ publicKey: "A".repeat(124) })).json()).toMatchObject({ error: { code: "INVALID_PUBLIC_KEY" } });
    } finally {
      await t.app.close();
    }
    const e = await enrolled();
    try {
      const url = "/api/v1/jarvis/companion/status";
      const raw = (headers: Record<string, string>, payload?: string) => e.app.inject({ method: "POST", url: "/api/v1/jarvis/companion/rotate", headers, ...(payload ? { payload } : {}) });
      expect((await e.app.inject({ method: "GET", url, headers: e.companion })).statusCode).toBe(401);
      expect((await e.app.inject({ method: "GET", url, headers: e.companion })).json()).toMatchObject({ error: { code: "SIGNATURE_REQUIRED" } });
      // the thief signs with a key of their own
      const thief = newMachineKey();
      bindKey("thief-box", thief.privateKey);
      const forged = signed("GET", url, { ...e.companion, "x-nexus-device-id": "thief-box" });
      expect((await e.app.inject({ ...forged, headers: { ...forged.headers, "x-nexus-device-id": PC } })).json()).toMatchObject({ error: { code: "SIGNATURE_INVALID" } });
      // an old signature, a replayed one, a body changed after signing
      expect((await e.app.inject(signed("GET", url, e.companion, undefined, Date.now() - 6 * 60_000))).json()).toMatchObject({ error: { code: "CLOCK_SKEW" } });
      const once = signed("GET", url, e.companion);
      expect((await e.app.inject(once)).statusCode).toBe(200);
      expect((await e.app.inject(once)).json()).toMatchObject({ error: { code: "SIGNATURE_REPLAYED" } });
      const good = signed("POST", "/api/v1/jarvis/companion/rotate", e.companion, { a: 1 });
      expect((await raw(good.headers, '{"a":2}')).json()).toMatchObject({ error: { code: "SIGNATURE_INVALID" } });
      // signed for another path
      const other = signed("GET", "/api/v1/jarvis/companion/status?x=1", e.companion);
      expect((await e.app.inject({ ...other, url })).json()).toMatchObject({ error: { code: "SIGNATURE_INVALID" } });
    } finally {
      await e.app.close();
    }
  });

  it("the kill switch turns every companion route off", async () => {
    const t = await setup(loadConfig({ ...process.env, NODE_ENV: "test", LOG_LEVEL: "silent", DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x",
      JWT_ACCESS_SECRET: "test-access-secret-minimum-32-characters-long", JWT_REFRESH_SECRET: "test-refresh-secret-minimum-32-characters-long",
      NEXUS_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", API_PUBLIC_URL: "https://nexus.example.com", JARVIS_COMPANION_ENABLED: "false" }));
    try {
      expect((await t.call("POST", "/api/v1/jarvis/companion/enroll", t.owner, { code: t.code(0), deviceId: PC, name: "PC", publicKey: PUB })).statusCode).toBe(503);
      expect((await t.call("GET", "/api/v1/jarvis/companion/status", {})).statusCode).toBe(503);
    } finally {
      await t.app.close();
    }
  });
});
