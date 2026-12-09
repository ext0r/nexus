import { DrizzleScheduledSendRepository } from "./modules/mail/scheduled.js";
import { DrizzleDesktopStore } from "./modules/desktop/store.js";
import { DrizzleInputSessionStore } from "./modules/jarvis/input-sessions.js";
import "dotenv/config";
import { Redis } from "ioredis";
import { RedisPlacedCalls } from "./modules/phone/call.js";
import { DrizzleCalendarStore } from "./modules/calendar/store.js";
import { buildApp } from "./app.js";
import { DrizzleReminderRepository } from "./modules/reminders/reminders.js";
import { DrizzleJarvisRepository } from "./modules/jarvis/conversations.js";
import { DrizzleJobRepository, DrizzlePermissionStore } from "./modules/jarvis/jobs.js";
import { DrizzleMemoryStore } from "./modules/jarvis/memory.js";
import { DrizzleDreamStore } from "./modules/jarvis/dreaming.js";
import { DrizzleDeviceCommandStore } from "./modules/jarvis/device-commands.js";
import { CompanionSocketHub } from "./modules/jarvis/companion-socket.js";
import { DrizzleQuotaStore } from "./modules/jarvis/quota.js";
import { DrizzleSkillRepository } from "./modules/jarvis/skills.js";
import { loadConfig } from "./config/env.js";
import { createDbClient } from "./db/client.js";
import { runMigrations } from "./db/migrate.js";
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
import { DrizzleStatusRepository } from "./modules/status/status.repository.js";
import { StatusService } from "./modules/status/status.service.js";
import { DrizzleXccRepository } from "./modules/xcc/xcc.repository.js";
import { XccMonitoringService } from "./modules/xcc/xcc.service.js";
import { DrizzleAuthRepository } from "./repositories/auth.repository.js";
import { createQueueRegistry, JARVIS_EVENTS_CHANNEL, WORKER_HEARTBEAT_KEY } from "./workers/queues.js";

async function main(): Promise<void> {
  const config = loadConfig();
  await runMigrations(config.DATABASE_URL);

  const dbClient = createDbClient(config.DATABASE_URL);
  const redis = new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: 3,
    lazyConnect: true
  });
  await redis.connect();

  const queues = createQueueRegistry(config.REDIS_URL);
  const authRepo = new DrizzleAuthRepository(dbClient.db);
  const notificationRepo = new DrizzleNotificationRepository(dbClient.db);
  const mailRepo = new DrizzleMailRepository(dbClient.db);
  const packageRepo = new DrizzlePackageRepository(dbClient.db);
  const pcRepo = new DrizzlePcRepository(dbClient.db);
  const xccRepo = new DrizzleXccRepository(dbClient.db);
  const statusRepo = new DrizzleStatusRepository(dbClient.db);
  const reminderRepo = new DrizzleReminderRepository(dbClient.db);
  const calendarStore = new DrizzleCalendarStore(dbClient.db);
  const scheduledSendRepo = new DrizzleScheduledSendRepository(dbClient.db);
  const realtimeHub = new RealtimeHub();

  const healthChecker = {
    async checkDatabase(): Promise<"ok" | "unavailable"> {
      return (await dbClient.checkHealth()) ? "ok" : "unavailable";
    },
    async checkRedis(): Promise<"ok" | "unavailable"> {
      try {
        const pong = await redis.ping();
        return pong === "PONG" ? "ok" : "unavailable";
      } catch {
        return "unavailable";
      }
    }
  };

  const statusService = new StatusService({
    statusRepo,
    healthChecker,
    workerChecker: {
      async checkWorker() {
        try {
          const val = await redis.get(WORKER_HEARTBEAT_KEY);
          return { alive: Boolean(val), lastBeatAt: val };
        } catch {
          return { alive: false, lastBeatAt: null };
        }
      }
    }
  });

  const notificationDispatcher = new NotificationDispatcher(
    notificationRepo,
    realtimeHub,
    [
      new NtfyTransport(config),
      new WebPushTransport(config, {
        async listPushSubscriptions() {
          return [];
        }
      }),
      new ApnsTransport(config)
    ],
    {
      async enqueueDispatch(notificationId, userId) {
        await queues.notificationsQueue.add("dispatch", { notificationId, userId });
      }
    }
  );

  const packageTrackingService = new PackageTrackingService({
    packageRepo,
    adapters: [
      new UspsCarrierAdapter(config),
      new UpsCarrierAdapter(config),
      new FedExCarrierAdapter(config),
      new DhlCarrierAdapter(config),
      new AmazonLogisticsAdapter()
    ],
    notificationDispatcher,
    realtimeHub
  });

  const pcService = new PcMonitoringService({
    pcRepo,
    notificationDispatcher,
    realtimeHub
  });

  const xccService = new XccMonitoringService({
    xccRepo,
    notificationDispatcher,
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
    notificationDispatcher,
    realtimeHub,
    triage: createEmailTriage(config),
    async onNewMessages(items) {
      for (const item of items) {
        await packageTrackingService.ingestFromSyncedEmail(item);
      }
    }
  });

  await statusService.recordHealthSnapshot().catch(() => {});

  const companionHub = new CompanionSocketHub();
  const app = await buildApp({
    config,
    authRepo,
    phonePlaced: new RedisPlacedCalls(redis),
    notificationRepo,
    realtimeHub,
    mailRepo,
    mailSyncService,
    packageRepo,
    packageTrackingService,
    pcRepo,
    pcService,
    xccRepo,
    xccService,
    statusRepo,
    statusService,
    reminderRepo,
    calendarStore,
    scheduledSendRepo,
    jarvisRepo: new DrizzleJarvisRepository(dbClient.db),
    jarvisJobs: new DrizzleJobRepository(dbClient.db),
    jarvisPermissions: new DrizzlePermissionStore(dbClient.db),
    jarvisMemoryStore: new DrizzleMemoryStore(dbClient.db),
    jarvisDreams: new DrizzleDreamStore(dbClient.db),
    jarvisQuota: new DrizzleQuotaStore(dbClient.db),
    companionHub,
    jarvisCommands: new DrizzleDeviceCommandStore(dbClient.db),
    jarvisInputSessions: new DrizzleInputSessionStore(dbClient.db),
    jarvisSkills: new DrizzleSkillRepository(dbClient.db),
    desktopStore: new DrizzleDesktopStore(dbClient.db),
    async enqueueDesktopTask(taskId) {
      await queues.desktopTasksQueue.add("run", { taskId });
    },
    async enqueueJarvisJob(jobId) {
      await queues.jarvisJobsQueue.add("advance", { jobId });
    },
    async enqueueAccountSync(accountId) {
      await queues.mailSyncQueue.add("sync-account", { accountId });
    },
    healthChecker
  });

  // Job events from jarvis-worker reach the owner's open sockets (sockets live in this process)
  const jarvisEvents = redis.duplicate();
  await jarvisEvents.subscribe(JARVIS_EVENTS_CHANNEL);
  jarvisEvents.on("message", (_channel, raw) => {
    try {
      const { userId, type, payload } = JSON.parse(raw) as { userId: string; type: string; payload: Record<string, unknown> };
      if (typeof userId === "string" && typeof type === "string" && type.startsWith("jarvis.")) {
        realtimeHub.publishToUser(userId, type, payload ?? {});
        companionHub.onJarvisEvent(userId, type, payload ?? {});
      }
    } catch {
      // a malformed event is dropped; Job state is always readable from the API
    }
  });

  const shutdown = async (): Promise<void> => {
    await jarvisEvents.quit();
    await app.close();
    await queues.close();
    await redis.quit();
    await dbClient.close();
  };

  process.on("SIGINT", () => {
    void shutdown().finally(() => process.exit(0));
  });
  process.on("SIGTERM", () => {
    void shutdown().finally(() => process.exit(0));
  });

  await app.listen({
    host: config.API_HOST,
    port: config.API_PORT
  });
}

main().catch((err) => {
  console.error("Failed to start Nexus API:", err);
  process.exit(1);
});
