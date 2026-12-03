import { desc, eq, lt, sql } from "drizzle-orm";
import type {
  ComponentStatusState,
  IncidentImpact,
  IncidentStatus,
  StatusComponentKey,
  StatusIncidentItem
} from "@nexus/shared-types";
import type { NexusDb } from "../../db/client.js";
import { emailAccounts, pcHosts, statusCheckSamples, statusIncidents } from "../../db/schema.js";

export interface ComponentUptimeStats {
  componentKey: StatusComponentKey;
  uptime24hPct: number | null;
  uptime7dPct: number | null;
  uptime30dPct: number | null;
  sampleCount24h: number;
  sampleCount7d: number;
  sampleCount30d: number;
  lastCheckedAt: Date | null;
}

export interface ModuleHealthAggregates {
  emailAccountsTotal: number;
  emailAccountsErrored: number;
  pcHostsTotal: number;
  pcHostsOnline: number;
  xccNodesTotal?: number;
  xccNodesOnline?: number;
  xccNodesAttention?: number;
}

export interface StatusSampleInput {
  componentKey: StatusComponentKey;
  status: ComponentStatusState;
  latencyMs: number | null;
  checkedAt: Date;
}

export interface CreateIncidentInput {
  title: string;
  status: IncidentStatus;
  impact: IncidentImpact;
  isMaintenance: boolean;
  affectedComponents: StatusComponentKey[];
  message: string;
  startedAt: Date;
}

export interface UpdateIncidentPatch {
  title?: string;
  status?: IncidentStatus;
  impact?: IncidentImpact;
  affectedComponents?: StatusComponentKey[];
  message?: string;
  resolvedAt?: Date | null;
}

export interface StatusRepository {
  insertSamples(samples: StatusSampleInput[]): Promise<number>;
  getUptimeStats(now: Date): Promise<Map<StatusComponentKey, ComponentUptimeStats>>;
  getModuleAggregates(): Promise<ModuleHealthAggregates>;
  listIncidents(limit: number): Promise<StatusIncidentItem[]>;
  createIncident(input: CreateIncidentInput): Promise<StatusIncidentItem>;
  updateIncident(id: string, patch: UpdateIncidentPatch): Promise<StatusIncidentItem | null>;
  pruneOldSamples(olderThan: Date): Promise<number>;
}

export function roundUptimePct(operational: number, total: number): number | null {
  if (total <= 0) return null;
  return Math.round((operational / total) * 10000) / 100;
}

function toIncidentItem(row: typeof statusIncidents.$inferSelect): StatusIncidentItem {
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    impact: row.impact,
    isMaintenance: row.isMaintenance,
    affectedComponents: row.affectedComponents,
    message: row.message,
    startedAt: row.startedAt.toISOString(),
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString()
  };
}

export class DrizzleStatusRepository implements StatusRepository {
  constructor(private readonly db: NexusDb) {}

  async insertSamples(samples: StatusSampleInput[]): Promise<number> {
    if (samples.length === 0) return 0;
    await this.db.insert(statusCheckSamples).values(
      samples.map((s) => ({
        componentKey: s.componentKey,
        status: s.status,
        latencyMs: s.latencyMs,
        checkedAt: s.checkedAt
      }))
    );
    return samples.length;
  }

  async getUptimeStats(now: Date): Promise<Map<StatusComponentKey, ComponentUptimeStats>> {
    const cutoff30d = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const cutoff7d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const cutoff24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    interface AggRow {
      component_key: StatusComponentKey;
      op_24h: number | string;
      mon_24h: number | string;
      op_7d: number | string;
      mon_7d: number | string;
      op_30d: number | string;
      mon_30d: number | string;
      last_checked_at: Date | string | null;
    }

    const res = await this.db.execute(sql`
      SELECT
        component_key,
        COUNT(*) FILTER (WHERE checked_at >= ${cutoff24h} AND status IN ('operational', 'degraded'))::int AS op_24h,
        COUNT(*) FILTER (WHERE checked_at >= ${cutoff24h} AND status <> 'not_monitored')::int AS mon_24h,
        COUNT(*) FILTER (WHERE checked_at >= ${cutoff7d} AND status IN ('operational', 'degraded'))::int AS op_7d,
        COUNT(*) FILTER (WHERE checked_at >= ${cutoff7d} AND status <> 'not_monitored')::int AS mon_7d,
        COUNT(*) FILTER (WHERE checked_at >= ${cutoff30d} AND status IN ('operational', 'degraded'))::int AS op_30d,
        COUNT(*) FILTER (WHERE checked_at >= ${cutoff30d} AND status <> 'not_monitored')::int AS mon_30d,
        MAX(checked_at) AS last_checked_at
      FROM status_check_samples
      WHERE checked_at >= ${cutoff30d}
      GROUP BY component_key
    `);

    const map = new Map<StatusComponentKey, ComponentUptimeStats>();
    for (const row of res.rows as unknown as AggRow[]) {
      const mon24 = Number(row.mon_24h);
      const mon7 = Number(row.mon_7d);
      const mon30 = Number(row.mon_30d);
      map.set(row.component_key, {
        componentKey: row.component_key,
        uptime24hPct: roundUptimePct(Number(row.op_24h), mon24),
        uptime7dPct: roundUptimePct(Number(row.op_7d), mon7),
        uptime30dPct: roundUptimePct(Number(row.op_30d), mon30),
        sampleCount24h: mon24,
        sampleCount7d: mon7,
        sampleCount30d: mon30,
        lastCheckedAt: row.last_checked_at ? new Date(row.last_checked_at) : null
      });
    }
    return map;
  }

  async getModuleAggregates(): Promise<ModuleHealthAggregates> {
    const emailRes = await this.db.execute(sql`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status IN ('error', 'needs_reauth'))::int AS errored
      FROM email_accounts
      WHERE status <> 'paused'
    `);
    const pcRes = await this.db.execute(sql`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status = 'online')::int AS online_count
      FROM pc_hosts
    `);
    const xccRes = await this.db.execute(sql`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status = 'online')::int AS online_count,
        COUNT(*) FILTER (WHERE status IN ('degraded', 'critical', 'offline'))::int AS attention_count
      FROM xcc_nodes
    `);

    const emailRow = (emailRes.rows[0] as { total?: number | string; errored?: number | string } | undefined) ?? {};
    const pcRow = (pcRes.rows[0] as { total?: number | string; online_count?: number | string } | undefined) ?? {};
    const xccRow =
      (xccRes.rows[0] as
        | { total?: number | string; online_count?: number | string; attention_count?: number | string }
        | undefined) ?? {};

    // Read references so drizzle import tracking stays happy even with raw aggregates
    void emailAccounts;
    void pcHosts;

    return {
      emailAccountsTotal: Number(emailRow.total ?? 0),
      emailAccountsErrored: Number(emailRow.errored ?? 0),
      pcHostsTotal: Number(pcRow.total ?? 0),
      pcHostsOnline: Number(pcRow.online_count ?? 0),
      xccNodesTotal: Number(xccRow.total ?? 0),
      xccNodesOnline: Number(xccRow.online_count ?? 0),
      xccNodesAttention: Number(xccRow.attention_count ?? 0)
    };
  }

  async listIncidents(limit: number): Promise<StatusIncidentItem[]> {
    const rows = await this.db
      .select()
      .from(statusIncidents)
      .orderBy(desc(statusIncidents.startedAt))
      .limit(limit);
    return rows.map(toIncidentItem);
  }

  async createIncident(input: CreateIncidentInput): Promise<StatusIncidentItem> {
    const [row] = await this.db
      .insert(statusIncidents)
      .values({
        title: input.title,
        status: input.status,
        impact: input.impact,
        isMaintenance: input.isMaintenance,
        affectedComponents: input.affectedComponents,
        message: input.message,
        startedAt: input.startedAt,
        resolvedAt: input.status === "resolved" ? input.startedAt : null,
        updatedAt: new Date()
      })
      .returning();
    if (!row) throw new Error("Failed to create incident.");
    return toIncidentItem(row);
  }

  async updateIncident(id: string, patch: UpdateIncidentPatch): Promise<StatusIncidentItem | null> {
    const updates: Record<string, unknown> = {
      updatedAt: new Date()
    };
    if (patch.title !== undefined) updates.title = patch.title;
    if (patch.status !== undefined) updates.status = patch.status;
    if (patch.impact !== undefined) updates.impact = patch.impact;
    if (patch.affectedComponents !== undefined) updates.affectedComponents = patch.affectedComponents;
    if (patch.message !== undefined) updates.message = patch.message;
    if (patch.resolvedAt !== undefined) {
      updates.resolvedAt = patch.resolvedAt;
    } else if (patch.status === "resolved") {
      updates.resolvedAt = new Date();
    }

    const [row] = await this.db
      .update(statusIncidents)
      .set(updates)
      .where(eq(statusIncidents.id, id))
      .returning();
    return row ? toIncidentItem(row) : null;
  }

  async pruneOldSamples(olderThan: Date): Promise<number> {
    const deleted = await this.db
      .delete(statusCheckSamples)
      .where(lt(statusCheckSamples.checkedAt, olderThan))
      .returning({ id: statusCheckSamples.id });
    return deleted.length;
  }
}
