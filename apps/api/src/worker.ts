import "dotenv/config";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { loadConfig } from "./config/env.js";
import { createDbClient } from "./db/client.js";
import { NotificationDispatcher } from "./modules/notifications/dispatcher.js";
import { DrizzleNotificationRepository } from "./modules/notifications/notification.repository.js";
import {
  ApnsTransport,
  NtfyTransport,
  WebPushTransport
} from "./modules/notifications/transports.js";
import { RealtimeHub } from "./modules/realtime/hub.js";
import { DrizzleAuthRepository } from "./repositories/auth.repository.js";
import {
  createQueueRegistry,
  QUEUE_MAINTENANCE,
  QUEUE_NOTIFICATIONS,
  type NotificationDispatchJobData
} from "./workers/queues.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const dbClient = createDbClient(config.DATABASE_URL);
  const workerConnection = new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: null
  });
  const registry = createQueueRegistry(config.REDIS_URL);

  const authRepo = new DrizzleAuthRepository(dbClient.db);
  const notificationRepo = new DrizzleNotificationRepository(dbClient.db);
  const realtimeHub = new RealtimeHub();
  const dispatcher = new NotificationDispatcher(notificationRepo, realtimeHub, [
    new NtfyTransport(config),
    new WebPushTransport(config, {
      async listPushSubscriptions() {
        return [];
      }
    }),
    new ApnsTransport(config)
  ]);

  const notificationsWorker = new Worker<NotificationDispatchJobData>(
    QUEUE_NOTIFICATIONS,
    async (job) => {
      await dispatcher.deliverRemoteById(job.data.notificationId, job.data.userId);
    },
    { connection: workerConnection, concurrency: 4 }
  );

  const maintenanceWorker = new Worker<Record<string, never>>(
    QUEUE_MAINTENANCE,
    async () => {
      const now = new Date();
      await authRepo.deleteExpiredPairingCodes(now);
      await authRepo.deleteExpiredSessions(now);
    },
    { connection: workerConnection, concurrency: 1 }
  );

  await registry.maintenanceQueue.upsertJobScheduler(
    "cleanup-expired-auth",
    { every: 60 * 60 * 1000 },
    { name: "cleanup-expired-auth", data: {} }
  );

  const shutdown = async (): Promise<void> => {
    await notificationsWorker.close();
    await maintenanceWorker.close();
    await registry.close();
    await workerConnection.quit();
    await dbClient.close();
  };

  process.on("SIGINT", () => {
    void shutdown().finally(() => process.exit(0));
  });
  process.on("SIGTERM", () => {
    void shutdown().finally(() => process.exit(0));
  });
}

main().catch((err) => {
  console.error("Failed to start Nexus worker:", err);
  process.exit(1);
});
