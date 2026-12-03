import type {
  ComponentStatusState,
  CreateStatusIncidentRequest,
  OverallServiceStatus,
  PublicStatusResponse,
  StatusComponentItem,
  StatusComponentKey,
  StatusIncidentItem,
  UpdateStatusIncidentRequest
} from "@nexus/shared-types";
import type { HealthChecker } from "../../routes/health.routes.js";
import type { StatusRepository, StatusSampleInput } from "./status.repository.js";

export interface EvaluatedComponent {
  key: StatusComponentKey;
  name: string;
  description: string;
  status: ComponentStatusState;
  latencyMs: number | null;
  note: string;
}

export interface WorkerHeartbeatChecker {
  checkWorker(): Promise<{ alive: boolean; lastBeatAt: string | null }>;
}

const OVERALL_LABELS: Record<OverallServiceStatus, string> = {
  operational: "Operational",
  degraded_performance: "Degraded Performance",
  partial_outage: "Partial Outage",
  major_outage: "Major Outage"
};

export function computeOverallStatus(
  components: Array<{ key: StatusComponentKey; status: ComponentStatusState }>,
  activeIncidents: StatusIncidentItem[]
): OverallServiceStatus {
  const byKey = new Map(components.map((c) => [c.key, c.status]));
  const dbDown = byKey.get("database") === "outage";
  const redisDown = byKey.get("redis") === "outage";
  const apiDown = byKey.get("api") === "outage";

  const hasCriticalIncident = activeIncidents.some((i) => i.impact === "critical");
  const hasMajorIncident = activeIncidents.some((i) => i.impact === "major");
  const hasMinorIncident = activeIncidents.some((i) => i.impact === "minor");

  const outageCount = components.filter((c) => c.status === "outage").length;
  const degradedCount = components.filter((c) => c.status === "degraded").length;

  if (apiDown || dbDown || (redisDown && outageCount >= 2) || hasCriticalIncident) {
    return "major_outage";
  }

  if (outageCount > 0 || hasMajorIncident) {
    return "partial_outage";
  }

  if (degradedCount > 0 || hasMinorIncident) {
    return "degraded_performance";
  }

  return "operational";
}

export class StatusService {
  private cachedResponse: { expiresAt: number; payload: PublicStatusResponse } | null = null;

  constructor(
    private readonly deps: {
      statusRepo: StatusRepository;
      healthChecker: HealthChecker;
      workerChecker: WorkerHeartbeatChecker;
    }
  ) {}

  invalidateCache(): void {
    this.cachedResponse = null;
  }

  private async evaluateAllComponents(): Promise<EvaluatedComponent[]> {
    const t0 = Date.now();
    const [dbHealth, redisHealth, workerHealth] = await Promise.all([
      this.deps.healthChecker.checkDatabase().catch(() => "unavailable" as const),
      this.deps.healthChecker.checkRedis().catch(() => "unavailable" as const),
      this.deps.workerChecker.checkWorker().catch(() => ({ alive: false, lastBeatAt: null }))
    ]);
    const checkLatencyMs = Date.now() - t0;

    let aggregates: {
      emailAccountsTotal: number;
      emailAccountsErrored: number;
      pcHostsTotal: number;
      pcHostsOnline: number;
      xccNodesTotal?: number;
      xccNodesOnline?: number;
      xccNodesAttention?: number;
    } = {
      emailAccountsTotal: 0,
      emailAccountsErrored: 0,
      pcHostsTotal: 0,
      pcHostsOnline: 0,
      xccNodesTotal: 0,
      xccNodesOnline: 0,
      xccNodesAttention: 0
    };

    if (dbHealth === "ok") {
      try {
        aggregates = await this.deps.statusRepo.getModuleAggregates();
      } catch {
        // Keep safe defaults if query fails mid-flight
      }
    }

    const dbOk = dbHealth === "ok";
    const redisOk = redisHealth === "ok";
    const workersOk = redisOk && workerHealth.alive;

    let emailStatus: ComponentStatusState = "not_monitored";
    let emailNote = "No email accounts connected yet.";
    if (!dbOk) {
      emailStatus = "outage";
      emailNote = "Cannot check mailbox sync state while database is unavailable.";
    } else if (aggregates.emailAccountsTotal > 0) {
      if (aggregates.emailAccountsErrored > 0) {
        emailStatus = "degraded";
        emailNote = "One or more connected mailboxes require attention.";
      } else if (!workersOk) {
        emailStatus = "degraded";
        emailNote = "Scheduled mailbox polling paused while background workers are offline.";
      } else {
        emailStatus = "operational";
        emailNote = "Mailbox synchronization schedule is active.";
      }
    }

    let packageStatus: ComponentStatusState = "operational";
    let packageNote = "Carrier polling and email tracking extraction ready.";
    if (!dbOk) {
      packageStatus = "outage";
      packageNote = "Package store unavailable because the database is unreachable.";
    } else if (!workersOk) {
      packageStatus = "degraded";
      packageNote = "Carrier polling paused while background workers are offline.";
    }

    let pcStatus: ComponentStatusState = "not_monitored";
    let pcNote = "No Windows PC monitoring agent paired yet.";
    if (!dbOk) {
      pcStatus = "outage";
      pcNote = "Telemetry ingestion unavailable because the database is unreachable.";
    } else if (aggregates.pcHostsTotal > 0) {
      if (aggregates.pcHostsOnline > 0) {
        pcStatus = "operational";
        pcNote = "Workstation telemetry ingestion active.";
      } else {
        pcStatus = "degraded";
        pcNote = "Paired workstation is currently offline.";
      }
    }

    let workersStatus: ComponentStatusState = "outage";
    let workersNote = "Background worker heartbeat not detected.";
    if (!redisOk) {
      workersStatus = "outage";
      workersNote = "Queue coordinator unreachable while Redis is offline.";
    } else if (workersOk) {
      workersStatus = "operational";
      workersNote = "BullMQ job queues and watchdog active.";
    }

    let xccStatus: ComponentStatusState = "not_monitored";
    let xccNote = "No XCC node agent paired yet.";
    const xccTotal = aggregates.xccNodesTotal ?? 0;
    const xccOnline = aggregates.xccNodesOnline ?? 0;
    const xccAttention = aggregates.xccNodesAttention ?? 0;
    if (!dbOk) {
      xccStatus = "outage";
      xccNote = "Fleet monitoring unavailable while database is unreachable.";
    } else if (xccTotal > 0) {
      if (xccAttention === 0 && xccOnline > 0) {
        xccStatus = "operational";
        xccNote = "XCC infrastructure telemetry active.";
      } else if (xccOnline === 0) {
        xccStatus = "outage";
        xccNote = "All paired XCC nodes are offline.";
      } else {
        xccStatus = "degraded";
        xccNote = "One or more XCC nodes report warning or offline signals.";
      }
    }

    return [
      {
        key: "api",
        name: "Nexus API",
        description: "Core HTTP and WebSocket control plane.",
        status: "operational",
        latencyMs: 1,
        note: "API process responding to live health checks."
      },
      {
        key: "database",
        name: "Database",
        description: "PostgreSQL and TimescaleDB primary store.",
        status: dbOk ? "operational" : "outage",
        latencyMs: dbOk ? checkLatencyMs : null,
        note: dbOk ? "Database connection pool verified." : "Database health query failed."
      },
      {
        key: "redis",
        name: "Redis",
        description: "Queue broker and ephemeral coordination cache.",
        status: redisOk ? "operational" : "outage",
        latencyMs: redisOk ? checkLatencyMs : null,
        note: redisOk ? "Redis PING check succeeded." : "Redis PING check failed."
      },
      {
        key: "workers",
        name: "Background Workers",
        description: "Scheduled sync, polling, and offline watchdog jobs.",
        status: workersStatus,
        latencyMs: null,
        note: workersNote
      },
      {
        key: "email_sync",
        name: "Email Synchronization",
        description: "IMAP, Gmail, and Microsoft Graph inbox workers.",
        status: emailStatus,
        latencyMs: null,
        note: emailNote
      },
      {
        key: "package_tracking",
        name: "Package Tracking",
        description: "Carrier adapters and email tracking extraction.",
        status: packageStatus,
        latencyMs: null,
        note: packageNote
      },
      {
        key: "pc_monitoring",
        name: "Windows PC Monitoring",
        description: "Workstation telemetry ingest and rollup pipeline.",
        status: pcStatus,
        latencyMs: null,
        note: pcNote
      },
      {
        key: "xcc_monitoring",
        name: "XCC Infrastructure Monitoring",
        description: "Amazon K2 server fleet telemetry module.",
        status: xccStatus,
        latencyMs: null,
        note: xccNote
      }
    ];
  }

  async recordHealthSnapshot(now: Date = new Date()): Promise<void> {
    const evaluated = await this.evaluateAllComponents();
    const samples: StatusSampleInput[] = evaluated.map((comp) => ({
      componentKey: comp.key,
      status: comp.status,
      latencyMs: comp.latencyMs,
      checkedAt: now
    }));
    await this.deps.statusRepo.insertSamples(samples);
    this.invalidateCache();
  }

  async getPublicStatus(now: Date = new Date()): Promise<PublicStatusResponse> {
    const nowMs = now.getTime();
    if (this.cachedResponse && this.cachedResponse.expiresAt > nowMs) {
      return this.cachedResponse.payload;
    }

    const evaluated = await this.evaluateAllComponents();
    let statsMap = new Map<StatusComponentKey, Awaited<ReturnType<StatusRepository["getUptimeStats"]>> extends Map<StatusComponentKey, infer V> ? V : never>();
    let incidents: StatusIncidentItem[] = [];

    try {
      [statsMap, incidents] = await Promise.all([
        this.deps.statusRepo.getUptimeStats(now),
        this.deps.statusRepo.listIncidents(25)
      ]);
    } catch {
      // If DB is down, keep live failure component states without crashing the public status response.
    }

    const components: StatusComponentItem[] = evaluated.map((comp) => {
      const stats = statsMap.get(comp.key);
      return {
        key: comp.key,
        name: comp.name,
        description: comp.description,
        status: comp.status,
        uptime24hPct: comp.status === "not_monitored" ? null : stats?.uptime24hPct ?? null,
        uptime7dPct: comp.status === "not_monitored" ? null : stats?.uptime7dPct ?? null,
        uptime30dPct: comp.status === "not_monitored" ? null : stats?.uptime30dPct ?? null,
        sampleCount24h: stats?.sampleCount24h ?? 0,
        sampleCount7d: stats?.sampleCount7d ?? 0,
        sampleCount30d: stats?.sampleCount30d ?? 0,
        lastCheckedAt: stats?.lastCheckedAt ? stats.lastCheckedAt.toISOString() : now.toISOString(),
        note: comp.note
      };
    });

    const activeIncidents = incidents.filter(
      (i) => !i.isMaintenance && i.status !== "resolved" && i.status !== "scheduled"
    );
    const scheduledMaintenance = incidents.filter(
      (i) => (i.isMaintenance || i.status === "scheduled") && i.status !== "resolved"
    );
    const recentIncidents = incidents.filter((i) => i.status === "resolved").slice(0, 15);

    const overallStatus = computeOverallStatus(evaluated, activeIncidents);
    const payload: PublicStatusResponse = {
      overallStatus,
      overallLabel: OVERALL_LABELS[overallStatus],
      generatedAt: now.toISOString(),
      components,
      activeIncidents,
      scheduledMaintenance,
      recentIncidents
    };

    this.cachedResponse = {
      expiresAt: nowMs + 5_000,
      payload
    };

    return payload;
  }

  async createIncident(input: CreateStatusIncidentRequest): Promise<StatusIncidentItem> {
    const created = await this.deps.statusRepo.createIncident({
      title: input.title,
      status: input.status,
      impact: input.impact,
      isMaintenance: input.isMaintenance ?? input.status === "scheduled",
      affectedComponents: input.affectedComponents,
      message: input.message,
      startedAt: input.startedAt ? new Date(input.startedAt) : new Date()
    });
    this.invalidateCache();
    return created;
  }

  async updateIncident(
    id: string,
    patch: UpdateStatusIncidentRequest
  ): Promise<StatusIncidentItem | null> {
    const updated = await this.deps.statusRepo.updateIncident(id, {
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.impact !== undefined ? { impact: patch.impact } : {}),
      ...(patch.affectedComponents !== undefined
        ? { affectedComponents: patch.affectedComponents }
        : {}),
      ...(patch.message !== undefined ? { message: patch.message } : {}),
      ...(patch.resolvedAt !== undefined
        ? { resolvedAt: patch.resolvedAt ? new Date(patch.resolvedAt) : null }
        : {})
    });
    this.invalidateCache();
    return updated;
  }
}
