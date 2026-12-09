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
import { createEmailTriage } from "./modules/mail/triage.js";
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
import { Assistant } from "./modules/assistant/assistant.js";
import { DrizzleReminderRepository, fireDueReminders } from "./modules/reminders/reminders.js";
import { sendMorningBriefings } from "./modules/assistant/briefing.js";
import { runUrgentAlerts } from "./modules/calls/urgent-calls.js";
import { phoneCallSchedule, runUrgentPhoneCall } from "./modules/calls/urgent-phone-call.js";
import { RedisPlacedCalls } from "./modules/phone/call.js";
import { CalendarService } from "./modules/calendar/service.js";
import { DrizzleCalendarStore } from "./modules/calendar/store.js";
import { DrizzleStatusRepository } from "./modules/status/status.repository.js";
import { StatusService } from "./modules/status/status.service.js";
import { DrizzleXccRepository } from "./modules/xcc/xcc.repository.js";
import { XccMonitoringService } from "./modules/xcc/xcc.service.js";
import { DrizzleAuthRepository } from "./repositories/auth.repository.js";
import {
  createQueueRegistry,
  QUEUE_MAIL_SYNC,
  QUEUE_MAINTENANCE,
  QUEUE_NOTIFICATIONS,
  QUEUE_PACKAGE_POLL,
  QUEUE_PC_WATCHDOG,
  QUEUE_STATUS_PROBE,
  QUEUE_XCC_WATCHDOG,
  WORKER_HEARTBEAT_KEY,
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
  const xccRepo = new DrizzleXccRepository(dbClient.db);
  const statusRepo = new DrizzleStatusRepository(dbClient.db);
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

  const xccService = new XccMonitoringService({
    xccRepo,
    notificationDispatcher: dispatcher,
    realtimeHub
  });

  const publishWorkerHeartbeat = async (): Promise<void> => {
    await workerConnection.set(WORKER_HEARTBEAT_KEY, new Date().toISOString(), "EX", 90);
  };

  await publishWorkerHeartbeat();
  const heartbeatTimer = setInterval(() => {
    void publishWorkerHeartbeat().catch((err) => {
      console.error("Failed to publish worker heartbeat:", err);
    });
  }, 20_000);
  heartbeatTimer.unref();

  // reminders go out within ~30 s of their time; claimDue makes each one fire once
  const reminderRepo = new DrizzleReminderRepository(dbClient.db);
  const calendar = new CalendarService(config, new DrizzleCalendarStore(dbClient.db));
  const reminderTimer = setInterval(() => {
    void fireDueReminders(reminderRepo, dispatcher).catch((err) => {
      console.error("Failed to send due reminders:", err);
    });
  }, 30_000);
  reminderTimer.unref();

  const statusService = new StatusService({
    statusRepo,
    healthChecker: {
      async checkDatabase() {
        return (await dbClient.checkHealth()) ? "ok" : "unavailable";
      },
      async checkRedis() {
        try {
          const pong = await workerConnection.ping();
          return pong === "PONG" ? "ok" : "unavailable";
        } catch {
          return "unavailable";
        }
      }
    },
    workerChecker: {
      async checkWorker() {
        try {
          const val = await workerConnection.get(WORKER_HEARTBEAT_KEY);
          return { alive: Boolean(val), lastBeatAt: val };
        } catch {
          return { alive: false, lastBeatAt: null };
        }
      }
    }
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
    triage: createEmailTriage(config),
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

  const xccWatchdogWorker = new Worker<Record<string, never>>(
    QUEUE_XCC_WATCHDOG,
    async () => {
      await xccService.checkOfflineNodes();
    },
    { connection: workerConnection, concurrency: 1 }
  );

  const statusProbeWorker = new Worker<Record<string, never>>(
    QUEUE_STATUS_PROBE,
    async () => {
      await statusService.recordHealthSnapshot();
    },
    { connection: workerConnection, concurrency: 1 }
  );

  const assistant = new Assistant({ config, mailRepo, packageRepo, trackingService: packageTrackingService, pcRepo, xccRepo, reminderRepo });

  const maintenanceWorker = new Worker<Record<string, never>>(
    QUEUE_MAINTENANCE,
    async (job) => {
      if (job.name === "urgent-call") {
        const results = await runUrgentAlerts({
          config,
          notificationRepo,
          dispatcher,
          store: workerConnection,
          userIds: await authRepo.listUserIds()
        });
        console.log("Jarvis alert window:", JSON.stringify(results.map((r) => ({ outcome: r.outcome, texted: r.texted, textError: r.textError }))));
        return;
      }
      if (job.name === "calendar-sync") {
        for (const userId of await authRepo.listUserIds()) {
          const outcome = await calendar.sync(userId);
          if (outcome === "failed") console.warn("Calendar sync failed; the reason is on the calendar account.");
        }
        return;
      }
      if (job.name === "urgent-phone-call") {
        const result = await runUrgentPhoneCall({
          config,
          notificationRepo,
          store: workerConnection,
          placed: new RedisPlacedCalls(workerConnection),
          ownerUserId: (await authRepo.listUserIds())[0] // a single-owner server, as texting Jarvis assumes
        });
        console.log("Jarvis phone window:", JSON.stringify(result));
        return;
      }
      if (job.name === "morning-briefing") {
        await sendMorningBriefings({ assistant, mailRepo, dispatcher, consoleUrl: config.API_PUBLIC_URL });
        return;
      }
      const now = new Date();
      await authRepo.deleteExpiredPairingCodes(now);
      await authRepo.deleteExpiredSessions(now);
      await statusRepo.pruneOldSamples(new Date(now.getTime() - 35 * 24 * 60 * 60 * 1000));
    },
    { connection: workerConnection, concurrency: 1 }
  );

  await registry.maintenanceQueue.upsertJobScheduler(
    "cleanup-expired-auth",
    { every: 60 * 60 * 1000 },
    { name: "cleanup-expired-auth", data: {} }
  );

  if (config.BRIEFING_HOUR >= 0 && assistant.configured) {
    await registry.maintenanceQueue.upsertJobScheduler(
      "morning-briefing",
      { pattern: `0 ${config.BRIEFING_HOUR} * * *`, tz: config.BRIEFING_TZ },
      { name: "morning-briefing", data: {} }
    );
  } else {
    await registry.maintenanceQueue.removeJobScheduler("morning-briefing");
  }

  // Jarvis' urgent messages: only at these times (owner's local time), never late if the worker was down
  for (const old of ["urgent-call-0", "urgent-call-1", "urgent-call-2", "urgent-call-3"]) {
    await registry.maintenanceQueue.removeJobScheduler(old);
  }
  for (const [i, time] of config.CALL_TIMES.slice(0, 4).entries()) {
    const [hour, minute] = time.split(":").map(Number);
    await registry.maintenanceQueue.upsertJobScheduler(
      `urgent-call-${i}`,
      { pattern: `${minute} ${hour} * * *`, tz: config.CALL_TZ },
      { name: "urgent-call", data: {} }
    );
  }

  // the owner's Google Calendar into Nexus's copy, and Nexus changes out to Google
  await registry.maintenanceQueue.upsertJobScheduler("calendar-sync", { every: 10 * 60 * 1000 }, { name: "calendar-sync", data: {} });

  // Jarvis phones the owner: once a day, only for SUPER urgent items; never late if the worker was down
  if (config.PHONE_AUTO_CALL) {
    await registry.maintenanceQueue.upsertJobScheduler("urgent-phone-call", phoneCallSchedule(config), { name: "urgent-phone-call", data: {} });
  } else {
    await registry.maintenanceQueue.removeJobScheduler("urgent-phone-call");
  }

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

  await registry.xccWatchdogQueue.upsertJobScheduler(
    "check-offline-xcc-nodes",
    { every: 30 * 1000 },
    { name: "check-offline-xcc-nodes", data: {} }
  );

  await registry.statusProbeQueue.upsertJobScheduler(
    "probe-service-status",
    { every: 60 * 1000 },
    { name: "probe-service-status", data: {} }
  );

  await statusService.recordHealthSnapshot().catch(() => {});

  const shutdown = async (): Promise<void> => {
    clearInterval(heartbeatTimer);
    clearInterval(reminderTimer);
    await notificationsWorker.close();
    await mailSyncWorker.close();
    await packagePollWorker.close();
    await pcWatchdogWorker.close();
    await xccWatchdogWorker.close();
    await statusProbeWorker.close();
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
