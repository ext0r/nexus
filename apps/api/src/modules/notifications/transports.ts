import webPush from "web-push";
import type { NotificationChannel, NotificationPriority } from "@nexus/shared-types";
import type { AppConfig } from "../../config/env.js";
import type { NotificationRecord } from "./notification.repository.js";

export interface NotificationTransport {
  readonly channel: NotificationChannel;
  isEnabled(): boolean;
  send(notification: NotificationRecord): Promise<boolean>;
}

const NTFY_PRIORITY: Record<NotificationPriority, number> = {
  low: 2,
  normal: 3,
  high: 4,
  critical: 5
};

export class NtfyTransport implements NotificationTransport {
  readonly channel: NotificationChannel = "ntfy";

  constructor(
    private readonly config: Pick<
      AppConfig,
      "NTFY_ENABLED" | "NTFY_BASE_URL" | "NTFY_TOPIC" | "NTFY_TOKEN" | "API_PUBLIC_URL"
    >,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  isEnabled(): boolean {
    return (
      this.config.NTFY_ENABLED &&
      this.config.NTFY_BASE_URL.trim().length > 0 &&
      this.config.NTFY_TOPIC.trim().length > 0
    );
  }

  async send(notification: NotificationRecord): Promise<boolean> {
    if (!this.isEnabled()) {
      return false;
    }

    // JSON publishing: titles are email subjects, and non-ASCII text cannot travel in HTTP headers
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.config.NTFY_TOKEN.trim().length > 0) {
      headers.Authorization = `Bearer ${this.config.NTFY_TOKEN.trim()}`;
    }
    // https pages, or the iPhone app's own nexus://jarvis link (opens the Jarvis chat)
    const linkOk = (u?: string | null) => !!u && (u.startsWith("https://") || u.startsWith("nexus://jarvis"));
    const clickUrl = linkOk(notification.deepLink) ? notification.deepLink! : this.config.API_PUBLIC_URL;

    const response = await this.fetchImpl(this.config.NTFY_BASE_URL.replace(/\/+$/, ""), {
      method: "POST",
      headers,
      body: JSON.stringify({
        topic: this.config.NTFY_TOPIC.trim(),
        title: notification.title,
        message: notification.body,
        priority: NTFY_PRIORITY[notification.priority],
        tags: [notification.category],
        ...(linkOk(clickUrl) ? { click: clickUrl } : {})
      })
    });
    return response.ok;
  }
}

export interface WebPushSubscriptionSource {
  listPushSubscriptions(userId: string): Promise<webPush.PushSubscription[]>;
}

export class WebPushTransport implements NotificationTransport {
  readonly channel: NotificationChannel = "web_push";
  private readonly configured: boolean;

  constructor(
    config: Pick<
      AppConfig,
      "WEB_PUSH_VAPID_PUBLIC_KEY" | "WEB_PUSH_VAPID_PRIVATE_KEY" | "WEB_PUSH_SUBJECT"
    >,
    private readonly subscriptions: WebPushSubscriptionSource
  ) {
    this.configured =
      config.WEB_PUSH_VAPID_PUBLIC_KEY.trim().length > 0 &&
      config.WEB_PUSH_VAPID_PRIVATE_KEY.trim().length > 0 &&
      config.WEB_PUSH_SUBJECT.trim().length > 0;

    if (this.configured) {
      webPush.setVapidDetails(
        config.WEB_PUSH_SUBJECT.trim(),
        config.WEB_PUSH_VAPID_PUBLIC_KEY.trim(),
        config.WEB_PUSH_VAPID_PRIVATE_KEY.trim()
      );
    }
  }

  isEnabled(): boolean {
    return this.configured;
  }

  async send(notification: NotificationRecord): Promise<boolean> {
    if (!this.configured) {
      return false;
    }
    const targets = await this.subscriptions.listPushSubscriptions(notification.userId);
    if (targets.length === 0) {
      return false;
    }

    const payload = JSON.stringify({
      id: notification.id,
      title: notification.title,
      body: notification.body,
      category: notification.category,
      priority: notification.priority,
      deepLink: notification.deepLink
    });

    let anySent = false;
    for (const sub of targets) {
      try {
        await webPush.sendNotification(sub, payload);
        anySent = true;
      } catch {
        // Individual stale browser subscription errors must not break other channels.
      }
    }
    return anySent;
  }
}

/**
 * Optional APNs transport placeholder kept cleanly compatible with future paid Apple Developer
 * enrollment. Disabled whenever APNS_ENABLED=false.
 */
export class ApnsTransport implements NotificationTransport {
  readonly channel: NotificationChannel = "apns";

  constructor(private readonly config: Pick<AppConfig, "APNS_ENABLED">) {}

  isEnabled(): boolean {
    return this.config.APNS_ENABLED;
  }

  async send(_notification: NotificationRecord): Promise<boolean> {
    if (!this.config.APNS_ENABLED) {
      return false;
    }
    return false;
  }
}
