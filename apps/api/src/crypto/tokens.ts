import { createHash, randomBytes } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import type { DeviceScope } from "@nexus/shared-types";

const JWT_ISSUER = "nexus-api";
const JWT_AUDIENCE = "nexus-client";
const PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export interface AccessTokenClaims {
  userId: string;
  deviceId: string;
  sessionId: string;
  scopes: DeviceScope[];
}

export function generateOpaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function generatePairingCode(): string {
  const bytes = randomBytes(12);
  let chars = "";
  for (const byte of bytes) {
    chars += PAIRING_ALPHABET[byte % PAIRING_ALPHABET.length];
  }
  return `NX-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

export function hashToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export async function signAccessToken(
  claims: AccessTokenClaims,
  secret: string,
  ttlSeconds = 900
): Promise<string> {
  const key = new TextEncoder().encode(secret);
  return new SignJWT({
    did: claims.deviceId,
    sid: claims.sessionId,
    scp: claims.scopes
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(claims.userId)
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(key);
}

export async function verifyAccessToken(
  token: string,
  secret: string
): Promise<AccessTokenClaims> {
  const key = new TextEncoder().encode(secret);
  const { payload } = await jwtVerify(token, key, {
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE
  });

  if (
    typeof payload.sub !== "string" ||
    typeof payload.did !== "string" ||
    typeof payload.sid !== "string" ||
    !Array.isArray(payload.scp)
  ) {
    throw new Error("Invalid access token claims.");
  }

  return {
    userId: payload.sub,
    deviceId: payload.did,
    sessionId: payload.sid,
    scopes: payload.scp as DeviceScope[]
  };
}

export async function signChallengeToken(
  userId: string,
  secret: string,
  ttlSeconds = 300
): Promise<string> {
  const key = new TextEncoder().encode(secret);
  return new SignJWT({ purpose: "totp_challenge" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(key);
}

export async function verifyChallengeToken(token: string, secret: string): Promise<string> {
  const key = new TextEncoder().encode(secret);
  const { payload } = await jwtVerify(token, key, {
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE
  });
  if (typeof payload.sub !== "string" || payload.purpose !== "totp_challenge") {
    throw new Error("Invalid 2FA challenge token.");
  }
  return payload.sub;
}
