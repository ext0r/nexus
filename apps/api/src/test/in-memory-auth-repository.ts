import { randomUUID } from "node:crypto";
import type { DevicePlatform, DeviceScope } from "@nexus/shared-types";
import type {
  AuthRepository,
  AvatarRecord,
  DeviceRecord,
  PairingCodeRecord,
  SecurityEventRecord,
  SessionRecord,
  UserRecord
} from "../repositories/auth.repository.js";

export class InMemoryAuthRepository implements AuthRepository {
  private users: UserRecord[] = [];
  private devices: DeviceRecord[] = [];
  private pairingCodes: PairingCodeRecord[] = [];
  private sessions: SessionRecord[] = [];
  private events: SecurityEventRecord[] = [];
  private nextEventId = 1;

  async countUsers(): Promise<number> {
    return this.users.length;
  }

  async listUserIds(): Promise<string[]> {
    return this.users.map((u) => u.id);
  }

  async createUser(input: {
    username: string;
    displayName: string;
    passwordHash: string;
    totpSecretEnc: string;
    totpEnabled: boolean;
  }): Promise<UserRecord> {
    const record: UserRecord = {
      id: randomUUID(),
      ...input,
      createdAt: new Date()
    };
    this.users.push(record);
    return record;
  }

  async findUserById(userId: string): Promise<UserRecord | null> {
    return this.users.find((u) => u.id === userId) ?? null;
  }

  async setCompanionDisabled(userId: string, disabled: boolean): Promise<void> {
    const u = this.users.find((x) => x.id === userId);
    if (u) u.companionDisabled = disabled;
  }

  async findUserByUsername(username: string): Promise<UserRecord | null> {
    return this.users.find((u) => u.username === username) ?? null;
  }

  private avatars = new Map<string, AvatarRecord>();

  async updateDisplayName(userId: string, displayName: string): Promise<void> {
    const user = this.users.find((u) => u.id === userId);
    if (user) user.displayName = displayName;
  }

  async getAvatar(userId: string): Promise<AvatarRecord | null> {
    return this.avatars.get(userId) ?? null;
  }

  async setAvatar(userId: string, avatar: { mime: string; data: string } | null): Promise<void> {
    if (avatar) this.avatars.set(userId, { ...avatar, updatedAt: new Date() });
    else this.avatars.delete(userId);
  }

  async updateUserTotp(
    userId: string,
    totpSecretEnc: string,
    totpEnabled: boolean
  ): Promise<void> {
    const user = this.users.find((u) => u.id === userId);
    if (user) {
      user.totpSecretEnc = totpSecretEnc;
      user.totpEnabled = totpEnabled;
    }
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
    const now = new Date();
    const record: DeviceRecord = {
      id: randomUUID(),
      userId: input.userId,
      name: input.name,
      platform: input.platform,
      deviceFingerprint: input.deviceFingerprint,
      apnsTokenEnc: null,
      pushEndpointEnc: null,
      tokenHash: input.tokenHash,
      scopes: [...input.scopes],
      lastSeenAt: now,
      revokedAt: null,
      createdAt: now,
      tokenExpiresAt: input.tokenExpiresAt ?? null,
      previousTokenHash: null,
      previousTokenExpiresAt: null,
      publicKey: input.publicKey ?? null
    };
    this.devices.push(record);
    return record;
  }

  async findDeviceById(deviceId: string): Promise<DeviceRecord | null> {
    return this.devices.find((d) => d.id === deviceId) ?? null;
  }

  async findDeviceByTokenHash(tokenHash: string): Promise<DeviceRecord | null> {
    const now = Date.now();
    return (
      this.devices.find(
        (d) => d.revokedAt === null && (d.tokenHash === tokenHash || (d.previousTokenHash === tokenHash && (d.previousTokenExpiresAt?.getTime() ?? 0) > now))
      ) ?? null
    );
  }

  async rotateDeviceToken(deviceId: string, input: { presentedHash: string; tokenHash: string; tokenExpiresAt: Date; previousValidUntil: Date }): Promise<boolean> {
    const d = this.devices.find((x) => x.id === deviceId && x.tokenHash === input.presentedHash && x.revokedAt === null);
    if (!d) return false;
    d.previousTokenHash = d.tokenHash;
    d.previousTokenExpiresAt = input.previousValidUntil;
    d.tokenHash = input.tokenHash;
    d.tokenExpiresAt = input.tokenExpiresAt;
    return true;
  }

  async findReusableInteractiveDevice(
    userId: string,
    platform: DevicePlatform,
    fingerprint: string | null
  ): Promise<DeviceRecord | null> {
    if (!fingerprint) {
      return null;
    }
    return (
      this.devices.find(
        (d) =>
          d.userId === userId &&
          d.platform === platform &&
          d.deviceFingerprint === fingerprint &&
          d.revokedAt === null
      ) ?? null
    );
  }

  async touchDeviceLastSeen(deviceId: string, at: Date): Promise<void> {
    const device = this.devices.find((d) => d.id === deviceId);
    if (device) {
      device.lastSeenAt = at;
    }
  }

  async listDevicesByUser(userId: string): Promise<DeviceRecord[]> {
    return this.devices
      .filter((d) => d.userId === userId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async revokeDevice(deviceId: string, userId: string, at: Date): Promise<boolean> {
    const device = this.devices.find(
      (d) => d.id === deviceId && d.userId === userId && d.revokedAt === null
    );
    if (!device) {
      return false;
    }
    device.revokedAt = at;
    return true;
  }

  async createPairingCode(input: {
    userId: string;
    name: string;
    platform: DevicePlatform;
    scopes: DeviceScope[];
    codeHash: string;
    expiresAt: Date;
  }): Promise<PairingCodeRecord> {
    const record: PairingCodeRecord = {
      id: randomUUID(),
      userId: input.userId,
      name: input.name,
      platform: input.platform,
      scopes: [...input.scopes],
      codeHash: input.codeHash,
      expiresAt: input.expiresAt,
      consumedAt: null,
      createdAt: new Date()
    };
    this.pairingCodes.push(record);
    return record;
  }

  async consumePairingCode(codeHash: string, now: Date): Promise<PairingCodeRecord | null> {
    const record = this.pairingCodes.find(
      (p) => p.codeHash === codeHash && p.consumedAt === null
    );
    if (!record) {
      return null;
    }
    record.consumedAt = now;
    if (record.expiresAt.getTime() <= now.getTime()) {
      return null;
    }
    return record;
  }

  async deleteExpiredPairingCodes(before: Date): Promise<number> {
    const prev = this.pairingCodes.length;
    this.pairingCodes = this.pairingCodes.filter((p) => p.expiresAt >= before);
    return prev - this.pairingCodes.length;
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
    const record: SessionRecord = {
      id: randomUUID(),
      ...input,
      rotatedAt: null,
      revokedAt: null,
      createdAt: new Date()
    };
    this.sessions.push(record);
    return record;
  }

  async findSessionById(sessionId: string): Promise<SessionRecord | null> {
    return this.sessions.find((s) => s.id === sessionId) ?? null;
  }

  async findSessionByRefreshHash(refreshTokenHash: string): Promise<SessionRecord | null> {
    return this.sessions.find((s) => s.refreshTokenHash === refreshTokenHash) ?? null;
  }

  async markSessionRotated(sessionId: string, at: Date): Promise<void> {
    const session = this.sessions.find((s) => s.id === sessionId);
    if (session) {
      session.rotatedAt = at;
    }
  }

  async revokeSession(sessionId: string, userId: string, at: Date): Promise<boolean> {
    const session = this.sessions.find(
      (s) => s.id === sessionId && s.userId === userId && s.revokedAt === null
    );
    if (!session) {
      return false;
    }
    session.revokedAt = at;
    return true;
  }

  async revokeSessionFamily(familyId: string, at: Date): Promise<void> {
    for (const session of this.sessions) {
      if (session.familyId === familyId && session.revokedAt === null) {
        session.revokedAt = at;
      }
    }
  }

  async revokeSessionsByDevice(deviceId: string, at: Date): Promise<void> {
    for (const session of this.sessions) {
      if (session.deviceId === deviceId && session.revokedAt === null) {
        session.revokedAt = at;
      }
    }
  }

  async listSessionsByUser(userId: string): Promise<SessionRecord[]> {
    return this.sessions
      .filter((s) => s.userId === userId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async deleteExpiredSessions(before: Date): Promise<number> {
    const prev = this.sessions.length;
    this.sessions = this.sessions.filter((s) => s.expiresAt >= before);
    return prev - this.sessions.length;
  }

  async appendSecurityEvent(input: {
    actorType: "user" | "device" | "ai" | "system";
    actorId: string | null;
    eventType: string;
    ipAddress: string | null;
    metadata?: Record<string, unknown>;
  }): Promise<SecurityEventRecord> {
    const record: SecurityEventRecord = {
      id: this.nextEventId++,
      actorType: input.actorType,
      actorId: input.actorId,
      eventType: input.eventType,
      ipAddress: input.ipAddress,
      metadata: input.metadata ?? {},
      createdAt: new Date()
    };
    this.events.push(record);
    return record;
  }

  async listSecurityEvents(limit: number): Promise<SecurityEventRecord[]> {
    return [...this.events]
      .sort((a, b) => b.id - a.id)
      .slice(0, limit);
  }
}
