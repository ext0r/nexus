import { Queue } from "bullmq";
import { Redis } from "ioredis";

export const QUEUE_NOTIFICATIONS = "nexus-notifications";
export const QUEUE_MAINTENANCE = "nexus-maintenance";
export const QUEUE_MAIL_SYNC = "nexus-mail-sync";
export const QUEUE_PACKAGE_POLL = "nexus-package-poll";
export const QUEUE_PC_WATCHDOG = "nexus-pc-watchdog";
export const QUEUE_XCC_WATCHDOG = "nexus-xcc-watchdog";
export const QUEUE_STATUS_PROBE = "nexus-status-probe";
export const WORKER_HEARTBEAT_KEY = "nexus:worker:heartbeat";

export interface NotificationDispatchJobData {
  notificationId: string;
  userId: string;
}

export interface MailSyncJobData {
  accountId?: string;
}

export interface QueueRegistry {
  connection: Redis;
  notificationsQueue: Queue<NotificationDispatchJobData>;
  maintenanceQueue: Queue<Record<string, never>>;
  mailSyncQueue: Queue<MailSyncJobData>;
  packagePollQueue: Queue<Record<string, never>>;
  pcWatchdogQueue: Queue<Record<string, never>>;
  xccWatchdogQueue: Queue<Record<string, never>>;
  statusProbeQueue: Queue<Record<string, never>>;
  close(): Promise<void>;
}

export function createQueueRegistry(redisUrl: string): QueueRegistry {
  const connection = new Redis(redisUrl, {
    maxRetriesPerRequest: null
  });

  const defaultJobOptions = {
    attempts: 4,
    backoff: {
      type: "exponential" as const,
      delay: 2_000
    },
    removeOnComplete: 500,
    removeOnFail: 1_000
  };

  const notificationsQueue = new Queue<NotificationDispatchJobData>(QUEUE_NOTIFICATIONS, {
    connection,
    defaultJobOptions
  });

  const maintenanceQueue = new Queue<Record<string, never>>(QUEUE_MAINTENANCE, {
    connection,
    defaultJobOptions
  });

  const mailSyncQueue = new Queue<MailSyncJobData>(QUEUE_MAIL_SYNC, {
    connection,
    defaultJobOptions
  });

  const packagePollQueue = new Queue<Record<string, never>>(QUEUE_PACKAGE_POLL, {
    connection,
    defaultJobOptions
  });

  const pcWatchdogQueue = new Queue<Record<string, never>>(QUEUE_PC_WATCHDOG, {
    connection,
    defaultJobOptions
  });

  const xccWatchdogQueue = new Queue<Record<string, never>>(QUEUE_XCC_WATCHDOG, {
    connection,
    defaultJobOptions
  });

  const statusProbeQueue = new Queue<Record<string, never>>(QUEUE_STATUS_PROBE, {
    connection,
    defaultJobOptions
  });

  return {
    connection,
    notificationsQueue,
    maintenanceQueue,
    mailSyncQueue,
    packagePollQueue,
    pcWatchdogQueue,
    xccWatchdogQueue,
    statusProbeQueue,
    async close(): Promise<void> {
      await notificationsQueue.close();
      await maintenanceQueue.close();
      await mailSyncQueue.close();
      await packagePollQueue.close();
      await pcWatchdogQueue.close();
      await xccWatchdogQueue.close();
      await statusProbeQueue.close();
      await connection.quit();
    }
  };
}
