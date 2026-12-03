import type { CarrierCode, PackageStatus } from "@nexus/shared-types";

export interface CarrierTrackingEvent {
  occurredAt: Date;
  status: PackageStatus;
  description: string;
  location: string | null;
  rawPayload?: Record<string, unknown>;
}

export interface CarrierTrackingResult {
  status: PackageStatus;
  estimatedDeliveryAt: Date | null;
  deliveredAt: Date | null;
  events: CarrierTrackingEvent[];
}

export interface CarrierAdapter {
  readonly carrierCode: CarrierCode;
  isConfigured(): boolean;
  track(trackingNumber: string): Promise<CarrierTrackingResult>;
}
