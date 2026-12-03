import { and, desc, eq, isNull } from "drizzle-orm";
import type {
  NotificationCategory,
  NotificationChannel,
  NotificationPriority
} from "@nexus/shared-types";
import type { NexusDb } from "../../db/client.js";
import { notificationPreferences, notifications } from "../../db/schema.js";

export interface NotificationRecord {
  id: string;
  userId: string;
  category: NotificationCategory;
  priority: NotificationPriority;
  title: string;
  body: string;
  deepLink: string | null;
  sourceRef: Record<string, unknown> | null;
  readAt: Date | null;
  deliveredChannels: NotificationChannel[];
  createdAt: Date;
}

export interface NotificationPreferenceRecord {
  id: string;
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
}

export interface NotificationRepository {
  createNotification(input: {
    userId: string;
    category: NotificationCategory;
    priority: NotificationPriority;
    title: string;
    body: string;
    deepLink: string | null;
    sourceRef: Record<string, unknown> | null;
    deliveredChannels?: NotificationChannel[];
  }): Promise<NotificationRecord>;
  findNotificationById(id: string, userId: string): Promise<NotificationRecord | null>;
  updateDeliveredChannels(id: string, channels: NotificationChannel[]): Promise<void>;
  listNotifications(input: {
    userId: string;
    unreadOnly: boolean;
    category?: NotificationCategory;
    limit: number;
  }): Promise<NotificationRecord[]>;
  markAsRead(id: string, userId: string, at: Date): Promise<boolean>;
  markAllAsRead(userId: string, at: Date): Promise<number>;

  listPreferences(userId: string): Promise<NotificationPreferenceRecord[]>;
  findPreference(
    userId: string,
    category: NotificationCategory
  ): Promise<NotificationPreferenceRecord | null>;
  upsertPreference(input: {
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
  }): Promise<NotificationPreferenceRecord>;
}

export class DrizzleNotificationRepository implements NotificationRepository {
  constructor(private readonly db: NexusDb) {}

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
    const [created] = await this.db
      .insert(notifications)
      .values({
        userId: input.userId,
        category: input.category,
        priority: input.priority,
        title: input.title,
        body: input.body,
        deepLink: input.deepLink,
        sourceRef: input.sourceRef,
        deliveredChannels: input.deliveredChannels ?? []
      })
      .returning();
    if (!created) {
      throw new Error("Failed to insert notification.");
    }
    return created;
  }

  async findNotificationById(id: string, userId: string): Promise<NotificationRecord | null> {
    const [row] = await this.db
      .select()
      .from(notifications)
      .where(and(eq(notifications.id, id), eq(notifications.userId, userId)))
      .limit(1);
    return row ?? null;
  }

  async updateDeliveredChannels(id: string, channels: NotificationChannel[]): Promise<void> {
    await this.db
      .update(notifications)
      .set({ deliveredChannels: channels })
      .where(eq(notifications.id, id));
  }

  async listNotifications(input: {
    userId: string;
    unreadOnly: boolean;
    category?: NotificationCategory;
    limit: number;
  }): Promise<NotificationRecord[]> {
    const conditions = [eq(notifications.userId, input.userId)];
    if (input.unreadOnly) {
      conditions.push(isNull(notifications.readAt));
    }
    if (input.category) {
      conditions.push(eq(notifications.category, input.category));
    }

    return this.db
      .select()
      .from(notifications)
      .where(and(...conditions))
      .orderBy(desc(notifications.createdAt))
      .limit(input.limit);
  }

  async markAsRead(id: string, userId: string, at: Date): Promise<boolean> {
    const updated = await this.db
      .update(notifications)
      .set({ readAt: at })
      .where(and(eq(notifications.id, id), eq(notifications.userId, userId), isNull(notifications.readAt)))
      .returning({ id: notifications.id });
    return updated.length > 0;
  }

  async markAllAsRead(userId: string, at: Date): Promise<number> {
    const updated = await this.db
      .update(notifications)
      .set({ readAt: at })
      .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)))
      .returning({ id: notifications.id });
    return updated.length;
  }

  async listPreferences(userId: string): Promise<NotificationPreferenceRecord[]> {
    return this.db
      .select()
      .from(notificationPreferences)
      .where(eq(notificationPreferences.userId, userId));
  }

  async findPreference(
    userId: string,
    category: NotificationCategory
  ): Promise<NotificationPreferenceRecord | null> {
    const [row] = await this.db
      .select()
      .from(notificationPreferences)
      .where(
        and(
          eq(notificationPreferences.userId, userId),
          eq(notificationPreferences.category, category)
        )
      )
      .limit(1);
    return row ?? null;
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
    const [row] = await this.db
      .insert(notificationPreferences)
      .values(input)
      .onConflictDoUpdate({
        target: [notificationPreferences.userId, notificationPreferences.category],
        set: {
          enabled: input.enabled,
          pushNtfy: input.pushNtfy,
          pushWeb: input.pushWeb,
          pushWindows: input.pushWindows,
          pushApns: input.pushApns,
          minPriority: input.minPriority,
          quietHoursStart: input.quietHoursStart,
          quietHoursEnd: input.quietHoursEnd,
          timezone: input.timezone
        }
      })
      .returning();
    if (!row) {
      throw new Error("Failed to upsert notification preference.");
    }
    return row;
  }
}
