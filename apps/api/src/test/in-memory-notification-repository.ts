import { randomUUID } from "node:crypto";
import type {
  NotificationCategory,
  NotificationChannel,
  NotificationPriority
} from "@nexus/shared-types";
import type {
  NotificationPreferenceRecord,
  NotificationRecord,
  NotificationRepository
} from "../modules/notifications/notification.repository.js";

export class InMemoryNotificationRepository implements NotificationRepository {
  private items: NotificationRecord[] = [];
  private prefs: NotificationPreferenceRecord[] = [];

  async createNotification(input: {
    userId: string;
    category: NotificationCategory;
    priority: NotificationPriority;
    title: string;
    body: string;
    deepLink: string | null;
    sourceRef: Record<string, unknown> | null;
    deliveredChannels?: NotificationChannel[];
  }): Promise<NotificationRecord> {
    const record: NotificationRecord = {
      id: randomUUID(),
      userId: input.userId,
      category: input.category,
      priority: input.priority,
      title: input.title,
      body: input.body,
      deepLink: input.deepLink,
      sourceRef: input.sourceRef,
      readAt: null,
      deliveredChannels: input.deliveredChannels ? [...input.deliveredChannels] : [],
      createdAt: new Date()
    };
    this.items.push(record);
    return record;
  }

  async findNotificationById(id: string, userId: string): Promise<NotificationRecord | null> {
    return this.items.find((n) => n.id === id && n.userId === userId) ?? null;
  }

  async updateDeliveredChannels(id: string, channels: NotificationChannel[]): Promise<void> {
    const found = this.items.find((n) => n.id === id);
    if (found) {
      found.deliveredChannels = [...channels];
    }
  }

  async listNotifications(input: {
    userId: string;
    unreadOnly: boolean;
    category?: NotificationCategory;
    limit: number;
  }): Promise<NotificationRecord[]> {
    return this.items
      .filter((n) => {
        if (n.userId !== input.userId) return false;
        if (input.unreadOnly && n.readAt !== null) return false;
        if (input.category && n.category !== input.category) return false;
        return true;
      })
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, input.limit);
  }

  async markAsRead(id: string, userId: string, at: Date): Promise<boolean> {
    const found = this.items.find((n) => n.id === id && n.userId === userId && n.readAt === null);
    if (!found) {
      return false;
    }
    found.readAt = at;
    return true;
  }

  async markAllAsRead(userId: string, at: Date): Promise<number> {
    let count = 0;
    for (const item of this.items) {
      if (item.userId === userId && item.readAt === null) {
        item.readAt = at;
        count += 1;
      }
    }
    return count;
  }

  async listPreferences(userId: string): Promise<NotificationPreferenceRecord[]> {
    return this.prefs.filter((p) => p.userId === userId);
  }

  async findPreference(
    userId: string,
    category: NotificationCategory
  ): Promise<NotificationPreferenceRecord | null> {
    return this.prefs.find((p) => p.userId === userId && p.category === category) ?? null;
  }

  async upsertPreference(input: {
    userId: string;
    category: NotificationCategory;
    enabled: boolean;
    pushNtfy: boolean;
    pushWeb: boolean;
    pushWindows: boolean;
    pushApns: boolean;
    minPriority: NotificationPriority;
    quietHoursStart: string | null;
    quietHoursEnd: string | null;
    timezone: string;
  }): Promise<NotificationPreferenceRecord> {
    const existing = this.prefs.find(
      (p) => p.userId === input.userId && p.category === input.category
    );
    if (existing) {
      Object.assign(existing, input);
      return existing;
    }
    const created: NotificationPreferenceRecord = {
      id: randomUUID(),
      ...input
    };
    this.prefs.push(created);
    return created;
  }
}
