import type { AppConfig } from "../../config/env.js";
import { AppHttpError } from "../../errors/http-error.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";

/**
 * May this companion act right now? Checked when a ticket is issued, on every delivery and start (both transports)
 * and on every WebSocket tick, so revocation, expiry and the owner's switch apply to a live connection too.
 * Fails closed: if the state can not be read, the error propagates and nothing is delivered.
 * Codes are distinct so the PC knows which ones mean "enroll again" (only the 401s).
 */
export function companionGate(config: AppConfig, authRepo: Pick<AuthRepository, "findDeviceById" | "findUserById">) {
  return async (deviceId: string): Promise<void> => {
    if (!config.JARVIS_COMPANION_ENABLED) throw new AppHttpError(503, "COMPANION_DISABLED", "The desktop companion is turned off on this server.");
    const device = await authRepo.findDeviceById(deviceId);
    if (!device || device.revokedAt !== null) throw new AppHttpError(401, "COMPANION_REVOKED", "This PC's credential was revoked; enroll again.");
    if (!device.tokenExpiresAt || device.tokenExpiresAt.getTime() <= Date.now()) throw new AppHttpError(401, "DEVICE_TOKEN_EXPIRED", "Device token has expired; enroll again.");
    const owner = await authRepo.findUserById(device.userId);
    if (!owner || owner.companionDisabled) throw new AppHttpError(503, "COMPANION_PAUSED", "The owner switched Jarvis PC control off on the server.");
  };
}
