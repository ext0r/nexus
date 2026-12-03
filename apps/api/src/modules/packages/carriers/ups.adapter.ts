import type { PackageStatus } from "@nexus/shared-types";
import type { AppConfig } from "../../../config/env.js";
import type { CarrierAdapter, CarrierTrackingEvent, CarrierTrackingResult } from "./types.js";

function mapUpsStatus(typeCode: string | undefined, description: string | undefined): PackageStatus {
  const code = (typeCode ?? "").toUpperCase();
  const desc = (description ?? "").toLowerCase();
  if (code === "D" || desc.includes("delivered")) return "delivered";
  if (desc.includes("out for delivery")) return "out_for_delivery";
  if (code === "X" || desc.includes("exception") || desc.includes("delay")) return "exception";
  if (code === "I" || code === "P" || desc.includes("transit")) return "in_transit";
  if (code === "M" || desc.includes("label")) return "info_received";
  return "pending";
}

export class UpsCarrierAdapter implements CarrierAdapter {
  readonly carrierCode = "ups" as const;

  constructor(
    private readonly config: Pick<AppConfig, "UPS_CLIENT_ID" | "UPS_CLIENT_SECRET">,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  isConfigured(): boolean {
    return (
      this.config.UPS_CLIENT_ID.trim().length > 0 &&
      this.config.UPS_CLIENT_SECRET.trim().length > 0
    );
  }

  async track(trackingNumber: string): Promise<CarrierTrackingResult> {
    if (!this.isConfigured()) {
      throw new Error("UPS API credentials are not configured.");
    }

    const basic = Buffer.from(
      `${this.config.UPS_CLIENT_ID}:${this.config.UPS_CLIENT_SECRET}`
    ).toString("base64");

    const tokenRes = await this.fetchImpl("https://onlinetools.ups.com/security/v1/oauth/token", {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({ grant_type: "client_credentials" })
    });
    if (!tokenRes.ok) {
      throw new Error(`UPS OAuth token request failed (${tokenRes.status})`);
    }
    const tokenJson = (await tokenRes.json()) as { access_token: string };

    const trackRes = await this.fetchImpl(
      `https://onlinetools.ups.com/api/track/v1/details/${encodeURIComponent(trackingNumber)}`,
      {
        headers: {
          Authorization: `Bearer ${tokenJson.access_token}`,
          transId: `nexus-${Date.now()}`,
          transactionSrc: "Nexus"
        }
      }
    );
    if (!trackRes.ok) {
      throw new Error(`UPS tracking lookup failed (${trackRes.status})`);
    }

    const data = (await trackRes.json()) as {
      trackResponse?: {
        shipment?: Array<{
          package?: Array<{
            currentStatus?: { type?: string; description?: string };
            deliveryDate?: Array<{ date?: string }>;
            activity?: Array<{
              date?: string;
              time?: string;
              status?: { type?: string; description?: string };
              location?: { address?: { city?: string; stateProvince?: string; countryCode?: string } };
            }>;
          }>;
        }>;
      };
    };

    const pkg = data.trackResponse?.shipment?.[0]?.package?.[0];
    const status = mapUpsStatus(pkg?.currentStatus?.type, pkg?.currentStatus?.description);
    const events: CarrierTrackingEvent[] = (pkg?.activity ?? []).map((act) => {
      const addr = act.location?.address;
      const loc = [addr?.city, addr?.stateProvince, addr?.countryCode].filter(Boolean).join(", ");
      const desc = act.status?.description ?? "UPS tracking event";
      const isoDate =
        act.date && act.date.length === 8
          ? `${act.date.slice(0, 4)}-${act.date.slice(4, 6)}-${act.date.slice(6, 8)}T00:00:00Z`
          : undefined;
      return {
        occurredAt: isoDate ? new Date(isoDate) : new Date(),
        status: mapUpsStatus(act.status?.type, desc),
        description: desc,
        location: loc || null
      };
    });

    const deliveredEvent = events.find((e) => e.status === "delivered");
    const estDateRaw = pkg?.deliveryDate?.[0]?.date;
    const estDate =
      estDateRaw && estDateRaw.length === 8
        ? new Date(`${estDateRaw.slice(0, 4)}-${estDateRaw.slice(4, 6)}-${estDateRaw.slice(6, 8)}T17:00:00Z`)
        : null;

    return {
      status,
      estimatedDeliveryAt: estDate,
      deliveredAt: status === "delivered" ? (deliveredEvent?.occurredAt ?? new Date()) : null,
      events
    };
  }
}
