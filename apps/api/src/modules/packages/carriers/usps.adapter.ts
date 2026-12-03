import type { PackageStatus } from "@nexus/shared-types";
import type { AppConfig } from "../../../config/env.js";
import type { CarrierAdapter, CarrierTrackingEvent, CarrierTrackingResult } from "./types.js";

function mapUspsStatus(category: string | undefined, summary: string | undefined): PackageStatus {
  const text = `${category ?? ""} ${summary ?? ""}`.toLowerCase();
  if (text.includes("delivered")) return "delivered";
  if (text.includes("out for delivery")) return "out_for_delivery";
  if (text.includes("alert") || text.includes("exception") || text.includes("delay")) return "exception";
  if (text.includes("transit") || text.includes("accepted") || text.includes("arrived")) return "in_transit";
  if (text.includes("pre-shipment") || text.includes("label")) return "info_received";
  return "pending";
}

export class UspsCarrierAdapter implements CarrierAdapter {
  readonly carrierCode = "usps" as const;

  constructor(
    private readonly config: Pick<AppConfig, "USPS_CLIENT_ID" | "USPS_CLIENT_SECRET">,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  isConfigured(): boolean {
    return (
      this.config.USPS_CLIENT_ID.trim().length > 0 &&
      this.config.USPS_CLIENT_SECRET.trim().length > 0
    );
  }

  async track(trackingNumber: string): Promise<CarrierTrackingResult> {
    if (!this.isConfigured()) {
      throw new Error("USPS API credentials are not configured.");
    }

    const tokenRes = await this.fetchImpl("https://apis.usps.com/oauth2/v3/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: this.config.USPS_CLIENT_ID,
        client_secret: this.config.USPS_CLIENT_SECRET,
        grant_type: "client_credentials"
      })
    });
    if (!tokenRes.ok) {
      throw new Error(`USPS OAuth token request failed (${tokenRes.status})`);
    }
    const tokenJson = (await tokenRes.json()) as { access_token: string };

    const trackRes = await this.fetchImpl(
      `https://apis.usps.com/tracking/v3/tracking/${encodeURIComponent(trackingNumber)}?expand=DETAIL`,
      { headers: { Authorization: `Bearer ${tokenJson.access_token}` } }
    );
    if (!trackRes.ok) {
      throw new Error(`USPS tracking lookup failed (${trackRes.status})`);
    }

    const data = (await trackRes.json()) as {
      statusCategory?: string;
      statusSummary?: string;
      expectedDeliveryDate?: string;
      trackingEvents?: Array<{
        eventTimestamp?: string;
        eventType?: string;
        eventCity?: string;
        eventState?: string;
        eventCountry?: string;
      }>;
    };

    const status = mapUspsStatus(data.statusCategory, data.statusSummary);
    const events: CarrierTrackingEvent[] = (data.trackingEvents ?? []).map((ev) => {
      const locParts = [ev.eventCity, ev.eventState, ev.eventCountry].filter(Boolean);
      const desc = ev.eventType ?? data.statusSummary ?? "USPS tracking update";
      return {
        occurredAt: ev.eventTimestamp ? new Date(ev.eventTimestamp) : new Date(),
        status: mapUspsStatus(data.statusCategory, desc),
        description: desc,
        location: locParts.length > 0 ? locParts.join(", ") : null
      };
    });

    const deliveredEvent = events.find((e) => e.status === "delivered");
    return {
      status,
      estimatedDeliveryAt: data.expectedDeliveryDate ? new Date(data.expectedDeliveryDate) : null,
      deliveredAt: status === "delivered" ? (deliveredEvent?.occurredAt ?? new Date()) : null,
      events
    };
  }
}
