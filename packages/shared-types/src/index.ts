export type DevicePlatform =
  | "windows_desktop"
  | "ios"
  | "windows_agent"
  | "xcc_agent"
  /** the Jarvis desktop companion credential: separate from the owner's session on the same PC */
  | "windows_companion";

/** companion:desktop is accepted only by /api/v1/jarvis/companion/* and is never granted by pairing */
export type DeviceScope = "client:full" | "ingest:pc" | "ingest:xcc" | "companion:desktop";

export type NotificationCategory =
  | "email_new"
  | "email_important"
  | "package_status"
  | "package_delivered"
  | "pc_connection"
  | "pc_resource"
  | "pc_storage"
  | "xcc_node_status"
  | "xcc_service_alert"
  | "xcc_resource"
  | "security_alert"
  | "ai_summary"
  | "reminder";

export type NotificationPriority = "low" | "normal" | "high" | "critical";

export type NotificationChannel =
  | "websocket"
  | "ntfy"
  | "web_push"
  | "windows_desktop"
  | "apns";

export type PackageStatus =
  | "pending"
  | "info_received"
  | "in_transit"
  | "out_for_delivery"
  | "delivered"
  | "exception"
  | "expired";

export type NodeStatus = "online" | "degraded" | "critical" | "offline";

export type PcStatus = "online" | "offline";

/** "ok" below every warning line, "warn" past one, "crit" past a critical line. */
export type PcAlertLevel = "ok" | "warn" | "crit";

export interface PcAlertThresholds {
  cpuPctWarn: number;
  cpuPctCrit: number;
  ramPctWarn: number;
  ramPctCrit: number;
  diskPctWarn: number;
  diskPctCrit: number;
  cpuTempWarn: number;
  cpuTempCrit: number;
  gpuTempWarn: number;
  gpuTempCrit: number;
}

export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    requestId: string;
  };
}

export type DependencyHealthState = "ok" | "unavailable" | "not_configured";

export interface HealthCheckResponse {
  service: "nexus-api";
  status: "ok" | "degraded";
  timestamp: string;
  phase: string;
  checks: {
    database: DependencyHealthState;
    redis: DependencyHealthState;
  };
}

export interface UserProfile {
  id: string;
  username: string;
  displayName: string;
  totpEnabled: boolean;
  createdAt: string;
}

export interface OwnerBootstrapRequest {
  username: string;
  displayName: string;
  password: string;
}

export interface OwnerBootstrapResponse {
  user: UserProfile;
  totp: {
    otpauthUri: string;
  };
}

export interface LoginRequest {
  username: string;
  password: string;
  deviceName?: string;
  platform?: DevicePlatform;
  deviceFingerprint?: string;
}

export interface AuthTokensResponse {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
  deviceId: string;
  sessionId: string;
  user: UserProfile;
}

export type LoginResponse =
  | {
      requires2fa: true;
      challengeToken: string;
      expiresInSeconds: number;
    }
  | ({
      requires2fa: false;
    } & AuthTokensResponse);

export interface TotpSetupResponse {
  otpauthUri: string;
}

export interface TotpVerifyRequest {
  challengeToken: string;
  code: string;
  deviceName?: string;
  platform?: DevicePlatform;
  deviceFingerprint?: string;
}

export interface RefreshTokenRequest {
  refreshToken: string;
}

export interface PairingInitRequest {
  name: string;
  platform: DevicePlatform;
  scopes?: DeviceScope[];
}

export interface PairingInitResponse {
  pairingCode: string;
  platform: DevicePlatform;
  scopes: DeviceScope[];
  expiresAt: string;
}

export interface PairingCompleteRequest {
  pairingCode: string;
  deviceName?: string;
  deviceFingerprint?: string;
}

export interface DeviceSummary {
  id: string;
  name: string;
  platform: DevicePlatform;
  scopes: DeviceScope[];
  lastSeenAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface PairingCompleteResponse {
  device: DeviceSummary;
  deviceToken: string;
}

export interface SessionSummary {
  id: string;
  deviceId: string;
  ipAddress: string | null;
  userAgent: string | null;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface SecurityAuditEvent {
  id: number;
  actorType: "user" | "device" | "ai" | "system";
  actorId: string | null;
  eventType: string;
  ipAddress: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface NotificationItem {
  id: string;
  category: NotificationCategory;
  priority: NotificationPriority;
  title: string;
  body: string;
  deepLink: string | null;
  sourceRef: Record<string, unknown> | null;
  readAt: string | null;
  deliveredChannels: NotificationChannel[];
  createdAt: string;
}

export interface NotificationPreferenceItem {
  category: NotificationCategory;
  enabled: boolean;
  pushNtfy: boolean;
  pushWeb: boolean;
  pushWindows: boolean;
  pushApns: boolean;
  minPriority: NotificationPriority;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  timezone: string;
}

export interface UpdateNotificationPreferenceRequest {
  category: NotificationCategory;
  enabled: boolean;
  pushNtfy: boolean;
  pushWeb: boolean;
  pushWindows: boolean;
  pushApns: boolean;
  minPriority: NotificationPriority;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  timezone: string;
}

export type EmailProvider = "gmail" | "outlook" | "imap";

export type EmailNotifyMode = "all" | "important" | "muted";

export type EmailCategory =
  | "primary"
  | "delivery"
  | "finance"
  | "infrastructure"
  | "newsletters";

export type EmailAccountStatus = "active" | "syncing" | "needs_reauth" | "error";

export interface EmailAccountSummary {
  id: string;
  provider: EmailProvider;
  emailAddress: string;
  displayName: string;
  notifyMode: EmailNotifyMode;
  status: EmailAccountStatus;
  lastError: string | null;
  lastSyncedAt: string | null;
  createdAt: string;
}

export interface ConnectImapAccountRequest {
  emailAddress: string;
  displayName: string;
  host: string;
  port: number;
  secure: boolean;
  username: string;
  password: string;
  notifyMode?: EmailNotifyMode;
}

export interface UpdateEmailAccountRequest {
  displayName?: string;
  notifyMode?: EmailNotifyMode;
}

export interface OAuthStartResponse {
  provider: "gmail" | "outlook";
  authorizationUrl: string;
  state: string;
}

export interface EmailAttachmentSummary {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
}

export interface EmailMessageItem {
  id: string;
  accountId: string;
  threadId: string;
  fromAddr: string;
  toAddrs: string[];
  ccAddrs: string[];
  subject: string;
  bodyText: string;
  bodyHtmlSanitized: string | null;
  receivedAt: string;
  isRead: boolean;
  isStarred: boolean;
  hasAttachments: boolean;
  attachments: EmailAttachmentSummary[];
  /** where the sender takes unsubscribes: a https page and/or a mailto address */
  unsubscribe: { web: string | null; mail: string | null } | null;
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
  category: EmailCategory;
  messageCount: number;
  snoozedUntil: string | null;
}

export type ReminderStatus = "pending" | "sent" | "done";

/** A repeating reminder keeps one row: when it fires, or is ticked done, its time moves to the next one. */
export type ReminderRepeat = "daily" | "weekdays" | "weekly" | "monthly";

export interface ReminderItem {
  id: string;
  title: string;
  notes: string | null;
  dueAt: string;
  status: ReminderStatus;
  threadId: string | null;
  createdAt: string;
  repeat: ReminderRepeat | null;
}

export type ScheduledSendStatus = "pending" | "sending" | "sent" | "failed";

/** An email the owner wrote and set to go out later. */
export interface ScheduledSendItem {
  id: string;
  accountId: string;
  replyToThreadId: string | null;
  to: string[];
  subject: string;
  sendAt: string;
  status: ScheduledSendStatus;
  error: string | null;
}

/** A date the model found in a thread: only a suggestion until the owner adds it as a reminder. */
export interface DeadlineSuggestion {
  title: string;
  dueAt: string;
  evidence: string;
}

export interface EmailThreadDetail {
  thread: EmailThreadSummary;
  messages: EmailMessageItem[];
}

export interface UpdateThreadFlagsRequest {
  isRead?: boolean;
  isStarred?: boolean;
  isArchived?: boolean;
  category?: EmailCategory;
}

export type CarrierCode =
  | "usps"
  | "ups"
  | "fedex"
  | "dhl"
  | "amazon_logistics"
  | "other";

export type PackageTrackingSource = "direct_api" | "email_parsed";

export interface PackageEventItem {
  id: number;
  occurredAt: string;
  status: PackageStatus;
  description: string;
  location: string | null;
}

export interface PackageSummary {
  id: string;
  trackingNumber: string;
  carrierCode: CarrierCode;
  carrierName: string;
  customLabel: string | null;
  trackingSource: PackageTrackingSource;
  status: PackageStatus;
  estimatedDeliveryAt: string | null;
  deliveredAt: string | null;
  sourceEmailId: string | null;
  trackingUrl: string | null;
  isArchived: boolean;
  lastCheckedAt: string | null;
  createdAt: string;
}

export interface PackageDetail {
  package: PackageSummary;
  events: PackageEventItem[];
}

export interface CreatePackageRequest {
  trackingNumber: string;
  carrierCode?: CarrierCode;
  customLabel?: string;
}

export interface UpdatePackageRequest {
  customLabel?: string | null;
  isArchived?: boolean;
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

export interface PcProcessInfo {
  pid: number;
  processName: string;
  exePath: string | null;
  cpuPct: number;
  ramMb: number;
  gpuPct: number | null;
  diskKbps: number | null;
  netKbps: number | null;
  startedAt: string | null;
}

export interface PcNetworkConnectionInfo {
  protocol: string;
  localAddress: string;
  localPort: number;
  remoteAddress: string;
  remotePort: number;
  state: string;
  pid: number | null;
  processName: string | null;
}

export interface PcDiskHealthInfo {
  name: string;
  mount: string;
  totalGb: number;
  usedGb: number;
  freeGb: number;
  healthStatus: string;
  temperatureC: number | null;
}

export interface PcStaticInventory {
  installedApps: Array<{
    name: string;
    version: string | null;
    publisher: string | null;
  }>;
  startupApps: Array<{
    name: string;
    command: string;
    location: string;
  }>;
  services: Array<{
    name: string;
    displayName: string;
    status: string;
    startType: string;
  }>;
  securityStatus: {
    defenderEnabled: boolean | null;
    firewallEnabled: boolean | null;
    realTimeProtection: boolean | null;
  };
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
  status: PcStatus;
  lastHeartbeatAt: string | null;
  bootTimeAt: string | null;
  latestMetric: PcMetricPoint | null;
  alertLevel: PcAlertLevel;
  alertReasons: string[];
  alertThresholds: PcAlertThresholds;
}

export interface PcLiveSnapshotResponse {
  hostId: string;
  updatedAt: string | null;
  processes: PcProcessInfo[];
  networkConnections: PcNetworkConnectionInfo[];
  disksHealth: PcDiskHealthInfo[];
}

export interface PcHeartbeatRequest {
  hostname: string;
  osVersion: string;
  cpuModel: string;
  gpuModel: string;
  ramTotalMb: number;
  motherboard: string;
  bootTimeAt: string;
}

export interface PcMetricsBatchRequest {
  samples: PcMetricPoint[];
}

export interface PcLiveSnapshotRequest {
  recordedAt: string;
  processes: PcProcessInfo[];
  networkConnections: PcNetworkConnectionInfo[];
  disksHealth: PcDiskHealthInfo[];
}

export interface PcInventoryRequest {
  inventory: PcStaticInventory;
}

export type PcAnalyticsRange = "15m" | "1h" | "6h" | "24h" | "7d" | "30d";

export interface PcAnalyticsBucket {
  bucketAt: string;
  cpuPctAvg: number | null;
  cpuPctMax: number | null;
  cpuTempCAvg: number | null;
  gpuPctAvg: number | null;
  gpuTempCAvg: number | null;
  gpuVramUsedMbAvg: number | null;
  ramUsedMbAvg: number | null;
  ramTotalMbAvg: number | null;
  diskUsedPctAvg: number | null;
  diskReadKbpsAvg: number | null;
  diskWriteKbpsAvg: number | null;
  netUpKbpsAvg: number | null;
  netDownKbpsAvg: number | null;
  sampleCount: number;
  isOfflineGap: boolean;
}

export interface PcAnalyticsSummary {
  totalBuckets: number;
  populatedBuckets: number;
  uptimePctInRange: number | null;
  maxCpuPct: number | null;
  maxCpuTempC: number | null;
  maxGpuTempC: number | null;
  peakRamUsedMb: number | null;
}

export interface PcAnalyticsResponse {
  hostId: string;
  range: PcAnalyticsRange;
  bucketIntervalSec: number;
  from: string;
  to: string;
  points: PcAnalyticsBucket[];
  summary: PcAnalyticsSummary;
}

export interface PcProcessHistoryItem {
  processName: string;
  exePath: string | null;
  peakCpuPct: number;
  avgCpuPct: number;
  peakRamMb: number;
  avgRamMb: number;
  sampleCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface PcProcessHistoryResponse {
  hostId: string;
  from: string;
  to: string;
  processes: PcProcessHistoryItem[];
}

export type OverallServiceStatus =
  | "operational"
  | "degraded_performance"
  | "partial_outage"
  | "major_outage";

export type ComponentStatusState =
  | "operational"
  | "degraded"
  | "outage"
  | "not_monitored";

export type StatusComponentKey =
  | "api"
  | "database"
  | "redis"
  | "workers"
  | "email_sync"
  | "package_tracking"
  | "pc_monitoring"
  | "xcc_monitoring";

export type IncidentStatus =
  | "investigating"
  | "identified"
  | "monitoring"
  | "resolved"
  | "scheduled";

export type IncidentImpact = "none" | "minor" | "major" | "critical";

export interface StatusComponentItem {
  key: StatusComponentKey;
  name: string;
  description: string;
  status: ComponentStatusState;
  uptime24hPct: number | null;
  uptime7dPct: number | null;
  uptime30dPct: number | null;
  sampleCount24h: number;
  sampleCount7d: number;
  sampleCount30d: number;
  lastCheckedAt: string | null;
  note: string;
}

export interface StatusIncidentItem {
  id: string;
  title: string;
  status: IncidentStatus;
  impact: IncidentImpact;
  isMaintenance: boolean;
  affectedComponents: StatusComponentKey[];
  message: string;
  startedAt: string;
  resolvedAt: string | null;
  updatedAt: string;
}

export interface CreateStatusIncidentRequest {
  title: string;
  status: IncidentStatus;
  impact: IncidentImpact;
  isMaintenance?: boolean;
  affectedComponents: StatusComponentKey[];
  message: string;
  startedAt?: string;
}

export interface UpdateStatusIncidentRequest {
  title?: string;
  status?: IncidentStatus;
  impact?: IncidentImpact;
  affectedComponents?: StatusComponentKey[];
  message?: string;
  resolvedAt?: string | null;
}

export interface PublicStatusResponse {
  overallStatus: OverallServiceStatus;
  overallLabel: string;
  generatedAt: string;
  components: StatusComponentItem[];
  activeIncidents: StatusIncidentItem[];
  scheduledMaintenance: StatusIncidentItem[];
  recentIncidents: StatusIncidentItem[];
}

export type XccNodeStatus = "online" | "degraded" | "critical" | "offline";

export interface XccAlertThresholds {
  cpuPctWarn: number;
  cpuPctCrit: number;
  ramPctWarn: number;
  ramPctCrit: number;
  diskPctWarn: number;
  diskPctCrit: number;
}

export interface XccMetricPoint {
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
  netUpKbps: number;
  netDownKbps: number;
  uptimeSec: number;
}

export interface XccServiceStatusItem {
  unitName: string;
  activeState: string;
  subState: string;
  updatedAt: string;
}

export interface XccAvailabilityEventItem {
  id: number;
  nodeId: string;
  eventType: string;
  details: string;
  createdAt: string;
}

export interface XccNodeSummary {
  id: string;
  deviceId: string;
  name: string;
  hostname: string;
  location: string | null;
  osInfo: string;
  instanceType: string;
  cpuCores: number;
  ramTotalMb: number;
  diskTotalGb: number;
  status: XccNodeStatus;
  lastHeartbeatAt: string | null;
  alertThresholds: XccAlertThresholds;
  latestMetric: XccMetricPoint | null;
  services: XccServiceStatusItem[];
}

export interface XccHeartbeatRequest {
  name?: string;
  hostname: string;
  location?: string | null;
  osInfo: string;
  instanceType?: string;
  cpuCores: number;
  ramTotalMb: number;
  diskTotalGb: number;
}

export interface XccMetricsBatchRequest {
  samples: XccMetricPoint[];
}

export interface XccServicesRequest {
  services: Array<{
    unitName: string;
    activeState: string;
    subState: string;
  }>;
}

export interface XccAnalyticsBucket {
  bucketAt: string;
  cpuPctAvg: number | null;
  cpuPctMax: number | null;
  ramUsedMbAvg: number | null;
  ramTotalMbAvg: number | null;
  swapUsedMbAvg: number | null;
  diskUsedGbAvg: number | null;
  diskTotalGbAvg: number | null;
  load1mAvg: number | null;
  netUpKbpsAvg: number | null;
  netDownKbpsAvg: number | null;
  sampleCount: number;
  isOfflineGap: boolean;
}

export interface XccAnalyticsResponse {
  nodeId: string;
  range: PcAnalyticsRange;
  bucketIntervalSec: number;
  from: string;
  to: string;
  points: XccAnalyticsBucket[];
}






