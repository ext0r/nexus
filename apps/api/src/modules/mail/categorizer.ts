import type { EmailCategory } from "@nexus/shared-types";

export interface EmailClassificationInput {
  from: string;
  subject: string;
  snippet: string;
}

const DELIVERY_REGEX =
  /\b(usps|ups|fedex|dhl|amazon|parcel|package|tracking|shipped|out for delivery|delivered|shipment|tba\d{9,})\b/i;

const FINANCE_REGEX =
  /\b(stripe|paypal|invoice|receipt|statement|billing|payment|charged|refund|payout|subscription|bank)\b/i;

const INFRASTRUCTURE_REGEX =
  /\b(aws|amazon web services|cloudflare|github|digitalocean|hetzner|xcc|pterodactyl|uptime|downtime|outage|certificate|ssl|tls|server alert|ec2)\b/i;

const NEWSLETTER_REGEX =
  /\b(unsubscribe|weekly digest|newsletter|manage preferences|view in browser)\b/i;

export function categorizeEmail(input: EmailClassificationInput): EmailCategory {
  const haystack = `${input.from}\n${input.subject}\n${input.snippet}`;

  if (DELIVERY_REGEX.test(haystack)) {
    return "delivery";
  }
  if (INFRASTRUCTURE_REGEX.test(haystack)) {
    return "infrastructure";
  }
  if (FINANCE_REGEX.test(haystack)) {
    return "finance";
  }
  if (NEWSLETTER_REGEX.test(haystack)) {
    return "newsletters";
  }
  return "primary";
}
