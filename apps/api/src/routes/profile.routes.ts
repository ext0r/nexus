import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import type { AppConfig } from "../config/env.js";
import { AppHttpError } from "../errors/http-error.js";
import { requireScopes } from "../plugins/auth.js";
import type { AuthRepository } from "../repositories/auth.repository.js";

export const AVATAR_MAX_BYTES = 512 * 1024;

const NameBodySchema = Type.Object({
  displayName: Type.String({ minLength: 1, maxLength: 100 })
});

const AvatarBodySchema = Type.Object({
  // base64 of the cropped image; the decoded bytes are checked again below
  data: Type.String({ minLength: 8, maxLength: Math.ceil(AVATAR_MAX_BYTES / 3) * 4 })
});

/** Trusts the bytes, not a client-sent type: PNG, JPEG and WebP only. */
export function sniffImage(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

export function registerProfileRoutes(app: FastifyInstance, config: AppConfig, authRepo: AuthRepository): void {
  const requireClient = requireScopes(config, authRepo, ["client:full"]);

  // name and picture version; clients fetch the picture only when avatarUpdatedAt changes
  app.get("/api/v1/profile", { preHandler: requireClient }, async (request) => {
    const userId = request.auth!.userId;
    const user = await authRepo.findUserById(userId);
    if (!user) throw new AppHttpError(404, "USER_NOT_FOUND", "User not found.");
    const avatar = await authRepo.getAvatar(userId);
    return { username: user.username, displayName: user.displayName, avatarUpdatedAt: avatar?.updatedAt.toISOString() ?? null };
  });

  app.patch("/api/v1/profile", { preHandler: requireClient, schema: { body: NameBodySchema } }, async (request) => {
    const userId = request.auth!.userId;
    const displayName = (request.body as { displayName: string }).displayName.trim();
    if (!displayName) throw new AppHttpError(400, "INVALID_NAME", "Display name cannot be blank.");
    await authRepo.updateDisplayName(userId, displayName);
    await authRepo.appendSecurityEvent({ actorType: "user", actorId: userId, eventType: "profile_name_changed", ipAddress: request.ip, metadata: {} });
    return { displayName };
  });

  app.get("/api/v1/profile/avatar", { preHandler: requireClient }, async (request) => {
    const avatar = await authRepo.getAvatar(request.auth!.userId);
    if (!avatar) throw new AppHttpError(404, "NO_AVATAR", "No profile picture is set.");
    return { mime: avatar.mime, data: avatar.data, updatedAt: avatar.updatedAt.toISOString() };
  });

  app.put("/api/v1/profile/avatar", { preHandler: requireClient, bodyLimit: 1024 * 1024, schema: { body: AvatarBodySchema } }, async (request) => {
    const userId = request.auth!.userId;
    const bytes = Buffer.from((request.body as { data: string }).data, "base64");
    if (bytes.length === 0 || bytes.length > AVATAR_MAX_BYTES) throw new AppHttpError(413, "AVATAR_TOO_LARGE", "Pictures must be under 512 KB.");
    const mime = sniffImage(bytes);
    if (!mime) throw new AppHttpError(415, "AVATAR_TYPE", "Use a PNG, JPG or WebP picture.");
    await authRepo.setAvatar(userId, { mime, data: bytes.toString("base64") });
    await authRepo.appendSecurityEvent({ actorType: "user", actorId: userId, eventType: "profile_avatar_changed", ipAddress: request.ip, metadata: { bytes: bytes.length } });
    const avatar = await authRepo.getAvatar(userId);
    return { avatarUpdatedAt: avatar!.updatedAt.toISOString() };
  });

  app.delete("/api/v1/profile/avatar", { preHandler: requireClient }, async (request) => {
    const userId = request.auth!.userId;
    await authRepo.setAvatar(userId, null);
    await authRepo.appendSecurityEvent({ actorType: "user", actorId: userId, eventType: "profile_avatar_removed", ipAddress: request.ip, metadata: {} });
    return { avatarUpdatedAt: null };
  });
}
