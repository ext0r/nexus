import { Queue } from "bullmq";
import { Redis } from "ioredis";

export const QUEUE_NOTIFICATIONS = "nexus-notifications";
export const QUEUE_MAINTENANCE = "nexus-maintenance";

export interface NotificationDispatchJobData {
  notificationId: string;
  userId: string;
}

export interface QueueRegistry {
  connection: Redis;
  notificationsQueue: Queue<NotificationDispatchJobData>;
  maintenanceQueue: Queue<Record<string, never>>;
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

  return {
    connection,
    notificationsQueue,
    maintenanceQueue,
    async close(): Promise<void> {
      await notificationsQueue.close();
      await maintenanceQueue.close();
      await connection.quit();
    }
  };
}
