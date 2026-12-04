import * as OTPAuth from "otpauth";

const TOTP_ISSUER = "Nexus";

export function generateTotpSecret(username: string): {
  secretBase32: string;
  otpauthUri: string;
} {
  const secret = new OTPAuth.Secret({ size: 20 });
  const totp = new OTPAuth.TOTP({
    issuer: TOTP_ISSUER,
    label: username,
    algorithm: "SHA1",
    digits: 6,
    period: 30,
    secret
  });
  return {
    secretBase32: secret.base32,
    otpauthUri: totp.toString()
  };
}

/** Returns the absolute time step the code matched (for replay tracking), or null when invalid. */
export function matchTotpStep(secretBase32: string, code: string, now = Date.now()): number | null {
  const sanitized = code.trim().replace(/\s+/g, "");
  if (!/^\d{6}$/.test(sanitized)) {
    return null;
  }

  const totp = new OTPAuth.TOTP({
    issuer: TOTP_ISSUER,
    algorithm: "SHA1",
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secretBase32)
  });

  const delta = totp.validate({ token: sanitized, window: 1, timestamp: now });
  return delta === null ? null : Math.floor(now / 1000 / 30) + delta;
}

export function verifyTotpCode(secretBase32: string, code: string): boolean {
  return matchTotpStep(secretBase32, code) !== null;
}
