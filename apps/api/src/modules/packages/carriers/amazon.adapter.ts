import type { CarrierAdapter, CarrierTrackingResult } from "./types.js";

/**
 * Amazon Logistics (TBA...) has no viable free public tracking API.
 * Nexus tracks Amazon parcels transparently via parsed shipping/delivery emails
 * and provides the direct track.amazon.com lookup link.
 */
export class AmazonLogisticsAdapter implements CarrierAdapter {
  readonly carrierCode = "amazon_logistics" as const;

  isConfigured(): boolean {
    return false;
  }

  async track(_trackingNumber: string): Promise<CarrierTrackingResult> {
    throw new Error(
      "Amazon Logistics has no free direct API; status updates arrive automatically from incoming Amazon emails."
    );
  }
}
