import "dotenv/config";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { loadConfig } from "./config/env.js";
import { createDbClient } from "./db/client.js";
import { DrizzleMailRepository } from "./modules/mail/mail.repository.js";
import { GmailAdapter } from "./modules/mail/providers/gmail.adapter.js";
import { ImapAdapter } from "./modules/mail/providers/imap.adapter.js";
import { MsGraphAdapter } from "./modules/mail/providers/msgraph.adapter.js";
import { MailSyncService } from "./modules/mail/sync.service.js";
import { NotificationDispatcher } from "./modules/notifications/dispatcher.js";
import { DrizzleNotificationRepository } from "./modules/notifications/notification.repository.js";
import {
  ApnsTransport,
  NtfyTransport,
  WebPushTransport
} from "./modules/notifications/transports.js";
import { AmazonLogisticsAdapter } from "./modules/packages/carriers/amazon.adapter.js";
import { DhlCarrierAdapter } from "./modules/packages/carriers/dhl.adapter.js";
import { FedExCarrierAdapter } from "./modules/packages/carriers/fedex.adapter.js";
import { UpsCarrierAdapter } from "./modules/packages/carriers/ups.adapter.js";
import { UspsCarrierAdapter } from "./modules/packages/carriers/usps.adapter.js";
import { DrizzlePackageRepository } from "./modules/packages/package.repository.js";
import { PackageTrackingService } from "./modules/packages/tracking.service.js";
import { DrizzlePcRepository } from "./modules/pc/pc.repository.js";
import { PcMonitoringService } from "./modules/pc/pc.service.js";
import { RealtimeHub } from "./modules/realtime/hub.js";
import { DrizzleAuthRepository } from "./repositories/auth.repository.js";
import {
  createQueueRegistry,
  QUEUE_MAIL_SYNC,
  QUEUE_MAINTENANCE,
  QUEUE_NOTIFICATIONS,
  QUEUE_PACKAGE_POLL,
  QUEUE_PC_WATCHDOG,
  type MailSyncJobData,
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
  const mailRepo = new DrizzleMailRepository(dbClient.db);
  const packageRepo = new DrizzlePackageRepository(dbClient.db);
  const pcRepo = new DrizzlePcRepository(dbClient.db);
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

  const packageTrackingService = new PackageTrackingService({
    packageRepo,
    adapters: [
      new UspsCarrierAdapter(config),
      new UpsCarrierAdapter(config),
      new FedExCarrierAdapter(config),
      new DhlCarrierAdapter(config),
      new AmazonLogisticsAdapter()
    ],
    notificationDispatcher: dispatcher,
    realtimeHub
  });

  const pcService = new PcMonitoringService({
    pcRepo,
    notificationDispatcher: dispatcher,
    realtimeHub
  });

  const mailSyncService = new MailSyncService({
    config,
    mailRepo,
    adapters: [
      new GmailAdapter(config),
      new MsGraphAdapter(config),
      new ImapAdapter()
    ],
    notificationDispatcher: dispatcher,
    realtimeHub,
    async onNewMessages(items) {
      for (const item of items) {
        await packageTrackingService.ingestFromSyncedEmail(item);
      }
    }
  });

  const notificationsWorker = new Worker<NotificationDispatchJobData>(
    QUEUE_NOTIFICATIONS,
    async (job) => {
      await dispatcher.deliverRemoteById(job.data.notificationId, job.data.userId);
    },
    { connection: workerConnection, concurrency: 4 }
  );

  const mailSyncWorker = new Worker<MailSyncJobData>(
    QUEUE_MAIL_SYNC,
    async (job) => {
      if (job.data.accountId) {
        await mailSyncService.syncAccount(job.data.accountId);
      } else {
        await mailSyncService.syncAllActiveAccounts();
      }
    },
    { connection: workerConnection, concurrency: 2 }
  );

  const packagePollWorker = new Worker<Record<string, never>>(
    QUEUE_PACKAGE_POLL,
    async () => {
      await packageTrackingService.pollActivePackages();
    },
    { connection: workerConnection, concurrency: 1 }
  );

  const pcWatchdogWorker = new Worker<Record<string, never>>(
    QUEUE_PC_WATCHDOG,
    async () => {
      await pcService.checkOfflineHosts();
    },
    { connection: workerConnection, concurrency: 1 }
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

  await registry.mailSyncQueue.upsertJobScheduler(
    "sync-active-mail-accounts",
    { every: 2 * 60 * 1000 },
    { name: "sync-active-mail-accounts", data: {} }
  );

  await registry.packagePollQueue.upsertJobScheduler(
    "poll-active-packages",
    { every: 30 * 60 * 1000 },
    { name: "poll-active-packages", data: {} }
  );

  await registry.pcWatchdogQueue.upsertJobScheduler(
    "check-offline-pc-hosts",
    { every: 30 * 1000 },
    { name: "check-offline-pc-hosts", data: {} }
  );

  const shutdown = async (): Promise<void> => {
    await notificationsWorker.close();
    await mailSyncWorker.close();
    await packagePollWorker.close();
    await pcWatchdogWorker.close();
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
