export type DevicePlatform =
  | "windows_desktop"
  | "ios"
  | "windows_agent"
  | "xcc_agent";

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

export interface HealthCheckResponse {
  service: "nexus-api";
  status: "ok" | "degraded";
  timestamp: string;
  phase: string;
}
