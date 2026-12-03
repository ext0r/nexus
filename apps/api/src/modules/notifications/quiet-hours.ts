import type { NotificationPriority } from "@nexus/shared-types";

const PRIORITY_RANK: Record<NotificationPriority, number> = {
  low: 0,
  normal: 1,
  high: 2,
  critical: 3
};

export function meetsMinimumPriority(
  actual: NotificationPriority,
  minimum: NotificationPriority
): boolean {
  return PRIORITY_RANK[actual] >= PRIORITY_RANK[minimum];
}

function parseHHMM(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) {
    return null;
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    return null;
  }
  return hours * 60 + minutes;
}

function getMinutesInTimezone(now: Date, timezone: string): number {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hour12: false,
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      hour12: false,
      hour: "2-digit",
      minute: "2-digit"
    });
  }

  const parts = formatter.formatToParts(now);
  const hourPart = parts.find((p) => p.type === "hour")?.value ?? "00";
  const minutePart = parts.find((p) => p.type === "minute")?.value ?? "00";
  const hour = Number(hourPart) % 24;
  const minute = Number(minutePart);
  return hour * 60 + minute;
}

export function isInQuietHours(
  now: Date,
  startHHMM: string | null,
  endHHMM: string | null,
  timezone: string,
  priority: NotificationPriority
): boolean {
  // Critical infrastructure/security alerts bypass quiet hours.
  if (priority === "critical") {
    return false;
  }
  if (!startHHMM || !endHHMM) {
    return false;
  }

  const startMin = parseHHMM(startHHMM);
  const endMin = parseHHMM(endHHMM);
  if (startMin === null || endMin === null || startMin === endMin) {
    return false;
  }

  const currentMin = getMinutesInTimezone(now, timezone);
  if (startMin < endMin) {
    return currentMin >= startMin && currentMin < endMin;
  }
  // Overnight span such as 23:00 -> 07:00
  return currentMin >= startMin || currentMin < endMin;
}
