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
        IF to_regclass('public.xcc_node_metrics_raw') IS NOT NULL THEN
          PERFORM create_hypertable(
            'xcc_node_metrics_raw',
            'recorded_at',
            chunk_time_interval => INTERVAL '1 day',
            if_not_exists => TRUE,
            migrate_data => TRUE
          );
        END IF;
      END
      $$;
    `);

    const caggDefinitions: Array<{ name: string; bucket: string }> = [
      { name: "pc_metrics_1m", bucket: "1 minute" },
      { name: "pc_metrics_15m", bucket: "15 minutes" },
      { name: "pc_metrics_1h", bucket: "1 hour" }
    ];

    for (const def of caggDefinitions) {
      await client.pool.query(`
        CREATE MATERIALIZED VIEW IF NOT EXISTS ${def.name}
        WITH (timescaledb.continuous) AS
        SELECT
          host_id,
          time_bucket('${def.bucket}', recorded_at) AS bucket,
          AVG(cpu_pct) AS cpu_pct_avg,
          MAX(cpu_pct) AS cpu_pct_max,
          AVG(cpu_temp_c) AS cpu_temp_c_avg,
          AVG(gpu_pct) AS gpu_pct_avg,
          AVG(gpu_temp_c) AS gpu_temp_c_avg,
          AVG(gpu_vram_used_mb) AS gpu_vram_used_mb_avg,
          AVG(ram_used_mb) AS ram_used_mb_avg,
          AVG(ram_total_mb) AS ram_total_mb_avg,
          AVG(disk_used_pct) AS disk_used_pct_avg,
          AVG(disk_read_kbps) AS disk_read_kbps_avg,
          AVG(disk_write_kbps) AS disk_write_kbps_avg,
          AVG(net_up_kbps) AS net_up_kbps_avg,
          AVG(net_down_kbps) AS net_down_kbps_avg,
          COUNT(*)::int AS sample_count
        FROM pc_metrics_raw
        GROUP BY host_id, bucket
        WITH NO DATA;
      `);
    }

    await client.pool.query(`
      DO $$
      BEGIN
        BEGIN
          PERFORM add_continuous_aggregate_policy(
            'pc_metrics_1m',
            start_offset => INTERVAL '3 hours',
            end_offset => INTERVAL '1 minute',
            schedule_interval => INTERVAL '1 minute',
            if_not_exists => TRUE
          );
          PERFORM add_continuous_aggregate_policy(
            'pc_metrics_15m',
            start_offset => INTERVAL '3 days',
            end_offset => INTERVAL '15 minutes',
            schedule_interval => INTERVAL '15 minutes',
            if_not_exists => TRUE
          );
          PERFORM add_continuous_aggregate_policy(
            'pc_metrics_1h',
            start_offset => INTERVAL '14 days',
            end_offset => INTERVAL '1 hour',
            schedule_interval => INTERVAL '1 hour',
            if_not_exists => TRUE
          );
        EXCEPTION WHEN others THEN
          RAISE NOTICE 'Continuous aggregate policy setup skipped: %', SQLERRM;
        END;

        BEGIN
          ALTER TABLE pc_metrics_raw SET (
            timescaledb.compress,
            timescaledb.compress_segmentby = 'host_id',
            timescaledb.compress_orderby = 'recorded_at DESC'
          );
          PERFORM add_compression_policy('pc_metrics_raw', INTERVAL '24 hours', if_not_exists => TRUE);
          PERFORM add_retention_policy('pc_metrics_raw', INTERVAL '7 days', if_not_exists => TRUE);
        EXCEPTION WHEN others THEN
          RAISE NOTICE 'pc_metrics_raw policy setup skipped: %', SQLERRM;
        END;

        BEGIN
          ALTER TABLE pc_process_samples SET (
            timescaledb.compress,
            timescaledb.compress_segmentby = 'host_id',
            timescaledb.compress_orderby = 'recorded_at DESC'
          );
          PERFORM add_compression_policy('pc_process_samples', INTERVAL '24 hours', if_not_exists => TRUE);
          PERFORM add_retention_policy('pc_process_samples', INTERVAL '14 days', if_not_exists => TRUE);
        EXCEPTION WHEN others THEN
          RAISE NOTICE 'pc_process_samples policy setup skipped: %', SQLERRM;
        END;
      END
      $$;
    `);

    const xccCaggDefinitions: Array<{ name: string; bucket: string }> = [
      { name: "xcc_node_metrics_1m", bucket: "1 minute" },
      { name: "xcc_node_metrics_15m", bucket: "15 minutes" },
      { name: "xcc_node_metrics_1h", bucket: "1 hour" }
    ];

    for (const def of xccCaggDefinitions) {
      await client.pool.query(`
        CREATE MATERIALIZED VIEW IF NOT EXISTS ${def.name}
        WITH (timescaledb.continuous) AS
        SELECT
          node_id,
          time_bucket('${def.bucket}', recorded_at) AS bucket,
          AVG(cpu_pct) AS cpu_pct_avg,
          MAX(cpu_pct) AS cpu_pct_max,
          AVG(ram_used_mb) AS ram_used_mb_avg,
          AVG(ram_total_mb) AS ram_total_mb_avg,
          AVG(swap_used_mb) AS swap_used_mb_avg,
          AVG(disk_used_gb) AS disk_used_gb_avg,
          AVG(disk_total_gb) AS disk_total_gb_avg,
          AVG(load_1m) AS load_1m_avg,
          AVG(net_up_kbps) AS net_up_kbps_avg,
          AVG(net_down_kbps) AS net_down_kbps_avg,
          COUNT(*)::int AS sample_count
        FROM xcc_node_metrics_raw
        GROUP BY node_id, bucket
        WITH NO DATA;
      `);
    }

    await client.pool.query(`
      DO $$
      BEGIN
        BEGIN
          PERFORM add_continuous_aggregate_policy(
            'xcc_node_metrics_1m',
            start_offset => INTERVAL '3 hours',
            end_offset => INTERVAL '1 minute',
            schedule_interval => INTERVAL '1 minute',
            if_not_exists => TRUE
          );
          PERFORM add_continuous_aggregate_policy(
            'xcc_node_metrics_15m',
            start_offset => INTERVAL '3 days',
            end_offset => INTERVAL '15 minutes',
            schedule_interval => INTERVAL '15 minutes',
            if_not_exists => TRUE
          );
          PERFORM add_continuous_aggregate_policy(
            'xcc_node_metrics_1h',
            start_offset => INTERVAL '14 days',
            end_offset => INTERVAL '1 hour',
            schedule_interval => INTERVAL '1 hour',
            if_not_exists => TRUE
          );
        EXCEPTION WHEN others THEN
          RAISE NOTICE 'XCC continuous aggregate policy setup skipped: %', SQLERRM;
        END;

        BEGIN
          ALTER TABLE xcc_node_metrics_raw SET (
            timescaledb.compress,
            timescaledb.compress_segmentby = 'node_id',
            timescaledb.compress_orderby = 'recorded_at DESC'
          );
          PERFORM add_compression_policy('xcc_node_metrics_raw', INTERVAL '24 hours', if_not_exists => TRUE);
          PERFORM add_retention_policy('xcc_node_metrics_raw', INTERVAL '7 days', if_not_exists => TRUE);
        EXCEPTION WHEN others THEN
          RAISE NOTICE 'xcc_node_metrics_raw policy setup skipped: %', SQLERRM;
        END;
      END
      $$;
    `);
  } finally {
    await client.close();
  }
}
