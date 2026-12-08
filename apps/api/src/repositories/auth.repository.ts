import { and, desc, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import type { DevicePlatform, DeviceScope } from "@nexus/shared-types";
import type { NexusDb } from "../db/client.js";
import {
  devices,
  pairingCodes,
  securityEvents,
  sessions,
  users
} from "../db/schema.js";

export interface UserRecord {
  id: string;
  username: string;
  displayName: string;
  passwordHash: string;
  totpSecretEnc: string;
  totpEnabled: boolean;
  createdAt: Date;
  companionDisabled?: boolean;
}

export interface AvatarRecord {
  mime: string;
  data: string;
  updatedAt: Date;
}

export interface DeviceRecord {
  id: string;
  userId: string;
  name: string;
  platform: DevicePlatform;
  deviceFingerprint: string | null;
  apnsTokenEnc: string | null;
  pushEndpointEnc: string | null;
  tokenHash: string | null;
  scopes: DeviceScope[];
  lastSeenAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  tokenExpiresAt: Date | null;
  previousTokenHash: string | null;
  previousTokenExpiresAt: Date | null;
  publicKey?: string | null;
}

export interface PairingCodeRecord {
  id: string;
  userId: string;
  name: string;
  platform: DevicePlatform;
  scopes: DeviceScope[];
  codeHash: string;
  expiresAt: Date;
  consumedAt: Date | null;
  createdAt: Date;
}

export interface SessionRecord {
  id: string;
  userId: string;
  deviceId: string;
  familyId: string;
  refreshTokenHash: string;
  ipAddress: string | null;
  userAgent: string | null;
  expiresAt: Date;
  rotatedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface SecurityEventRecord {
  id: number;
  actorType: "user" | "device" | "ai" | "system";
  actorId: string | null;
  eventType: string;
  ipAddress: string | null;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

export interface AuthRepository {
  countUsers(): Promise<number>;
  listUserIds(): Promise<string[]>;
  createUser(input: {
    username: string;
    displayName: string;
    passwordHash: string;
    totpSecretEnc: string;
    totpEnabled: boolean;
  }): Promise<UserRecord>;
  findUserById(userId: string): Promise<UserRecord | null>;
  setCompanionDisabled(userId: string, disabled: boolean): Promise<void>;
  findUserByUsername(username: string): Promise<UserRecord | null>;
  updateUserTotp(userId: string, totpSecretEnc: string, totpEnabled: boolean): Promise<void>;
  updateDisplayName(userId: string, displayName: string): Promise<void>;
  getAvatar(userId: string): Promise<AvatarRecord | null>;
  setAvatar(userId: string, avatar: { mime: string; data: string } | null): Promise<void>;

  createDevice(input: {
    userId: string;
    name: string;
    platform: DevicePlatform;
    deviceFingerprint: string | null;
    tokenHash: string | null;
    scopes: DeviceScope[];
    tokenExpiresAt?: Date | null;
    publicKey?: string | null;
  }): Promise<DeviceRecord>;
  findDeviceById(deviceId: string): Promise<DeviceRecord | null>;
  /** the current token, or the previous one while its post-rotation grace lasts */
  findDeviceByTokenHash(tokenHash: string): Promise<DeviceRecord | null>;
  /** false when the presented token is no longer the current one */
  rotateDeviceToken(deviceId: string, input: { presentedHash: string; tokenHash: string; tokenExpiresAt: Date; previousValidUntil: Date }): Promise<boolean>;
  findReusableInteractiveDevice(
    userId: string,
    platform: DevicePlatform,
    fingerprint: string | null
  ): Promise<DeviceRecord | null>;
  touchDeviceLastSeen(deviceId: string, at: Date): Promise<void>;
  listDevicesByUser(userId: string): Promise<DeviceRecord[]>;
  revokeDevice(deviceId: string, userId: string, at: Date): Promise<boolean>;

  createPairingCode(input: {
    userId: string;
    name: string;
    platform: DevicePlatform;
    scopes: DeviceScope[];
    codeHash: string;
    expiresAt: Date;
  }): Promise<PairingCodeRecord>;
  consumePairingCode(codeHash: string, now: Date): Promise<PairingCodeRecord | null>;
  deleteExpiredPairingCodes(before: Date): Promise<number>;

  createSession(input: {
    userId: string;
    deviceId: string;
    familyId: string;
    refreshTokenHash: string;
    ipAddress: string | null;
    userAgent: string | null;
    expiresAt: Date;
  }): Promise<SessionRecord>;
  findSessionById(sessionId: string): Promise<SessionRecord | null>;
  findSessionByRefreshHash(refreshTokenHash: string): Promise<SessionRecord | null>;
  markSessionRotated(sessionId: string, at: Date): Promise<void>;
  revokeSession(sessionId: string, userId: string, at: Date): Promise<boolean>;
  revokeSessionFamily(familyId: string, at: Date): Promise<void>;
  revokeSessionsByDevice(deviceId: string, at: Date): Promise<void>;
  listSessionsByUser(userId: string): Promise<SessionRecord[]>;
  deleteExpiredSessions(before: Date): Promise<number>;

  appendSecurityEvent(input: {
    actorType: "user" | "device" | "ai" | "system";
    actorId: string | null;
    eventType: string;
    ipAddress: string | null;
    metadata?: Record<string, unknown>;
  }): Promise<SecurityEventRecord>;
  listSecurityEvents(limit: number): Promise<SecurityEventRecord[]>;
}

export class DrizzleAuthRepository implements AuthRepository {
  constructor(private readonly db: NexusDb) {}

  async countUsers(): Promise<number> {
    const rows = await this.db.select({ id: users.id }).from(users);
    return rows.length;
  }

  async listUserIds(): Promise<string[]> {
    return (await this.db.select({ id: users.id }).from(users)).map((r) => r.id);
  }

  async createUser(input: {
    username: string;
    displayName: string;
    passwordHash: string;
    totpSecretEnc: string;
    totpEnabled: boolean;
  }): Promise<UserRecord> {
    const [created] = await this.db.insert(users).values(input).returning();
    if (!created) {
      throw new Error("Failed to insert user record.");
    }
    return created;
  }

  async findUserById(userId: string): Promise<UserRecord | null> {
    const [row] = await this.db.select().from(users).where(eq(users.id, userId)).limit(1);
    return row ?? null;
  }

  async findUserByUsername(username: string): Promise<UserRecord | null> {
    const [row] = await this.db.select().from(users).where(eq(users.username, username)).limit(1);
    return row ?? null;
  }

  async setCompanionDisabled(userId: string, disabled: boolean): Promise<void> {
    await this.db.update(users).set({ companionDisabled: disabled }).where(eq(users.id, userId));
  }

  async updateDisplayName(userId: string, displayName: string): Promise<void> {
    await this.db.update(users).set({ displayName }).where(eq(users.id, userId));
  }

  async getAvatar(userId: string): Promise<AvatarRecord | null> {
    const [row] = await this.db
      .select({ mime: users.avatarMime, data: users.avatarData, updatedAt: users.avatarUpdatedAt })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!row?.mime || !row.data || !row.updatedAt) return null;
    return { mime: row.mime, data: row.data, updatedAt: row.updatedAt };
  }

  async setAvatar(userId: string, avatar: { mime: string; data: string } | null): Promise<void> {
    await this.db
      .update(users)
      .set(avatar ? { avatarMime: avatar.mime, avatarData: avatar.data, avatarUpdatedAt: new Date() } : { avatarMime: null, avatarData: null, avatarUpdatedAt: null })
      .where(eq(users.id, userId));
  }

  async updateUserTotp(
    userId: string,
    totpSecretEnc: string,
    totpEnabled: boolean
  ): Promise<void> {
    await this.db
      .update(users)
      .set({ totpSecretEnc, totpEnabled })
      .where(eq(users.id, userId));
  }

  async createDevice(input: {
    userId: string;
    name: string;
    platform: DevicePlatform;
    deviceFingerprint: string | null;
    tokenHash: string | null;
    scopes: DeviceScope[];
    tokenExpiresAt?: Date | null;
    publicKey?: string | null;
  }): Promise<DeviceRecord> {
    const [created] = await this.db
      .insert(devices)
      .values({
        userId: input.userId,
        name: input.name,
        platform: input.platform,
        deviceFingerprint: input.deviceFingerprint,
        tokenHash: input.tokenHash,
        scopes: input.scopes,
        tokenExpiresAt: input.tokenExpiresAt ?? null,
        publicKey: input.publicKey ?? null,
        lastSeenAt: new Date()
      })
      .returning();
    if (!created) {
      throw new Error("Failed to insert device record.");
    }
    return created;
  }

  async findDeviceById(deviceId: string): Promise<DeviceRecord | null> {
    const [row] = await this.db.select().from(devices).where(eq(devices.id, deviceId)).limit(1);
    return row ?? null;
  }

  async findDeviceByTokenHash(tokenHash: string): Promise<DeviceRecord | null> {
    const [row] = await this.db
      .select()
      .from(devices)
      .where(
        and(
          or(eq(devices.tokenHash, tokenHash), and(eq(devices.previousTokenHash, tokenHash), gt(devices.previousTokenExpiresAt, new Date()))),
          isNull(devices.revokedAt)
        )
      )
      .limit(1);
    return row ?? null;
  }

  async rotateDeviceToken(deviceId: string, input: { presentedHash: string; tokenHash: string; tokenExpiresAt: Date; previousValidUntil: Date }): Promise<boolean> {
    const rows = await this.db
      .update(devices)
      .set({ previousTokenHash: sql`${devices.tokenHash}`, previousTokenExpiresAt: input.previousValidUntil, tokenHash: input.tokenHash, tokenExpiresAt: input.tokenExpiresAt })
      .where(and(eq(devices.id, deviceId), eq(devices.tokenHash, input.presentedHash), isNull(devices.revokedAt)))
      .returning({ id: devices.id });
    return rows.length > 0;
  }

  async findReusableInteractiveDevice(
    userId: string,
    platform: DevicePlatform,
    fingerprint: string | null
  ): Promise<DeviceRecord | null> {
    if (!fingerprint) {
      return null;
    }
    const [row] = await this.db
      .select()
      .from(devices)
      .where(
        and(
          eq(devices.userId, userId),
          eq(devices.platform, platform),
          eq(devices.deviceFingerprint, fingerprint),
          isNull(devices.revokedAt)
        )
      )
      .limit(1);
    return row ?? null;
  }

  async touchDeviceLastSeen(deviceId: string, at: Date): Promise<void> {
    await this.db.update(devices).set({ lastSeenAt: at }).where(eq(devices.id, deviceId));
  }

  async listDevicesByUser(userId: string): Promise<DeviceRecord[]> {
    return this.db
      .select()
      .from(devices)
      .where(eq(devices.userId, userId))
      .orderBy(desc(devices.createdAt));
  }

  async revokeDevice(deviceId: string, userId: string, at: Date): Promise<boolean> {
    const updated = await this.db
      .update(devices)
      .set({ revokedAt: at })
      .where(and(eq(devices.id, deviceId), eq(devices.userId, userId), isNull(devices.revokedAt)))
      .returning({ id: devices.id });
    return updated.length > 0;
  }

  async createPairingCode(input: {
    userId: string;
    name: string;
    platform: DevicePlatform;
    scopes: DeviceScope[];
    codeHash: string;
    expiresAt: Date;
  }): Promise<PairingCodeRecord> {
    const [created] = await this.db.insert(pairingCodes).values(input).returning();
    if (!created) {
      throw new Error("Failed to insert pairing code.");
    }
    return created;
  }

  async consumePairingCode(codeHash: string, now: Date): Promise<PairingCodeRecord | null> {
    const [consumed] = await this.db
      .update(pairingCodes)
      .set({ consumedAt: now })
      .where(
        and(
          eq(pairingCodes.codeHash, codeHash),
          isNull(pairingCodes.consumedAt)
        )
      )
      .returning();

    if (!consumed || consumed.expiresAt.getTime() <= now.getTime()) {
      return null;
    }
    return consumed;
  }

  async deleteExpiredPairingCodes(before: Date): Promise<number> {
    const deleted = await this.db
      .delete(pairingCodes)
      .where(lt(pairingCodes.expiresAt, before))
      .returning({ id: pairingCodes.id });
    return deleted.length;
  }

  async createSession(input: {
    userId: string;
    deviceId: string;
    familyId: string;
    refreshTokenHash: string;
    ipAddress: string | null;
    userAgent: string | null;
    expiresAt: Date;
  }): Promise<SessionRecord> {
    const [created] = await this.db.insert(sessions).values(input).returning();
    if (!created) {
      throw new Error("Failed to insert session record.");
    }
    return created;
  }

  async findSessionById(sessionId: string): Promise<SessionRecord | null> {
    const [row] = await this.db
      .select()
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .limit(1);
    return row ?? null;
  }

  async findSessionByRefreshHash(refreshTokenHash: string): Promise<SessionRecord | null> {
    const [row] = await this.db
      .select()
      .from(sessions)
      .where(eq(sessions.refreshTokenHash, refreshTokenHash))
      .limit(1);
    return row ?? null;
  }

  async markSessionRotated(sessionId: string, at: Date): Promise<void> {
    await this.db.update(sessions).set({ rotatedAt: at }).where(eq(sessions.id, sessionId));
  }

  async revokeSession(sessionId: string, userId: string, at: Date): Promise<boolean> {
    const updated = await this.db
      .update(sessions)
      .set({ revokedAt: at })
      .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId), isNull(sessions.revokedAt)))
      .returning({ id: sessions.id });
    return updated.length > 0;
  }

  async revokeSessionFamily(familyId: string, at: Date): Promise<void> {
    await this.db
      .update(sessions)
      .set({ revokedAt: at })
      .where(and(eq(sessions.familyId, familyId), isNull(sessions.revokedAt)));
  }

  async revokeSessionsByDevice(deviceId: string, at: Date): Promise<void> {
    await this.db
      .update(sessions)
      .set({ revokedAt: at })
      .where(and(eq(sessions.deviceId, deviceId), isNull(sessions.revokedAt)));
  }

  async listSessionsByUser(userId: string): Promise<SessionRecord[]> {
    return this.db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, userId))
      .orderBy(desc(sessions.createdAt));
  }

  async deleteExpiredSessions(before: Date): Promise<number> {
    const deleted = await this.db
      .delete(sessions)
      .where(lt(sessions.expiresAt, before))
      .returning({ id: sessions.id });
    return deleted.length;
  }

  async appendSecurityEvent(input: {
    actorType: "user" | "device" | "ai" | "system";
    actorId: string | null;
    eventType: string;
    ipAddress: string | null;
    metadata?: Record<string, unknown>;
  }): Promise<SecurityEventRecord> {
    const [created] = await this.db
      .insert(securityEvents)
      .values({
        actorType: input.actorType,
        actorId: input.actorId,
        eventType: input.eventType,
        ipAddress: input.ipAddress,
        metadata: input.metadata ?? {}
      })
      .returning();
    if (!created) {
      throw new Error("Failed to insert security event.");
    }
    return created;
  }

  async listSecurityEvents(limit: number): Promise<SecurityEventRecord[]> {
    return this.db
      .select()
      .from(securityEvents)
      .orderBy(desc(securityEvents.createdAt), desc(securityEvents.id))
      .limit(limit);
  }
}
