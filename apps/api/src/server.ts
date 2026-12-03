import "dotenv/config";
import { Redis } from "ioredis";
import { buildApp } from "./app.js";
import { loadConfig } from "./config/env.js";
import { createDbClient } from "./db/client.js";
import { runMigrations } from "./db/migrate.js";
import { DrizzleNotificationRepository } from "./modules/notifications/notification.repository.js";
import { RealtimeHub } from "./modules/realtime/hub.js";
import { DrizzleAuthRepository } from "./repositories/auth.repository.js";

async function main(): Promise<void> {
  const config = loadConfig();
  await runMigrations(config.DATABASE_URL);

  const dbClient = createDbClient(config.DATABASE_URL);
  const redis = new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: 3,
    lazyConnect: true
  });
  await redis.connect();

  const authRepo = new DrizzleAuthRepository(dbClient.db);
  const notificationRepo = new DrizzleNotificationRepository(dbClient.db);
  const realtimeHub = new RealtimeHub();

  const app = await buildApp({
    config,
    authRepo,
    notificationRepo,
    realtimeHub,
    healthChecker: {
      async checkDatabase() {
        return (await dbClient.checkHealth()) ? "ok" : "unavailable";
      },
      async checkRedis() {
        try {
          const pong = await redis.ping();
          return pong === "PONG" ? "ok" : "unavailable";
        } catch {
          return "unavailable";
        }
      }
    }
  });

  const shutdown = async (): Promise<void> => {
    await app.close();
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
