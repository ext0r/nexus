import type { PackageStatus } from "@nexus/shared-types";
import type { AppConfig } from "../../../config/env.js";
import type { CarrierAdapter, CarrierTrackingEvent, CarrierTrackingResult } from "./types.js";

function mapFedExStatus(code: string | undefined, description: string | undefined): PackageStatus {
  const c = (code ?? "").toUpperCase();
  const d = (description ?? "").toLowerCase();
  if (c === "DL" || d.includes("delivered")) return "delivered";
  if (c === "OD" || d.includes("out for delivery") || d.includes("on fedex vehicle")) {
    return "out_for_delivery";
  }
  if (c === "DE" || d.includes("exception") || d.includes("delay")) return "exception";
  if (c === "IT" || c === "PU" || d.includes("transit")) return "in_transit";
  if (c === "OC" || d.includes("label")) return "info_received";
  return "pending";
}

export class FedExCarrierAdapter implements CarrierAdapter {
  readonly carrierCode = "fedex" as const;

  constructor(
    private readonly config: Pick<AppConfig, "FEDEX_CLIENT_ID" | "FEDEX_CLIENT_SECRET">,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  isConfigured(): boolean {
    return (
      this.config.FEDEX_CLIENT_ID.trim().length > 0 &&
      this.config.FEDEX_CLIENT_SECRET.trim().length > 0
    );
  }

  async track(trackingNumber: string): Promise<CarrierTrackingResult> {
    if (!this.isConfigured()) {
      throw new Error("FedEx API credentials are not configured.");
    }

    const tokenRes = await this.fetchImpl("https://apis.fedex.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: this.config.FEDEX_CLIENT_ID,
        client_secret: this.config.FEDEX_CLIENT_SECRET
      })
    });
    if (!tokenRes.ok) {
      throw new Error(`FedEx OAuth token request failed (${tokenRes.status})`);
    }
    const tokenJson = (await tokenRes.json()) as { access_token: string };

    const trackRes = await this.fetchImpl("https://apis.fedex.com/track/v1/trackingnumbers", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokenJson.access_token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        includeDetailedScans: true,
        trackingInfo: [{ trackingNumberInfo: { trackingNumber } }]
      })
    });
    if (!trackRes.ok) {
      throw new Error(`FedEx tracking lookup failed (${trackRes.status})`);
    }

    const data = (await trackRes.json()) as {
      output?: {
        completeTrackResults?: Array<{
          trackResults?: Array<{
            latestStatusDetail?: { code?: string; description?: string };
            estimatedDeliveryTimeWindow?: { window?: { ends?: string } };
            scanEvents?: Array<{
              date?: string;
              eventType?: string;
              eventDescription?: string;
              scanLocation?: { city?: string; stateOrProvinceCode?: string; countryCode?: string };
            }>;
          }>;
        }>;
      };
    };

    const result = data.output?.completeTrackResults?.[0]?.trackResults?.[0];
    const status = mapFedExStatus(
      result?.latestStatusDetail?.code,
      result?.latestStatusDetail?.description
    );
    const events: CarrierTrackingEvent[] = (result?.scanEvents ?? []).map((ev) => {
      const loc = [
        ev.scanLocation?.city,
        ev.scanLocation?.stateOrProvinceCode,
        ev.scanLocation?.countryCode
      ]
        .filter(Boolean)
        .join(", ");
      const desc = ev.eventDescription ?? "FedEx scan event";
      return {
        occurredAt: ev.date ? new Date(ev.date) : new Date(),
        status: mapFedExStatus(ev.eventType, desc),
        description: desc,
        location: loc || null
      };
    });

    const deliveredEvent = events.find((e) => e.status === "delivered");
    const estEnds = result?.estimatedDeliveryTimeWindow?.window?.ends;
    return {
      status,
      estimatedDeliveryAt: estEnds ? new Date(estEnds) : null,
      deliveredAt: status === "delivered" ? (deliveredEvent?.occurredAt ?? new Date()) : null,
      events
    };
  }
}
