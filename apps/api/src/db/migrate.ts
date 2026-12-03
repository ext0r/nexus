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

    // Convert Phase 5+ telemetry tables into TimescaleDB hypertables when present.
    await client.pool.query(`
      DO $$
      BEGIN
        IF to_regclass('public.pc_metrics_raw') IS NOT NULL THEN
          PERFORM create_hypertable(
            'pc_metrics_raw',
            'recorded_at',
            chunk_time_interval => INTERVAL '1 day',
            if_not_exists => TRUE,
            migrate_data => TRUE
          );
        END IF;
        IF to_regclass('public.pc_process_samples') IS NOT NULL THEN
          PERFORM create_hypertable(
            'pc_process_samples',
            'recorded_at',
            chunk_time_interval => INTERVAL '1 day',
            if_not_exists => TRUE,
            migrate_data => TRUE
          );
        END IF;
      END
      $$;
    `);
  } finally {
    await client.close();
  }
}
