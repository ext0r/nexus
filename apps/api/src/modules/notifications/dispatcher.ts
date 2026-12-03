import type {
  NotificationCategory,
  NotificationChannel,
  NotificationPriority
} from "@nexus/shared-types";
import type { RealtimeHub } from "../realtime/hub.js";
import type {
  NotificationPreferenceRecord,
  NotificationRecord,
  NotificationRepository
} from "./notification.repository.js";
import { isInQuietHours, meetsMinimumPriority } from "./quiet-hours.js";
import type { NotificationTransport } from "./transports.js";

export interface DispatchNotificationInput {
  userId: string;
  category: NotificationCategory;
  priority: NotificationPriority;
  title: string;
  body: string;
  deepLink?: string | null;
  sourceRef?: Record<string, unknown> | null;
}

export interface NotificationQueueEnqueuer {
  enqueueDispatch(notificationId: string, userId: string): Promise<void>;
}

const DEFAULT_PREF = {
  enabled: true,
  pushNtfy: true,
  pushWeb: true,
  pushWindows: true,
  pushApns: false,
  minPriority: "normal" as NotificationPriority,
  quietHoursStart: null as string | null,
  quietHoursEnd: null as string | null,
  timezone: "UTC"
};

function isChannelAllowedByPref(
  channel: NotificationChannel,
  pref: Pick<
    NotificationPreferenceRecord,
    "pushNtfy" | "pushWeb" | "pushWindows" | "pushApns"
  >
): boolean {
  switch (channel) {
    case "ntfy":
      return pref.pushNtfy;
    case "web_push":
      return pref.pushWeb;
    case "windows_desktop":
      return pref.pushWindows;
    case "apns":
      return pref.pushApns;
    case "websocket":
      return true;
  }
}

export class NotificationDispatcher {
  constructor(
    private readonly repo: NotificationRepository,
    private readonly realtimeHub: RealtimeHub,
    private readonly transports: NotificationTransport[],
    private readonly queueEnqueuer?: NotificationQueueEnqueuer
  ) {}

  async emit(input: DispatchNotificationInput, now = new Date()): Promise<NotificationRecord> {
    const record = await this.repo.createNotification({
      userId: input.userId,
      category: input.category,
      priority: input.priority,
      title: input.title,
      body: input.body,
      deepLink: input.deepLink ?? null,
      sourceRef: input.sourceRef ?? null,
      deliveredChannels: []
    });

    const delivered: NotificationChannel[] = [];
    const wsSent = this.realtimeHub.publishToUser(input.userId, "notification.created", {
      notification: {
        id: record.id,
        category: record.category,
        priority: record.priority,
        title: record.title,
        body: record.body,
        deepLink: record.deepLink,
        createdAt: record.createdAt.toISOString()
      }
    });
    if (wsSent > 0) {
      delivered.push("websocket");
    }

    if (this.queueEnqueuer) {
      if (delivered.length > 0) {
        await this.repo.updateDeliveredChannels(record.id, delivered);
        record.deliveredChannels = delivered;
      }
      await this.queueEnqueuer.enqueueDispatch(record.id, input.userId);
      return record;
    }

    const remoteChannels = await this.deliverRemoteTransports(record, now);
    const allChannels = [...delivered, ...remoteChannels];
    if (allChannels.length > 0) {
      await this.repo.updateDeliveredChannels(record.id, allChannels);
      record.deliveredChannels = allChannels;
    }
    return record;
  }

  async deliverRemoteById(
    notificationId: string,
    userId: string,
    now = new Date()
  ): Promise<NotificationChannel[]> {
    const record = await this.repo.findNotificationById(notificationId, userId);
    if (!record) {
      return [];
    }
    const sent = await this.deliverRemoteTransports(record, now);
    if (sent.length > 0) {
      const merged = Array.from(new Set([...record.deliveredChannels, ...sent]));
      await this.repo.updateDeliveredChannels(record.id, merged);
    }
    return sent;
  }

  private async deliverRemoteTransports(
    record: NotificationRecord,
    now: Date
  ): Promise<NotificationChannel[]> {
    const pref = (await this.repo.findPreference(record.userId, record.category)) ?? DEFAULT_PREF;
    if (!pref.enabled) {
      return [];
    }
    if (!meetsMinimumPriority(record.priority, pref.minPriority)) {
      return [];
    }
    if (
      isInQuietHours(
        now,
        pref.quietHoursStart,
        pref.quietHoursEnd,
        pref.timezone,
        record.priority
      )
    ) {
      return [];
    }

    const delivered: NotificationChannel[] = [];
    for (const transport of this.transports) {
      if (!transport.isEnabled() || !isChannelAllowedByPref(transport.channel, pref)) {
        continue;
      }
      const ok = await transport.send(record);
      if (ok) {
        delivered.push(transport.channel);
      }
    }
    return delivered;
  }
}
