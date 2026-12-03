import { randomUUID } from "node:crypto";
import type { PackageStatus, PackageTrackingSource } from "@nexus/shared-types";
import type {
  PackageEventRecord,
  PackageRecord,
  PackageRepository,
  UpsertPackageInput
} from "../modules/packages/package.repository.js";

export class InMemoryPackageRepository implements PackageRepository {
  private packages: PackageRecord[] = [];
  private events: PackageEventRecord[] = [];
  private nextEventId = 1;

  async upsertPackage(input: UpsertPackageInput) {
    const normalizedNum = input.trackingNumber.trim().toUpperCase();
    const existing = this.packages.find(
      (p) => p.userId === input.userId && p.trackingNumber === normalizedNum
    );

    if (!existing) {
      const created: PackageRecord = {
        id: randomUUID(),
        userId: input.userId,
        trackingNumber: normalizedNum,
        carrierCode: input.carrierCode,
        carrierName: input.carrierName,
        customLabel: input.customLabel,
        trackingSource: input.trackingSource,
        status: input.status,
        estimatedDeliveryAt: input.estimatedDeliveryAt,
        deliveredAt: input.deliveredAt,
        sourceEmailId: input.sourceEmailId,
        trackingUrl: input.trackingUrl,
        isArchived: false,
        lastCheckedAt: null,
        createdAt: new Date()
      };
      this.packages.push(created);
      return { record: created, created: true, previousStatus: null };
    }

    const previousStatus = existing.status;
    if (existing.status !== "delivered") {
      existing.status = input.status;
    }
    if (input.estimatedDeliveryAt) {
      existing.estimatedDeliveryAt = input.estimatedDeliveryAt;
    }
    if (existing.status === "delivered" && !existing.deliveredAt) {
      existing.deliveredAt = input.deliveredAt ?? new Date();
    }
    existing.lastCheckedAt = new Date();
    return { record: existing, created: false, previousStatus };
  }

  async findById(packageId: string, userId: string): Promise<PackageRecord | null> {
    return this.packages.find((p) => p.id === packageId && p.userId === userId) ?? null;
  }

  async listPackages(input: {
    userId: string;
    status?: PackageStatus;
    archived?: boolean;
    limit: number;
  }): Promise<PackageRecord[]> {
    return this.packages
      .filter((p) => {
        if (p.userId !== input.userId) return false;
        if (p.isArchived !== (input.archived ?? false)) return false;
        if (input.status && p.status !== input.status) return false;
        return true;
      })
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, input.limit);
  }

  async listActiveForPolling(): Promise<PackageRecord[]> {
    return this.packages.filter(
      (p) => !p.isArchived && p.status !== "delivered" && p.status !== "expired"
    );
  }

  async updatePackage(
    packageId: string,
    userId: string,
    patch: { customLabel?: string | null; isArchived?: boolean }
  ): Promise<PackageRecord | null> {
    const pkg = await this.findById(packageId, userId);
    if (!pkg) return null;
    if (patch.customLabel !== undefined) pkg.customLabel = patch.customLabel;
    if (patch.isArchived !== undefined) pkg.isArchived = patch.isArchived;
    return pkg;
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
    const pkg = this.packages.find((p) => p.id === packageId);
    if (!pkg) return null;
    pkg.status = patch.status;
    pkg.lastCheckedAt = patch.lastCheckedAt;
    if (patch.trackingSource !== undefined) pkg.trackingSource = patch.trackingSource;
    if (patch.estimatedDeliveryAt !== undefined) {
      pkg.estimatedDeliveryAt = patch.estimatedDeliveryAt;
    }
    if (patch.deliveredAt !== undefined) pkg.deliveredAt = patch.deliveredAt;
    return pkg;
  }

  async deletePackage(packageId: string, userId: string): Promise<boolean> {
    const idx = this.packages.findIndex((p) => p.id === packageId && p.userId === userId);
    if (idx === -1) return false;
    this.packages.splice(idx, 1);
    this.events = this.events.filter((e) => e.packageId !== packageId);
    return true;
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
    let added = 0;
    for (const ev of events) {
      const duplicate = this.events.some(
        (existing) =>
          existing.packageId === packageId &&
          existing.occurredAt.getTime() === ev.occurredAt.getTime() &&
          existing.description === ev.description
      );
      if (duplicate) continue;

      this.events.push({
        id: this.nextEventId++,
        packageId,
        occurredAt: ev.occurredAt,
        status: ev.status,
        description: ev.description,
        location: ev.location,
        rawPayload: ev.rawPayload ?? null
      });
      added += 1;
    }
    return added;
  }

  async listEvents(packageId: string): Promise<PackageEventRecord[]> {
    return this.events
      .filter((e) => e.packageId === packageId)
      .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || b.id - a.id);
  }
}
