import { and, desc, eq, inArray } from "drizzle-orm";
import type {
  CarrierCode,
  PackageStatus,
  PackageTrackingSource
} from "@nexus/shared-types";
import type { NexusDb } from "../../db/client.js";
import { packageEvents, packages } from "../../db/schema.js";

export interface PackageRecord {
  id: string;
  userId: string;
  trackingNumber: string;
  carrierCode: CarrierCode;
  carrierName: string;
  customLabel: string | null;
  trackingSource: PackageTrackingSource;
  status: PackageStatus;
  estimatedDeliveryAt: Date | null;
  deliveredAt: Date | null;
  sourceEmailId: string | null;
  trackingUrl: string | null;
  isArchived: boolean;
  lastCheckedAt: Date | null;
  createdAt: Date;
}

export interface PackageEventRecord {
  id: number;
  packageId: string;
  occurredAt: Date;
  status: PackageStatus;
  description: string;
  location: string | null;
  rawPayload: Record<string, unknown> | null;
}

export interface UpsertPackageInput {
  userId: string;
  trackingNumber: string;
  carrierCode: CarrierCode;
  carrierName: string;
  customLabel: string | null;
  trackingSource: PackageTrackingSource;
  status: PackageStatus;
  estimatedDeliveryAt: Date | null;
  deliveredAt: Date | null;
  sourceEmailId: string | null;
  trackingUrl: string | null;
}

export interface PackageRepository {
  upsertPackage(input: UpsertPackageInput): Promise<{
    record: PackageRecord;
    created: boolean;
    previousStatus: PackageStatus | null;
  }>;
  findById(packageId: string, userId: string): Promise<PackageRecord | null>;
  listPackages(input: {
    userId: string;
    status?: PackageStatus;
    archived?: boolean;
    limit: number;
  }): Promise<PackageRecord[]>;
  listActiveForPolling(): Promise<PackageRecord[]>;
  updatePackage(
    packageId: string,
    userId: string,
    patch: { customLabel?: string | null; isArchived?: boolean }
  ): Promise<PackageRecord | null>;
  updateTrackingState(
    packageId: string,
    patch: {
      status: PackageStatus;
      trackingSource?: PackageTrackingSource;
      estimatedDeliveryAt?: Date | null;
      deliveredAt?: Date | null;
      lastCheckedAt: Date;
    }
  ): Promise<PackageRecord | null>;
  deletePackage(packageId: string, userId: string): Promise<boolean>;
  addEvents(
    packageId: string,
    events: Array<{
      occurredAt: Date;
      status: PackageStatus;
      description: string;
      location: string | null;
      rawPayload?: Record<string, unknown>;
    }>
  ): Promise<number>;
  listEvents(packageId: string): Promise<PackageEventRecord[]>;
}

const TERMINAL_STATUSES: PackageStatus[] = ["delivered", "expired"];

export class DrizzlePackageRepository implements PackageRepository {
  constructor(private readonly db: NexusDb) {}

  async upsertPackage(input: UpsertPackageInput): Promise<{
    record: PackageRecord;
    created: boolean;
    previousStatus: PackageStatus | null;
  }> {
    const normalizedNum = input.trackingNumber.trim().toUpperCase();
    const [existing] = await this.db
      .select()
      .from(packages)
      .where(and(eq(packages.userId, input.userId), eq(packages.trackingNumber, normalizedNum)))
      .limit(1);

    if (!existing) {
      const [created] = await this.db
        .insert(packages)
        .values({
          ...input,
          trackingNumber: normalizedNum
        })
        .returning();
      if (!created) throw new Error("Failed to insert package.");
      return { record: created, created: true, previousStatus: null };
    }

    const nextStatus =
      existing.status === "delivered" ? "delivered" : input.status;
    const [updated] = await this.db
      .update(packages)
      .set({
        status: nextStatus,
        estimatedDeliveryAt: input.estimatedDeliveryAt ?? existing.estimatedDeliveryAt,
        deliveredAt:
          nextStatus === "delivered" ? (existing.deliveredAt ?? input.deliveredAt ?? new Date()) : null,
        lastCheckedAt: new Date()
      })
      .where(eq(packages.id, existing.id))
      .returning();

    if (!updated) throw new Error("Failed to update package.");
    return { record: updated, created: false, previousStatus: existing.status };
  }

  async findById(packageId: string, userId: string): Promise<PackageRecord | null> {
    const [row] = await this.db
      .select()
      .from(packages)
      .where(and(eq(packages.id, packageId), eq(packages.userId, userId)))
      .limit(1);
    return row ?? null;
  }

  async listPackages(input: {
    userId: string;
    status?: PackageStatus;
    archived?: boolean;
    limit: number;
  }): Promise<PackageRecord[]> {
    const conditions = [
      eq(packages.userId, input.userId),
      eq(packages.isArchived, input.archived ?? false)
    ];
    if (input.status) {
      conditions.push(eq(packages.status, input.status));
    }

    return this.db
      .select()
      .from(packages)
      .where(and(...conditions))
      .orderBy(desc(packages.createdAt))
      .limit(input.limit);
  }

  async listActiveForPolling(): Promise<PackageRecord[]> {
    const rows = await this.db
      .select()
      .from(packages)
      .where(
        and(
          eq(packages.isArchived, false),
          inArray(packages.status, [
            "pending",
            "info_received",
            "in_transit",
            "out_for_delivery",
            "exception"
          ])
        )
      );
    return rows.filter((r) => !TERMINAL_STATUSES.includes(r.status));
  }

  async updatePackage(
    packageId: string,
    userId: string,
    patch: { customLabel?: string | null; isArchived?: boolean }
  ): Promise<PackageRecord | null> {
    const updates: Partial<typeof packages.$inferInsert> = {};
    if (patch.customLabel !== undefined) updates.customLabel = patch.customLabel;
    if (patch.isArchived !== undefined) updates.isArchived = patch.isArchived;
    if (Object.keys(updates).length === 0) {
      return this.findById(packageId, userId);
    }

    const [updated] = await this.db
      .update(packages)
      .set(updates)
      .where(and(eq(packages.id, packageId), eq(packages.userId, userId)))
      .returning();
    return updated ?? null;
  }

  async updateTrackingState(
    packageId: string,
    patch: {
      status: PackageStatus;
      trackingSource?: PackageTrackingSource;
      estimatedDeliveryAt?: Date | null;
      deliveredAt?: Date | null;
      lastCheckedAt: Date;
    }
  ): Promise<PackageRecord | null> {
    const updates: Partial<typeof packages.$inferInsert> = {
      status: patch.status,
      lastCheckedAt: patch.lastCheckedAt
    };
    if (patch.trackingSource !== undefined) updates.trackingSource = patch.trackingSource;
    if (patch.estimatedDeliveryAt !== undefined) {
      updates.estimatedDeliveryAt = patch.estimatedDeliveryAt;
    }
    if (patch.deliveredAt !== undefined) updates.deliveredAt = patch.deliveredAt;

    const [updated] = await this.db
      .update(packages)
      .set(updates)
      .where(eq(packages.id, packageId))
      .returning();
    return updated ?? null;
  }

  async deletePackage(packageId: string, userId: string): Promise<boolean> {
    const deleted = await this.db
      .delete(packages)
      .where(and(eq(packages.id, packageId), eq(packages.userId, userId)))
      .returning({ id: packages.id });
    return deleted.length > 0;
  }

  async addEvents(
    packageId: string,
    events: Array<{
      occurredAt: Date;
      status: PackageStatus;
      description: string;
      location: string | null;
      rawPayload?: Record<string, unknown>;
    }>
  ): Promise<number> {
    if (events.length === 0) return 0;
    const inserted = await this.db
      .insert(packageEvents)
      .values(
        events.map((ev) => ({
          packageId,
          occurredAt: ev.occurredAt,
          status: ev.status,
          description: ev.description,
          location: ev.location,
          rawPayload: ev.rawPayload ?? null
        }))
      )
      .onConflictDoNothing()
      .returning({ id: packageEvents.id });
    return inserted.length;
  }

  async listEvents(packageId: string): Promise<PackageEventRecord[]> {
    return this.db
      .select()
      .from(packageEvents)
      .where(eq(packageEvents.packageId, packageId))
      .orderBy(desc(packageEvents.occurredAt), desc(packageEvents.id));
  }
}
