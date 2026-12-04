import type { CarrierCode, PackageStatus } from "@nexus/shared-types";
import type { NewlySyncedEmailContext } from "../mail/sync.service.js";
import type { NotificationDispatcher } from "../notifications/dispatcher.js";
import type { RealtimeHub } from "../realtime/hub.js";
import type { CarrierAdapter } from "./carriers/types.js";
import { buildTrackingUrl, detectCarrier, extractPackagesFromEmail } from "./detector.js";
import type { PackageRecord, PackageRepository } from "./package.repository.js";

const CARRIER_NAMES: Record<CarrierCode, string> = {
  usps: "USPS",
  ups: "UPS",
  fedex: "FedEx",
  dhl: "DHL",
  amazon_logistics: "Amazon Logistics",
  other: "Other Carrier"
};

export class PackageTrackingService {
  private readonly adapterMap: Map<CarrierCode, CarrierAdapter>;

  constructor(
    private readonly deps: {
      packageRepo: PackageRepository;
      adapters: CarrierAdapter[];
      notificationDispatcher: NotificationDispatcher;
      realtimeHub: RealtimeHub;
    }
  ) {
    this.adapterMap = new Map(deps.adapters.map((a) => [a.carrierCode, a]));
  }

  async addManualPackage(
    userId: string,
    input: {
      trackingNumber: string;
      carrierCode?: CarrierCode;
      customLabel?: string;
    }
  ): Promise<PackageRecord> {
    const normalizedNumber = input.trackingNumber.trim().toUpperCase().replace(/\s+/g, "");
    const detected = detectCarrier(normalizedNumber);
    const carrierCode = input.carrierCode ?? detected.carrierCode;
    const carrierName = CARRIER_NAMES[carrierCode];
    const trackingUrl = buildTrackingUrl(carrierCode, normalizedNumber);

    const adapter = this.adapterMap.get(carrierCode);
    const trackingSource = adapter && adapter.isConfigured() ? "direct_api" : "email_parsed";

    const { record } = await this.deps.packageRepo.upsertPackage({
      userId,
      trackingNumber: normalizedNumber,
      carrierCode,
      carrierName,
      customLabel: input.customLabel?.trim() || null,
      trackingSource,
      status: "pending",
      estimatedDeliveryAt: null,
      deliveredAt: null,
      sourceEmailId: null,
      trackingUrl
    });

    if (adapter && adapter.isConfigured()) {
      const refreshed = await this.refreshRecord(record);
      return refreshed ?? record;
    }

    return record;
  }

  async ingestFromSyncedEmail(ctx: NewlySyncedEmailContext): Promise<PackageRecord[]> {
    const extracted = extractPackagesFromEmail({
      from: ctx.message.fromAddr,
      subject: ctx.message.subject,
      bodyText: ctx.message.bodyText,
      receivedAt: ctx.message.receivedAt
    });
    if (extracted.length === 0) {
      return [];
    }

    const updatedPackages: PackageRecord[] = [];
    for (const item of extracted) {
      const adapter = this.adapterMap.get(item.carrierCode);
      const { record, created, previousStatus } = await this.deps.packageRepo.upsertPackage({
        userId: ctx.userId,
        trackingNumber: item.trackingNumber,
        carrierCode: item.carrierCode,
        carrierName: item.carrierName,
        customLabel: item.suggestedLabel,
        trackingSource: adapter && adapter.isConfigured() ? "direct_api" : "email_parsed",
        status: item.status,
        estimatedDeliveryAt: item.estimatedDeliveryAt,
        deliveredAt: item.status === "delivered" ? ctx.message.receivedAt : null,
        sourceEmailId: ctx.messageId,
        trackingUrl: item.trackingUrl
      });

      await this.deps.packageRepo.addEvents(record.id, [
        {
          occurredAt: ctx.message.receivedAt,
          status: item.status,
          description: item.eventDescription,
          location: item.eventLocation
        }
      ]);

      const statusChanged = created || (previousStatus !== null && previousStatus !== record.status);
      if (statusChanged) {
        await this.notifyStatusChange(record);
      }

      if (adapter && adapter.isConfigured() && record.status !== "delivered") {
        const enriched = await this.refreshRecord(record);
        updatedPackages.push(enriched ?? record);
      } else {
        updatedPackages.push(record);
      }
    }

    return updatedPackages;
  }

  async refreshPackage(packageId: string, userId: string): Promise<PackageRecord | null> {
    const record = await this.deps.packageRepo.findById(packageId, userId);
    if (!record) return null;
    return (await this.refreshRecord(record)) ?? record;
  }

  async pollActivePackages(): Promise<number> {
    const active = await this.deps.packageRepo.listActiveForPolling();
    const nowMs = Date.now();
    let polled = 0;

    for (const pkg of active) {
      const adapter = this.adapterMap.get(pkg.carrierCode);
      if (!adapter || !adapter.isConfigured()) {
        continue;
      }

      // Adaptive polling cadence: out_for_delivery every 30m; others every 2h
      const intervalMs = pkg.status === "out_for_delivery" ? 30 * 60_000 : 120 * 60_000;
      if (pkg.lastCheckedAt && nowMs - pkg.lastCheckedAt.getTime() < intervalMs) {
        continue;
      }

      await this.refreshRecord(pkg);
      polled += 1;
    }

    return polled;
  }

  private async refreshRecord(record: PackageRecord): Promise<PackageRecord | null> {
    const adapter = this.adapterMap.get(record.carrierCode);
    if (!adapter || !adapter.isConfigured()) {
      return record;
    }

    const result = await adapter.track(record.trackingNumber);
    const previousStatus = record.status;

    const updated = await this.deps.packageRepo.updateTrackingState(record.id, {
      status: result.status,
      trackingSource: "direct_api",
      estimatedDeliveryAt: result.estimatedDeliveryAt ?? record.estimatedDeliveryAt,
      deliveredAt:
        result.status === "delivered"
          ? (result.deliveredAt ?? record.deliveredAt ?? new Date())
          : record.deliveredAt,
      lastCheckedAt: new Date()
    });

    await this.deps.packageRepo.addEvents(record.id, result.events);

    if (updated && updated.status !== previousStatus) {
      await this.notifyStatusChange(updated);
    }

    return updated;
  }

  private async notifyStatusChange(record: PackageRecord): Promise<void> {
    this.deps.realtimeHub.publishToUser(record.userId, "package.update", {
      packageId: record.id,
      trackingNumber: record.trackingNumber,
      carrierCode: record.carrierCode,
      status: record.status,
      label: record.customLabel
    });

    const importantStatuses: PackageStatus[] = ["out_for_delivery", "delivered", "exception"];
    if (!importantStatuses.includes(record.status)) {
      return;
    }

    const label = record.customLabel ?? `${record.carrierName} ${record.trackingNumber}`;
    const isDelivered = record.status === "delivered";
    const isException = record.status === "exception";

    await this.deps.notificationDispatcher.emit({
      userId: record.userId,
      category: isDelivered ? "package_delivered" : "package_status",
      priority: isException || isDelivered || record.status === "out_for_delivery" ? "high" : "normal",
      title: isDelivered
        ? `Delivered: ${label}`
        : isException
          ? `Delivery Exception: ${label}`
          : `Out for Delivery: ${label}`,
      body: `${record.carrierName} (${record.trackingNumber}) status is now ${record.status.replace(/_/g, " ")}.`,
      deepLink: `nexus://packages/${record.id}`,
      sourceRef: { packageId: record.id, carrierCode: record.carrierCode }
    });
  }
}
