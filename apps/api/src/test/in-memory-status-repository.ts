import { randomUUID } from "node:crypto";
import type { StatusComponentKey, StatusIncidentItem } from "@nexus/shared-types";
import {
  roundUptimePct,
  type ComponentUptimeStats,
  type CreateIncidentInput,
  type ModuleHealthAggregates,
  type StatusRepository,
  type StatusSampleInput,
  type UpdateIncidentPatch
} from "../modules/status/status.repository.js";

export class InMemoryStatusRepository implements StatusRepository {
  private samples: StatusSampleInput[] = [];
  private incidents: StatusIncidentItem[] = [];
  private aggregates: ModuleHealthAggregates = {
    emailAccountsTotal: 0,
    emailAccountsErrored: 0,
    pcHostsTotal: 0,
    pcHostsOnline: 0,
    xccNodesTotal: 0,
    xccNodesOnline: 0,
    xccNodesAttention: 0
  };

  setModuleAggregates(aggregates: ModuleHealthAggregates): void {
    this.aggregates = aggregates;
  }

  async insertSamples(samples: StatusSampleInput[]): Promise<number> {
    for (const sample of samples) {
      this.samples.push({ ...sample });
    }
    return samples.length;
  }

  async getUptimeStats(now: Date): Promise<Map<StatusComponentKey, ComponentUptimeStats>> {
    const tNow = now.getTime();
    const cut24 = tNow - 24 * 60 * 60 * 1000;
    const cut7 = tNow - 7 * 24 * 60 * 60 * 1000;
    const cut30 = tNow - 30 * 24 * 60 * 60 * 1000;

    interface Acc {
      op24: number;
      mon24: number;
      op7: number;
      mon7: number;
      op30: number;
      mon30: number;
      last: Date | null;
    }

    const byComp = new Map<StatusComponentKey, Acc>();
    for (const s of this.samples) {
      const ts = s.checkedAt.getTime();
      if (ts < cut30) continue;
      let acc = byComp.get(s.componentKey);
      if (!acc) {
        acc = { op24: 0, mon24: 0, op7: 0, mon7: 0, op30: 0, mon30: 0, last: null };
        byComp.set(s.componentKey, acc);
      }
      if (!acc.last || ts > acc.last.getTime()) {
        acc.last = s.checkedAt;
      }
      if (s.status === "not_monitored") continue;
      const isUp = s.status === "operational" || s.status === "degraded";
      acc.mon30 += 1;
      if (isUp) acc.op30 += 1;
      if (ts >= cut7) {
        acc.mon7 += 1;
        if (isUp) acc.op7 += 1;
      }
      if (ts >= cut24) {
        acc.mon24 += 1;
        if (isUp) acc.op24 += 1;
      }
    }

    const out = new Map<StatusComponentKey, ComponentUptimeStats>();
    for (const [key, acc] of byComp.entries()) {
      out.set(key, {
        componentKey: key,
        uptime24hPct: roundUptimePct(acc.op24, acc.mon24),
        uptime7dPct: roundUptimePct(acc.op7, acc.mon7),
        uptime30dPct: roundUptimePct(acc.op30, acc.mon30),
        sampleCount24h: acc.mon24,
        sampleCount7d: acc.mon7,
        sampleCount30d: acc.mon30,
        lastCheckedAt: acc.last
      });
    }
    return out;
  }

  async getModuleAggregates(): Promise<ModuleHealthAggregates> {
    return { ...this.aggregates };
  }

  async listIncidents(limit: number): Promise<StatusIncidentItem[]> {
    return [...this.incidents]
      .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
      .slice(0, limit);
  }

  async createIncident(input: CreateIncidentInput): Promise<StatusIncidentItem> {
    const nowIso = new Date().toISOString();
    const item: StatusIncidentItem = {
      id: randomUUID(),
      title: input.title,
      status: input.status,
      impact: input.impact,
      isMaintenance: input.isMaintenance,
      affectedComponents: [...input.affectedComponents],
      message: input.message,
      startedAt: input.startedAt.toISOString(),
      resolvedAt: input.status === "resolved" ? input.startedAt.toISOString() : null,
      updatedAt: nowIso
    };
    this.incidents.push(item);
    return item;
  }

  async updateIncident(id: string, patch: UpdateIncidentPatch): Promise<StatusIncidentItem | null> {
    const item = this.incidents.find((i) => i.id === id);
    if (!item) return null;
    if (patch.title !== undefined) item.title = patch.title;
    if (patch.status !== undefined) item.status = patch.status;
    if (patch.impact !== undefined) item.impact = patch.impact;
    if (patch.affectedComponents !== undefined) {
      item.affectedComponents = [...patch.affectedComponents];
    }
    if (patch.message !== undefined) item.message = patch.message;
    if (patch.resolvedAt !== undefined) {
      item.resolvedAt = patch.resolvedAt ? patch.resolvedAt.toISOString() : null;
    } else if (patch.status === "resolved") {
      item.resolvedAt = new Date().toISOString();
    }
    item.updatedAt = new Date().toISOString();
    return { ...item };
  }

  async pruneOldSamples(olderThan: Date): Promise<number> {
    const before = this.samples.length;
    this.samples = this.samples.filter((s) => s.checkedAt.getTime() >= olderThan.getTime());
    return before - this.samples.length;
  }
}
