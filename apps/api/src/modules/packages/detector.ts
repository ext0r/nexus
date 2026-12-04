import type { CarrierCode, PackageStatus } from "@nexus/shared-types";

export interface DetectedCarrier {
  carrierCode: CarrierCode;
  carrierName: string;
  trackingUrl: string | null;
}

export interface ExtractedEmailPackage {
  trackingNumber: string;
  carrierCode: CarrierCode;
  carrierName: string;
  trackingUrl: string | null;
  status: PackageStatus;
  estimatedDeliveryAt: Date | null;
  suggestedLabel: string;
  eventDescription: string;
  /** where the scan happened, when the email says (USPS: "in MIAMI FL DISTRIBUTION CENTER") */
  eventLocation: string | null;
}

const CARRIER_DISPLAY_NAMES: Record<CarrierCode, string> = {
  usps: "USPS",
  ups: "UPS",
  fedex: "FedEx",
  dhl: "DHL",
  amazon_logistics: "Amazon Logistics",
  other: "Other Carrier"
};

export function buildTrackingUrl(carrierCode: CarrierCode, trackingNumber: string): string | null {
  const num = encodeURIComponent(trackingNumber);
  switch (carrierCode) {
    case "usps":
      return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${num}`;
    case "ups":
      return `https://www.ups.com/track?tracknum=${num}`;
    case "fedex":
      return `https://www.fedex.com/fedextrack/?trknbr=${num}`;
    case "dhl":
      return `https://www.dhl.com/en/express/tracking.html?AWB=${num}`;
    case "amazon_logistics":
      return `https://track.amazon.com/tracking/${num}`;
    case "other":
      return null;
  }
}

export function detectCarrier(
  rawTrackingNumber: string,
  contextHint = ""
): DetectedCarrier {
  const normalized = rawTrackingNumber.trim().toUpperCase().replace(/\s+/g, "");
  const hint = contextHint.toLowerCase();

  let carrierCode: CarrierCode = "other";

  if (/^1Z[0-9A-Z]{16}$/.test(normalized)) {
    carrierCode = "ups";
  } else if (/^TBA\d{10,15}$/.test(normalized)) {
    carrierCode = "amazon_logistics";
  } else if (
    /^(94|93|92|95)\d{18,24}$/.test(normalized) ||
    /^[A-Z]{2}\d{9}US$/.test(normalized)
  ) {
    carrierCode = "usps";
  } else if (/^(JD|JJD)\d{16,20}$/.test(normalized)) {
    carrierCode = "dhl";
  } else if (/^\d{10}$/.test(normalized) && /\bdhl\b/.test(hint)) {
    carrierCode = "dhl";
  } else if (
    /^(96\d{18,20}|\d{12}|\d{15})$/.test(normalized) &&
    !/^(94|93|92|95)/.test(normalized)
  ) {
    if (/\busps\b/.test(hint)) {
      carrierCode = "usps";
    } else if (/\bups\b/.test(hint)) {
      carrierCode = "ups";
    } else if (/\bdhl\b/.test(hint)) {
      carrierCode = "dhl";
    } else {
      carrierCode = "fedex";
    }
  } else if (/\busps\b/.test(hint)) {
    carrierCode = "usps";
  } else if (/\bups\b/.test(hint)) {
    carrierCode = "ups";
  } else if (/\bfedex\b/.test(hint)) {
    carrierCode = "fedex";
  } else if (/\bdhl\b/.test(hint)) {
    carrierCode = "dhl";
  } else if (/\bamazon\b/.test(hint)) {
    carrierCode = "amazon_logistics";
  }

  return {
    carrierCode,
    carrierName: CARRIER_DISPLAY_NAMES[carrierCode],
    trackingUrl: buildTrackingUrl(carrierCode, normalized)
  };
}

export function inferStatusFromEmailText(text: string): PackageStatus {
  const lower = text.toLowerCase();
  if (/\b(was delivered|has been delivered|delivered today|left at front door|delivered to)\b/.test(lower)) {
    return "delivered";
  }
  if (/\b(out for delivery|arriving today|on the way today)\b/.test(lower)) {
    return "out_for_delivery";
  }
  if (/\b(delayed|delivery exception|action required|unable to deliver|rescheduled)\b/.test(lower)) {
    return "exception";
  }
  if (/\b(in transit|shipped|on the way|departed|arrived at|in possession|accepted at|processed through|picked up)\b/.test(lower)) {
    return "in_transit";
  }
  if (/\b(label created|shipping label|ready for shipment|order shipped|pre-shipment|expects your package)\b/.test(lower)) {
    return "info_received";
  }
  return "pending";
}

function extractTrackingCandidates(haystack: string): string[] {
  const found = new Set<string>();
  const patterns: RegExp[] = [
    /\b1Z[0-9A-Z]{16}\b/gi,
    /\bTBA\d{10,15}\b/gi,
    /\b(?:94|93|92|95)\d{18,24}\b/g,
    /\b[A-Z]{2}\d{9}US\b/gi,
    /\b(?:JD|JJD)\d{16,20}\b/gi,
    /\b96\d{18,20}\b/g,
    /(?:tracking(?:\s*(?:number|#|id|code))?\s*[:#]?\s*)([A-Z0-9]{10,26})/gi
  ];

  for (const pattern of patterns) {
    for (const match of haystack.matchAll(pattern)) {
      const candidate = (match[1] ?? match[0]).trim().toUpperCase();
      if (candidate.length >= 10) {
        found.add(candidate);
      }
    }
  }
  return Array.from(found);
}

export interface ScanDetails {
  description: string | null;
  location: string | null;
  estimatedDeliveryAt: Date | null;
}

const MONTHS = "(January|February|March|April|May|June|July|August|September|October|November|December) (\\d{1,2}),? (\\d{4})";
const ETA_PATTERN = new RegExp(`expected delivery(?: date)?(?: on| by|:)?\\s*(?:[A-Za-z]+day,?\\s*)?${MONTHS}`, "i");

/**
 * Carrier update emails (USPS "Text & Email Updates", Informed Delivery, UPS/FedEx notices) state the scan as a
 * sentence: "Your item arrived at our USPS facility in MIAMI FL DISTRIBUTION CENTER on December 4, 2026 at 3:12 am."
 * That sentence becomes the tracking step, its place the location, and an "Expected Delivery" date the ETA.
 */
export function parseScanDetails(text: string): ScanDetails {
  const flat = text.replace(/\s+/g, " ");
  const sentence = flat.match(/\b(?:your|the) (?:item|package|shipment|parcel)\b[^.!]{8,260}[.!]/i)?.[0]?.trim() ?? null;
  const location =
    sentence?.match(/\b(?:in|at) ([A-Z][A-Z0-9 ,.'&-]{2,80}?) on [A-Z][a-z]+ \d/)?.[1]?.replace(/[ ,]+$/, "") ?? null;
  const eta = flat.match(ETA_PATTERN);
  // a date without a time: noon UTC stays on the same calendar day in every US time zone
  const etaDate = eta ? new Date(`${eta[1]} ${eta[2]}, ${eta[3]} 12:00:00 UTC`) : null;
  return {
    description: sentence ? sentence.slice(0, 300) : null,
    location,
    estimatedDeliveryAt: etaDate && !Number.isNaN(etaDate.getTime()) ? etaDate : null
  };
}

export function extractPackagesFromEmail(input: {
  from: string;
  subject: string;
  bodyText: string;
  receivedAt: Date;
}): ExtractedEmailPackage[] {
  const combined = `${input.from}\n${input.subject}\n${input.bodyText}`;
  const candidates = extractTrackingCandidates(combined);
  if (candidates.length === 0) {
    return [];
  }

  const scan = parseScanDetails(`${input.subject}\n${input.bodyText}`);
  // the scan sentence is the most precise signal; the whole email is the fallback
  const fromScan = scan.description ? inferStatusFromEmailText(scan.description) : "pending";
  const status = fromScan !== "pending" ? fromScan : inferStatusFromEmailText(`${input.subject}\n${input.bodyText}`);
  const cleanLabel = input.subject.replace(/^(re|fwd):\s*/i, "").trim().slice(0, 80) || "Tracked Package";

  return candidates.map((trackingNumber) => {
    const carrier = detectCarrier(trackingNumber, combined);
    return {
      trackingNumber,
      carrierCode: carrier.carrierCode,
      carrierName: carrier.carrierName,
      trackingUrl: carrier.trackingUrl,
      status,
      estimatedDeliveryAt: scan.estimatedDeliveryAt,
      suggestedLabel: cleanLabel,
      eventDescription: scan.description ?? `Email update (${carrier.carrierName}): ${input.subject}`,
      eventLocation: scan.location
    };
  });
}
