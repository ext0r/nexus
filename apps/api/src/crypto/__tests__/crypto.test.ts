import * as OTPAuth from "otpauth";
import { describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret } from "../encryption.js";
import { hashPassword, verifyPassword } from "../password.js";
import {
  generateOpaqueToken,
  generatePairingCode,
  hashToken,
  signAccessToken,
  signChallengeToken,
  verifyAccessToken,
  verifyChallengeToken
} from "../tokens.js";
import { generateTotpSecret, verifyTotpCode } from "../totp.js";

const TEST_HEX_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const OTHER_HEX_KEY = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
const JWT_SECRET = "test-jwt-secret-at-least-32-characters-long";

describe("AES-256-GCM encryption", () => {
  it("encrypts and decrypts secrets cleanly", () => {
    const encrypted = encryptSecret("oauth-refresh-token-value", TEST_HEX_KEY, 2);
    expect(encrypted).not.toContain("oauth-refresh-token-value");
    expect(decryptSecret(encrypted, TEST_HEX_KEY)).toBe("oauth-refresh-token-value");
  });

  it("fails on wrong key or tampered payload", () => {
    const encrypted = encryptSecret("sensitive", TEST_HEX_KEY);
    expect(() => decryptSecret(encrypted, OTHER_HEX_KEY)).toThrow();

    const parsed = JSON.parse(encrypted) as { ciphertext: string; iv: string; authTag: string };
    parsed.ciphertext = Buffer.from("tampered").toString("base64");
    expect(() => decryptSecret(JSON.stringify(parsed), TEST_HEX_KEY)).toThrow();
  });
});

describe("Argon2id password hashing", () => {
  it("hashes and verifies passwords", async () => {
    const hash = await hashPassword("CorrectHorseBatteryStaple!");
    expect(hash.startsWith("$argon2id$")).toBe(true);
    expect(await verifyPassword(hash, "CorrectHorseBatteryStaple!")).toBe(true);
    expect(await verifyPassword(hash, "WrongPassword")).toBe(false);
  });
});

describe("Tokens and JWTs", () => {
  it("generates unique opaque tokens, pairing codes, and deterministic SHA-256 hashes", () => {
    const token = generateOpaqueToken();
    const code = generatePairingCode();
    expect(token.length).toBeGreaterThanOrEqual(40);
    expect(code).toMatch(/^NX-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(hashToken(token)).toHaveLength(64);
    expect(hashToken(token)).toBe(hashToken(token));
  });

  it("signs and verifies access and challenge JWTs", async () => {
    const access = await signAccessToken(
      {
        userId: "user-1",
        deviceId: "dev-1",
        sessionId: "sess-1",
        scopes: ["client:full"]
      },
      JWT_SECRET
    );
    const claims = await verifyAccessToken(access, JWT_SECRET);
    expect(claims.userId).toBe("user-1");
    expect(claims.scopes).toEqual(["client:full"]);
    await expect(verifyAccessToken(access, "wrong-secret-at-least-32-characters-long")).rejects.toThrow();

    const challenge = await signChallengeToken("user-1", JWT_SECRET);
    expect(await verifyChallengeToken(challenge, JWT_SECRET)).toBe("user-1");
  });
});

describe("TOTP 2FA", () => {
  it("validates generated 6-digit TOTP codes and rejects wrong codes", () => {
    const { secretBase32, otpauthUri } = generateTotpSecret("xtor");
    expect(otpauthUri).toContain("otpauth://totp/");
    expect(otpauthUri).toContain("Nexus");

    const validCode = new OTPAuth.TOTP({
      issuer: "Nexus",
      algorithm: "SHA1",
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(secretBase32)
    }).generate();

    expect(verifyTotpCode(secretBase32, validCode)).toBe(true);
    expect(verifyTotpCode(secretBase32, "000000")).toBe(false);
    expect(verifyTotpCode(secretBase32, "abc")).toBe(false);
  });
});
