import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import type {
  NotificationCategory,
  NotificationItem,
  NotificationPreferenceItem,
  NotificationPriority
} from "@nexus/shared-types";
import type { AppConfig } from "../../config/env.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import type {
  NotificationPreferenceRecord,
  NotificationRecord,
  NotificationRepository
} from "./notification.repository.js";

const UuidParamsSchema = Type.Object({
  id: Type.String({
    pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
  })
});

const CategorySchema = Type.Union([
  Type.Literal("email_new"),
  Type.Literal("email_important"),
  Type.Literal("package_status"),
  Type.Literal("package_delivered"),
  Type.Literal("pc_connection"),
  Type.Literal("pc_resource"),
  Type.Literal("pc_storage"),
  Type.Literal("xcc_node_status"),
  Type.Literal("xcc_service_alert"),
  Type.Literal("xcc_resource"),
  Type.Literal("security_alert"),
  Type.Literal("ai_summary"),
  Type.Literal("reminder")
]);

const PrioritySchema = Type.Union([
  Type.Literal("low"),
  Type.Literal("normal"),
  Type.Literal("high"),
  Type.Literal("critical")
]);

const ListNotificationsQuerySchema = Type.Object({
  unreadOnly: Type.Optional(Type.Boolean()),
  category: Type.Optional(CategorySchema),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 }))
});

const UpdatePreferenceBodySchema = Type.Object({
  category: CategorySchema,
  enabled: Type.Boolean(),
  pushNtfy: Type.Boolean(),
  pushWeb: Type.Boolean(),
  pushWindows: Type.Boolean(),
  pushApns: Type.Boolean(),
  minPriority: PrioritySchema,
  quietHoursStart: Type.Union([Type.String({ pattern: "^\\d{2}:\\d{2}$" }), Type.Null()]),
  quietHoursEnd: Type.Union([Type.String({ pattern: "^\\d{2}:\\d{2}$" }), Type.Null()]),
  timezone: Type.String({ minLength: 1, maxLength: 64 })
});

function toNotificationItem(record: NotificationRecord): NotificationItem {
  return {
    id: record.id,
    category: record.category,
    priority: record.priority,
    title: record.title,
    body: record.body,
    deepLink: record.deepLink,
    sourceRef: record.sourceRef,
    readAt: record.readAt ? record.readAt.toISOString() : null,
    deliveredChannels: record.deliveredChannels,
    createdAt: record.createdAt.toISOString()
  };
}

function toPreferenceItem(record: NotificationPreferenceRecord): NotificationPreferenceItem {
  return {
    category: record.category,
    enabled: record.enabled,
    pushNtfy: record.pushNtfy,
    pushWeb: record.pushWeb,
    pushWindows: record.pushWindows,
    pushApns: record.pushApns,
    minPriority: record.minPriority,
    quietHoursStart: record.quietHoursStart,
    quietHoursEnd: record.quietHoursEnd,
    timezone: record.timezone
  };
}

export function registerNotificationRoutes(
  app: FastifyInstance,
  config: AppConfig,
  authRepo: AuthRepository,
  notificationRepo: NotificationRepository
): void {
  const requireClient = requireScopes(config, authRepo, ["client:full"]);

  app.get(
    "/api/v1/notifications",
    {
      preHandler: requireClient,
      schema: { querystring: ListNotificationsQuerySchema }
    },
    async (request): Promise<{ notifications: NotificationItem[] }> => {
      const query = request.query as {
        unreadOnly?: boolean;
        category?: NotificationCategory;
        limit?: number;
      };
      const rows = await notificationRepo.listNotifications({
        userId: request.auth!.userId,
        unreadOnly: query.unreadOnly ?? false,
        limit: query.limit ?? 50,
        ...(query.category ? { category: query.category } : {})
      });
      return { notifications: rows.map(toNotificationItem) };
    }
  );

  app.patch(
    "/api/v1/notifications/:id/read",
    {
      preHandler: requireClient,
      schema: { params: UuidParamsSchema }
    },
    async (request): Promise<{ read: boolean }> => {
      const params = request.params as { id: string };
      const updated = await notificationRepo.markAsRead(
        params.id,
        request.auth!.userId,
        new Date()
      );
      if (!updated) {
        throw new AppHttpError(404, "NOTIFICATION_NOT_FOUND", "Unread notification not found.");
      }
      return { read: true };
    }
  );

  app.post(
    "/api/v1/notifications/read-all",
    { preHandler: requireClient },
    async (request): Promise<{ markedCount: number }> => {
      const markedCount = await notificationRepo.markAllAsRead(
        request.auth!.userId,
        new Date()
      );
      return { markedCount };
    }
  );

  app.get(
    "/api/v1/settings/notifications",
    { preHandler: requireClient },
    async (request): Promise<{ preferences: NotificationPreferenceItem[] }> => {
      const rows = await notificationRepo.listPreferences(request.auth!.userId);
      return { preferences: rows.map(toPreferenceItem) };
    }
  );

  app.put(
    "/api/v1/settings/notifications",
    {
      preHandler: requireClient,
      schema: { body: UpdatePreferenceBodySchema }
    },
    async (request): Promise<{ preference: NotificationPreferenceItem }> => {
      const body = request.body as {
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
      };

      const saved = await notificationRepo.upsertPreference({
        userId: request.auth!.userId,
        category: body.category,
        enabled: body.enabled,
        pushNtfy: body.pushNtfy,
        pushWeb: body.pushWeb,
        pushWindows: body.pushWindows,
        pushApns: body.pushApns,
        minPriority: body.minPriority,
        quietHoursStart: body.quietHoursStart,
        quietHoursEnd: body.quietHoursEnd,
        timezone: body.timezone
      });

      return { preference: toPreferenceItem(saved) };
    }
  );
}
