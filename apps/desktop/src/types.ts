export type DesktopView =
  | "overview"
  | "inbox"
  | "packages"
  | "pc"
  | "xcc"
  | "notifications"
  | "security"
  | "status";

export type DevicePlatform = "windows_desktop" | "ios" | "windows_agent" | "xcc_agent";
export type PcAnalyticsRange = "15m" | "1h" | "6h" | "24h" | "7d" | "30d";

export interface UserProfile {
  id: string;
  username: string;
  displayName: string;
  totpEnabled: boolean;
  createdAt: string;
}

export interface DesktopSession {
  serverUrl: string;
  deviceId: string;
  sessionId: string;
  user: UserProfile;
}

export interface StatusComponentItem {
  key: string;
  name: string;
  description: string;
  status: "operational" | "degraded" | "outage" | "not_monitored";
  uptime24hPct: number | null;
  uptime7dPct: number | null;
  uptime30dPct: number | null;
  sampleCount24h: number;
  sampleCount7d: number;
  sampleCount30d: number;
  lastCheckedAt: string | null;
  note: string;
}

export interface PublicStatusResponse {
  overallStatus: "operational" | "degraded_performance" | "partial_outage" | "major_outage";
  overallLabel: string;
  generatedAt: string;
  components: StatusComponentItem[];
  activeIncidents: Array<{
    id: string;
    title: string;
    status: string;
    message: string;
    startedAt: string;
    resolvedAt: string | null;
  }>;
  scheduledMaintenance: Array<{
    id: string;
    title: string;
    status: string;
    message: string;
    startedAt: string;
    resolvedAt: string | null;
  }>;
  recentIncidents: Array<{
    id: string;
    title: string;
    status: string;
    message: string;
    startedAt: string;
    resolvedAt: string | null;
  }>;
}

export interface PcMetricPoint {
  recordedAt: string;
  cpuPct: number;
  cpuTempC: number | null;
  gpuPct: number | null;
  gpuTempC: number | null;
  gpuVramUsedMb: number | null;
  gpuVramTotalMb: number | null;
  ramUsedMb: number;
  ramTotalMb: number;
  diskUsedPct: number;
  diskReadKbps: number;
  diskWriteKbps: number;
  netUpKbps: number;
  netDownKbps: number;
  uptimeSec: number;
}

export interface PcHostSummary {
  id: string;
  deviceId: string;
  hostname: string;
  osVersion: string;
  cpuModel: string;
  gpuModel: string;
  ramTotalMb: number;
  motherboard: string;
  status: "online" | "offline";
  lastHeartbeatAt: string | null;
  bootTimeAt: string | null;
  latestMetric: PcMetricPoint | null;
}

export interface PcAnalyticsBucket {
  bucketAt: string;
  cpuPctAvg: number | null;
  gpuPctAvg: number | null;
  ramUsedMbAvg: number | null;
  ramTotalMbAvg: number | null;
  isOfflineGap: boolean;
}

export interface PcAnalyticsResponse {
  hostId: string;
  range: PcAnalyticsRange;
  points: PcAnalyticsBucket[];
  summary: {
    uptimePctInRange: number | null;
    maxCpuPct: number | null;
    maxCpuTempC: number | null;
    maxGpuTempC: number | null;
    peakRamUsedMb: number | null;
  };
}

export interface PcLiveSnapshotResponse {
  hostId: string;
  updatedAt: string | null;
  processes: Array<{
    pid: number;
    processName: string;
    cpuPct: number;
    ramMb: number;
  }>;
  disksHealth: Array<{
    name: string;
    mount: string;
    totalGb: number;
    usedGb: number;
    freeGb: number;
    healthStatus: string;
    temperatureC: number | null;
  }>;
}

export interface XccNodeSummary {
  id: string;
  deviceId: string;
  name: string;
  hostname: string;
  location: string | null;
  osInfo: string;
  cpuCores: number;
  ramTotalMb: number;
  diskTotalGb: number;
  status: "online" | "degraded" | "critical" | "offline";
  lastHeartbeatAt: string | null;
  latestMetric: {
    recordedAt: string;
    cpuPct: number;
    ramUsedMb: number;
    ramTotalMb: number;
    swapUsedMb: number;
    swapTotalMb: number;
    diskUsedGb: number;
    diskTotalGb: number;
    load1m: number;
    load5m: number;
    load15m: number;
    uptimeSec: number;
  } | null;
  services: Array<{
    unitName: string;
    activeState: string;
    subState: string;
  }>;
}

export interface XccAnalyticsResponse {
  nodeId: string;
  range: PcAnalyticsRange;
  points: Array<{
    bucketAt: string;
    cpuPctAvg: number | null;
    ramUsedMbAvg: number | null;
    ramTotalMbAvg: number | null;
    isOfflineGap: boolean;
  }>;
}

export interface EmailAccountSummary {
  id: string;
  provider: string;
  emailAddress: string;
  displayName: string;
  notifyMode: string;
  status: string;
  lastSyncedAt: string | null;
}

export interface EmailThreadSummary {
  id: string;
  accountId: string;
  subject: string;
  snippet: string;
  participants: string[];
  lastMessageAt: string;
  unreadCount: number;
  isStarred: boolean;
  isArchived: boolean;
  category: string;
  messageCount: number;
}

export interface EmailThreadDetail {
  thread: EmailThreadSummary;
  messages: Array<{
    id: string;
    fromAddr: string;
    subject: string;
    bodyText: string;
    receivedAt: string;
  }>;
}

export interface PackageSummary {
  id: string;
  trackingNumber: string;
  carrierCode: string;
  carrierName: string;
  customLabel: string | null;
  trackingSource: "direct_api" | "email_parsed";
  status: string;
  trackingUrl: string | null;
  isArchived: boolean;
  lastCheckedAt: string | null;
}

export interface PackageDetail {
  package: PackageSummary;
  events: Array<{
    id: number;
    occurredAt: string;
    status: string;
    description: string;
    location: string | null;
  }>;
}

export interface NotificationItem {
  id: string;
  category: string;
  priority: string;
  title: string;
  body: string;
  readAt: string | null;
  createdAt: string;
}

export interface DeviceSummary {
  id: string;
  name: string;
  platform: DevicePlatform;
  scopes: string[];
  lastSeenAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface SessionSummary {
  id: string;
  deviceId: string;
  ipAddress: string | null;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface SecurityAuditEvent {
  id: number;
  actorType: string;
  eventType: string;
  ipAddress: string | null;
  createdAt: string;
}

export interface PairingInitResponse {
  pairingCode: string;
  platform: DevicePlatform;
  scopes: string[];
  expiresAt: string;
}

declare global {
  interface Window {
    nexusDesktop: {
      getState: () => Promise<{ serverUrl: string; session: DesktopSession | null }>;
      setServerUrl: (url: string) => Promise<{ serverUrl: string }>;
      login: (args: {
        serverUrl: string;
        username: string;
        password: string;
        deviceName: string;
      }) => Promise<
        | { requires2fa: true; challengeToken: string; expiresInSeconds: number }
        | { requires2fa: false; session: DesktopSession }
      >;
      verify2fa: (args: {
        challengeToken: string;
        code: string;
        deviceName: string;
      }) => Promise<{ session: DesktopSession }>;
      bootstrapOwner: (args: {
        serverUrl: string;
        username: string;
        displayName: string;
        password: string;
      }) => Promise<{ user: UserProfile; totp: { otpauthUri: string } }>;
      logout: () => Promise<{ ok: boolean }>;
      request: <T>(payload: {
        path: string;
        method?: string;
        body?: unknown;
        unauthenticated?: boolean;
      }) => Promise<T>;
      openExternal: (url: string) => Promise<void>;
      onWsState: (cb: (data: { state: string; label: string }) => void) => () => void;
      onWsEvent: (cb: (data: { type?: string }) => void) => () => void;
      onSessionExpired: (cb: (data: { message: string }) => void) => () => void;
    };
  }
}
