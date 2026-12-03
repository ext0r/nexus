import type { PackageStatus } from "@nexus/shared-types";
import type { AppConfig } from "../../../config/env.js";
import type { CarrierAdapter, CarrierTrackingEvent, CarrierTrackingResult } from "./types.js";

function mapDhlStatus(statusCode: string | undefined, description: string | undefined): PackageStatus {
  const code = (statusCode ?? "").toLowerCase();
  const desc = (description ?? "").toLowerCase();
  if (code === "delivered" || desc.includes("delivered")) return "delivered";
  if (desc.includes("out for delivery") || desc.includes("with delivery courier")) {
    return "out_for_delivery";
  }
  if (code === "failure" || desc.includes("exception") || desc.includes("delay")) {
    return "exception";
  }
  if (code === "transit" || desc.includes("transit") || desc.includes("processed")) {
    return "in_transit";
  }
  if (code === "pre-transit" || desc.includes("instruction data")) return "info_received";
  return "pending";
}

export class DhlCarrierAdapter implements CarrierAdapter {
  readonly carrierCode = "dhl" as const;

  constructor(
    private readonly config: Pick<AppConfig, "DHL_API_KEY">,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  isConfigured(): boolean {
    return this.config.DHL_API_KEY.trim().length > 0;
  }

  async track(trackingNumber: string): Promise<CarrierTrackingResult> {
    if (!this.isConfigured()) {
      throw new Error("DHL API key is not configured.");
    }

    const res = await this.fetchImpl(
      `https://api-eu.dhl.com/track/shipments?trackingNumber=${encodeURIComponent(trackingNumber)}`,
      {
        headers: {
          "DHL-API-Key": this.config.DHL_API_KEY.trim()
        }
      }
    );
    if (!res.ok) {
      throw new Error(`DHL Unified tracking lookup failed (${res.status})`);
    }

    const data = (await res.json()) as {
      shipments?: Array<{
        status?: { statusCode?: string; description?: string };
        estimatedTimeOfDelivery?: string;
        events?: Array<{
          timestamp?: string;
          statusCode?: string;
          description?: string;
          location?: { address?: { addressLocality?: string; countryCode?: string } };
        }>;
      }>;
    };

    const shipment = data.shipments?.[0];
    const status = mapDhlStatus(shipment?.status?.statusCode, shipment?.status?.description);
    const events: CarrierTrackingEvent[] = (shipment?.events ?? []).map((ev) => {
      const loc = [ev.location?.address?.addressLocality, ev.location?.address?.countryCode]
        .filter(Boolean)
        .join(", ");
      const desc = ev.description ?? "DHL shipment update";
      return {
        occurredAt: ev.timestamp ? new Date(ev.timestamp) : new Date(),
        status: mapDhlStatus(ev.statusCode, desc),
        description: desc,
        location: loc || null
      };
    });

    const deliveredEvent = events.find((e) => e.status === "delivered");
    return {
      status,
      estimatedDeliveryAt: shipment?.estimatedTimeOfDelivery
        ? new Date(shipment.estimatedTimeOfDelivery)
        : null,
      deliveredAt: status === "delivered" ? (deliveredEvent?.occurredAt ?? new Date()) : null,
      events
    };
  }
}
