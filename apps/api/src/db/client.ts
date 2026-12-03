import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema.js";

export type NexusDb = NodePgDatabase<typeof schema>;

export interface DbClient {
  pool: Pool;
  db: NexusDb;
  checkHealth: () => Promise<boolean>;
  close: () => Promise<void>;
}

export function createDbClient(databaseUrl: string): DbClient {
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 15,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000
  });

  const db = drizzle(pool, { schema });

  return {
    pool,
    db,
    async checkHealth(): Promise<boolean> {
      try {
        await pool.query("SELECT 1");
        return true;
      } catch {
        return false;
      }
    },
    async close(): Promise<void> {
      await pool.end();
    }
  };
}
