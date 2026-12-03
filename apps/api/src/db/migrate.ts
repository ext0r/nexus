import path from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDbClient } from "./client.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function runMigrations(databaseUrl: string): Promise<void> {
  const client = createDbClient(databaseUrl);
  try {
    await client.pool.query("CREATE EXTENSION IF NOT EXISTS pgcrypto;");
    await client.pool.query("CREATE EXTENSION IF NOT EXISTS timescaledb;");
    const migrationsFolder = path.resolve(__dirname, "../../drizzle");
    await migrate(client.db, { migrationsFolder });
  } finally {
    await client.close();
  }
}
