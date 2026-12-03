export type DevicePlatform =
  | "windows_desktop"
  | "ios"
  | "windows_agent"
  | "xcc_agent";

export type DeviceScope = "client:full" | "ingest:pc" | "ingest:xcc";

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
  | "ai_summary";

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
