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

export function verifyTotpCode(secretBase32: string, code: string): boolean {
  const sanitized = code.trim().replace(/\s+/g, "");
  if (!/^\d{6}$/.test(sanitized)) {
    return false;
  }

  const totp = new OTPAuth.TOTP({
    issuer: TOTP_ISSUER,
    algorithm: "SHA1",
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secretBase32)
  });

  const delta = totp.validate({ token: sanitized, window: 1 });
  return delta !== null;
}
