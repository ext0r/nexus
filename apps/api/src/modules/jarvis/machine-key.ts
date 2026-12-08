import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { AppHttpError } from "../../errors/http-error.js";

/**
 * D3 machine identity. At enrolment the PC sends the public half of a P-256 key it generated; the private half stays on
 * the PC, protected with DPAPI (software protection, not a TPM). Every companion request, and the WebSocket, then has to
 * be signed with it: a stolen token alone is not enough. Signatures are IEEE P1363 (r||s, 64 bytes), .NET's default.
 * The two message kinds carry different prefixes, so a WebSocket proof can never pass as a request signature.
 */
export const REQUEST_PREFIX = "NEXUS-COMPANION-REQ-v1";
export const WS_PREFIX = "NEXUS-COMPANION-WS-v1";
export const MAX_SKEW_MS = 5 * 60_000;

export function parsePublicKey(spkiBase64: string): KeyObject {
  let key: KeyObject;
  try {
    key = createPublicKey({ key: Buffer.from(spkiBase64, "base64"), format: "der", type: "spki" });
  } catch {
    throw new AppHttpError(400, "INVALID_PUBLIC_KEY", "The machine key is not a valid public key.");
  }
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new AppHttpError(400, "INVALID_PUBLIC_KEY", "The machine key must be ECDSA P-256.");
  }
  return key;
}

export const requestMessage = (timestamp: string, method: string, pathAndQuery: string, body: Buffer) =>
  `${REQUEST_PREFIX}\n${timestamp}\n${method.toUpperCase()}\n${pathAndQuery}\n${createHash("sha256").update(body).digest("hex")}`;

export const wsProofMessage = (deviceRowId: string, nonce: string) => `${WS_PREFIX}\n${deviceRowId}\n${nonce}`;

export function verifySignature(spkiBase64: string, message: string, signatureBase64: string): boolean {
  const sig = Buffer.from(signatureBase64, "base64");
  if (sig.length !== 64) return false;
  try {
    return verify("sha256", Buffer.from(message, "utf8"), { key: parsePublicKey(spkiBase64), dsaEncoding: "ieee-p1363" }, sig);
  } catch {
    return false;
  }
}

// shortcut: in this process only; with more than one API instance, move it to Redis with the same TTL
const seen = new Map<string, number>();

/**
 * Checks a companion request's signature headers: x-nexus-timestamp (ms since epoch) and x-nexus-signature.
 * Within the 5-minute window a signature is accepted once, so a captured request can not be sent again.
 */
export function checkRequestSignature(
  publicKey: string | null | undefined,
  request: { method: string; url: string; headers: Record<string, string | string[] | undefined>; rawBody?: Buffer },
  now = Date.now(),
  deviceId = ""
): void {
  if (!publicKey) throw new AppHttpError(401, "COMPANION_KEY_MISSING", "This PC has no machine key; enroll again.");
  const ts = request.headers["x-nexus-timestamp"];
  const sig = request.headers["x-nexus-signature"];
  if (typeof ts !== "string" || typeof sig !== "string" || !/^\d{13}$/.test(ts) || sig.length > 200) {
    throw new AppHttpError(401, "SIGNATURE_REQUIRED", "Companion requests must be signed with the machine key.");
  }
  if (Math.abs(now - Number(ts)) > MAX_SKEW_MS) throw new AppHttpError(401, "CLOCK_SKEW", "The PC's clock is more than 5 minutes off.");
  const message = requestMessage(ts, request.method, request.url, request.rawBody ?? Buffer.alloc(0));
  if (!verifySignature(publicKey, message, sig)) {
    throw new AppHttpError(401, "SIGNATURE_INVALID", "The machine signature does not match this PC's key.");
  }
  // keyed on what was signed, not on the signature: ECDSA signatures are malleable ((r, s) and (r, n-s) both verify)
  const used = createHash("sha256").update(`${deviceId}
${message}`).digest("hex");
  for (const [k, at] of seen) if (at < now - 2 * MAX_SKEW_MS) seen.delete(k);
  if (seen.has(used)) throw new AppHttpError(401, "SIGNATURE_REPLAYED", "This signed request was already used.");
  seen.set(used, now);
}
