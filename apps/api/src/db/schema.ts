import {
  bigint,
  bigserial,
  boolean,
  customType,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type {
  CarrierCode,
  ComponentStatusState,
  DevicePlatform,
  DeviceScope,
  EmailAccountStatus,
  EmailCategory,
  EmailNotifyMode,
  EmailProvider,
  IncidentImpact,
  IncidentStatus,
  NotificationCategory,
  NotificationChannel,
  NotificationPriority,
  PackageStatus,
  PackageTrackingSource,
  PcDiskHealthInfo,
  PcNetworkConnectionInfo,
  PcProcessInfo,
  PcStaticInventory,
  PcStatus,
  StatusComponentKey,
  XccAlertThresholds,
  PcAlertLevel,
  ReminderRepeat,
  ReminderStatus,
  ScheduledSendStatus,
  PcAlertThresholds,
  XccNodeStatus
} from "@nexus/shared-types";

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  username: text("username").notNull().unique(),
  displayName: text("display_name").notNull(),
  passwordHash: text("password_hash").notNull(),
  totpSecretEnc: text("totp_secret_enc").notNull(),
  totpEnabled: boolean("totp_enabled").notNull().default(false),
  // profile picture: a client-cropped square image, base64, at most 512 KB decoded
  avatarMime: text("avatar_mime"),
  avatarData: text("avatar_data"),
  avatarUpdatedAt: timestamp("avatar_updated_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /** the owner's runtime kill switch for every desktop companion: no tickets, deliveries or starts while true */
  companionDisabled: boolean("companion_disabled").notNull().default(false)
});

export const devices = pgTable(
  "devices",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    platform: text("platform").$type<DevicePlatform>().notNull(),
    deviceFingerprint: text("device_fingerprint"),
    apnsTokenEnc: text("apns_token_enc"),
    pushEndpointEnc: text("push_endpoint_enc"),
    tokenHash: text("token_hash").unique(),
    scopes: jsonb("scopes").$type<DeviceScope[]>().notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** companion credentials expire (30 days); null = no expiry, as for the existing agent tokens */
    tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
    /** after a rotation the previous token keeps working until this time, in case the new one was lost in transit */
    previousTokenHash: text("previous_token_hash"),
    previousTokenExpiresAt: timestamp("previous_token_expires_at", { withTimezone: true }),
    /** companion only: the machine's P-256 public key (SPKI, base64); its private key never leaves the PC */
    publicKey: text("public_key")
  },
  (table) => [index("devices_user_idx").on(table.userId), index("devices_previous_token_idx").on(table.previousTokenHash)]
);

export const pairingCodes = pgTable(
  "pairing_codes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    platform: text("platform").$type<DevicePlatform>().notNull(),
    scopes: jsonb("scopes").$type<DeviceScope[]>().notNull(),
    codeHash: text("code_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [index("pairing_codes_expires_idx").on(table.expiresAt)]
);

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    familyId: uuid("family_id").notNull(),
    refreshTokenHash: text("refresh_token_hash").notNull().unique(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    rotatedAt: timestamp("rotated_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    index("sessions_user_idx").on(table.userId),
    index("sessions_family_idx").on(table.familyId),
    index("sessions_device_idx").on(table.deviceId)
  ]
);

export const securityEvents = pgTable(
  "security_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    actorType: text("actor_type").$type<"user" | "device" | "ai" | "system">().notNull(),
    actorId: text("actor_id"),
    eventType: text("event_type").notNull(),
    ipAddress: text("ip_address"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    index("security_events_created_idx").on(table.createdAt),
    index("security_events_type_idx").on(table.eventType)
  ]
);

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    category: text("category").$type<NotificationCategory>().notNull(),
    priority: text("priority").$type<NotificationPriority>().notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    deepLink: text("deep_link"),
    sourceRef: jsonb("source_ref").$type<Record<string, unknown> | null>(),
    readAt: timestamp("read_at", { withTimezone: true }),
    deliveredChannels: jsonb("delivered_channels")
      .$type<NotificationChannel[]>()
      .notNull()
      .default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    index("notifications_user_created_idx").on(table.userId, table.createdAt),
    index("notifications_unread_idx").on(table.userId, table.readAt)
  ]
);

export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    category: text("category").$type<NotificationCategory>().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    pushNtfy: boolean("push_ntfy").notNull().default(true),
    pushWeb: boolean("push_web").notNull().default(true),
    pushWindows: boolean("push_windows").notNull().default(true),
    pushApns: boolean("push_apns").notNull().default(false),
    minPriority: text("min_priority").$type<NotificationPriority>().notNull().default("normal"),
    quietHoursStart: text("quiet_hours_start"),
    quietHoursEnd: text("quiet_hours_end"),
    timezone: text("timezone").notNull().default("UTC")
  },
  (table) => [
    uniqueIndex("notification_prefs_user_category_uidx").on(table.userId, table.category)
  ]
);

export const emailAccounts = pgTable(
  "email_accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").$type<EmailProvider>().notNull(),
    emailAddress: text("email_address").notNull(),
    displayName: text("display_name").notNull(),
    credentialsEnc: text("credentials_enc").notNull(),
    syncCursor: text("sync_cursor"),
    webhookSubscriptionId: text("webhook_subscription_id"),
    webhookExpiresAt: timestamp("webhook_expires_at", { withTimezone: true }),
    notifyMode: text("notify_mode").$type<EmailNotifyMode>().notNull().default("all"),
    status: text("status").$type<EmailAccountStatus>().notNull().default("active"),
    lastError: text("last_error"),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex("email_accounts_user_addr_uidx").on(table.userId, table.emailAddress),
    index("email_accounts_user_idx").on(table.userId)
  ]
);

export const emailThreads = pgTable(
  "email_threads",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => emailAccounts.id, { onDelete: "cascade" }),
    providerThreadId: text("provider_thread_id").notNull(),
    subject: text("subject").notNull(),
    snippet: text("snippet").notNull(),
    participants: jsonb("participants").$type<string[]>().notNull().default([]),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull(),
    unreadCount: integer("unread_count").notNull().default(0),
    isStarred: boolean("is_starred").notNull().default(false),
    isArchived: boolean("is_archived").notNull().default(false),
    category: text("category").$type<EmailCategory>().notNull().default("primary"),
    snoozedUntil: timestamp("snoozed_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex("email_threads_acct_provider_uidx").on(table.accountId, table.providerThreadId),
    index("email_threads_acct_last_msg_idx").on(table.accountId, table.lastMessageAt)
  ]
);

export const emailMessages = pgTable(
  "email_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => emailAccounts.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => emailThreads.id, { onDelete: "cascade" }),
    providerMessageId: text("provider_message_id").notNull(),
    fromAddr: text("from_addr").notNull(),
    toAddrs: jsonb("to_addrs").$type<string[]>().notNull().default([]),
    ccAddrs: jsonb("cc_addrs").$type<string[]>().notNull().default([]),
    subject: text("subject").notNull(),
    bodyText: text("body_text").notNull(),
    bodyHtmlSanitized: text("body_html_sanitized"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    isRead: boolean("is_read").notNull().default(false),
    isStarred: boolean("is_starred").notNull().default(false),
    hasAttachments: boolean("has_attachments").notNull().default(false),
    listUnsubscribe: text("list_unsubscribe"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex("email_messages_acct_provider_uidx").on(table.accountId, table.providerMessageId),
    index("email_messages_thread_received_idx").on(table.threadId, table.receivedAt)
  ]
);

export const emailAttachments = pgTable(
  "email_attachments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    messageId: uuid("message_id")
      .notNull()
      .references(() => emailMessages.id, { onDelete: "cascade" }),
    providerAttachmentId: text("provider_attachment_id").notNull(),
    filename: text("filename").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull().default(0),
    storageKey: text("storage_key")
  },
  (table) => [index("email_attachments_msg_idx").on(table.messageId)]
);

export const packages = pgTable(
  "packages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    trackingNumber: text("tracking_number").notNull(),
    carrierCode: text("carrier_code").$type<CarrierCode>().notNull(),
    carrierName: text("carrier_name").notNull(),
    customLabel: text("custom_label"),
    trackingSource: text("tracking_source").$type<PackageTrackingSource>().notNull(),
    status: text("status").$type<PackageStatus>().notNull().default("pending"),
    estimatedDeliveryAt: timestamp("estimated_delivery_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    sourceEmailId: uuid("source_email_id").references(() => emailMessages.id, {
      onDelete: "set null"
    }),
    trackingUrl: text("tracking_url"),
    isArchived: boolean("is_archived").notNull().default(false),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex("packages_user_tracking_uidx").on(table.userId, table.trackingNumber),
    index("packages_user_status_idx").on(table.userId, table.status)
  ]
);

export const packageEvents = pgTable(
  "package_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    packageId: uuid("package_id")
      .notNull()
      .references(() => packages.id, { onDelete: "cascade" }),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    status: text("status").$type<PackageStatus>().notNull(),
    description: text("description").notNull(),
    location: text("location"),
    rawPayload: jsonb("raw_payload").$type<Record<string, unknown> | null>()
  },
  (table) => [
    uniqueIndex("package_events_pkg_occ_desc_uidx").on(
      table.packageId,
      table.occurredAt,
      table.description
    ),
    index("package_events_pkg_occ_idx").on(table.packageId, table.occurredAt)
  ]
);

export const pcHosts = pgTable(
  "pc_hosts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id")
      .notNull()
      .unique()
      .references(() => devices.id, { onDelete: "cascade" }),
    hostname: text("hostname").notNull(),
    osVersion: text("os_version").notNull(),
    cpuModel: text("cpu_model").notNull(),
    gpuModel: text("gpu_model").notNull(),
    ramTotalMb: integer("ram_total_mb").notNull(),
    motherboard: text("motherboard").notNull(),
    status: text("status").$type<PcStatus>().notNull().default("offline"),
    lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true }),
    bootTimeAt: timestamp("boot_time_at", { withTimezone: true }),
    staticInventory: jsonb("static_inventory").$type<PcStaticInventory | null>(),
    // null means the defaults (DEFAULT_PC_THRESHOLDS)
    alertThresholds: jsonb("alert_thresholds").$type<PcAlertThresholds | null>(),
    alertLevel: text("alert_level").$type<PcAlertLevel>().notNull().default("ok"),
    alertReasons: jsonb("alert_reasons").$type<string[]>().notNull().default([]),
    alertAt: timestamp("alert_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [index("pc_hosts_user_idx").on(table.userId)]
);

export const pcMetricsRaw = pgTable(
  "pc_metrics_raw",
  {
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
    hostId: uuid("host_id")
      .notNull()
      .references(() => pcHosts.id, { onDelete: "cascade" }),
    cpuPct: real("cpu_pct").notNull(),
    cpuTempC: real("cpu_temp_c"),
    gpuPct: real("gpu_pct"),
    gpuTempC: real("gpu_temp_c"),
    gpuVramUsedMb: integer("gpu_vram_used_mb"),
    gpuVramTotalMb: integer("gpu_vram_total_mb"),
    ramUsedMb: integer("ram_used_mb").notNull(),
    ramTotalMb: integer("ram_total_mb").notNull(),
    diskUsedPct: real("disk_used_pct").notNull(),
    diskReadKbps: real("disk_read_kbps").notNull(),
    diskWriteKbps: real("disk_write_kbps").notNull(),
    netUpKbps: real("net_up_kbps").notNull(),
    netDownKbps: real("net_down_kbps").notNull(),
    uptimeSec: bigint("uptime_sec", { mode: "number" }).notNull()
  },
  (table) => [
    primaryKey({ columns: [table.hostId, table.recordedAt] }),
    index("pc_metrics_raw_recorded_idx").on(table.recordedAt)
  ]
);

export const pcProcessSamples = pgTable(
  "pc_process_samples",
  {
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
    hostId: uuid("host_id")
      .notNull()
      .references(() => pcHosts.id, { onDelete: "cascade" }),
    pid: integer("pid").notNull(),
    processName: text("process_name").notNull(),
    exePath: text("exe_path"),
    cpuPct: real("cpu_pct").notNull(),
    ramMb: real("ram_mb").notNull(),
    gpuPct: real("gpu_pct"),
    diskKbps: real("disk_kbps"),
    netKbps: real("net_kbps"),
    startedAt: timestamp("started_at", { withTimezone: true })
  },
  (table) => [index("pc_process_samples_host_time_idx").on(table.hostId, table.recordedAt)]
);

export const pcLiveSnapshots = pgTable("pc_live_snapshots", {
  hostId: uuid("host_id")
    .primaryKey()
    .references(() => pcHosts.id, { onDelete: "cascade" }),
  processes: jsonb("processes").$type<PcProcessInfo[]>().notNull().default([]),
  networkConnections: jsonb("network_connections")
    .$type<PcNetworkConnectionInfo[]>()
    .notNull()
    .default([]),
  disksHealth: jsonb("disks_health").$type<PcDiskHealthInfo[]>().notNull().default([]),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
});

export const statusCheckSamples = pgTable(
  "status_check_samples",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    componentKey: text("component_key").$type<StatusComponentKey>().notNull(),
    status: text("status").$type<ComponentStatusState>().notNull(),
    latencyMs: integer("latency_ms"),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [index("status_check_samples_comp_time_idx").on(table.componentKey, table.checkedAt)]
);

export const statusIncidents = pgTable(
  "status_incidents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    title: text("title").notNull(),
    status: text("status").$type<IncidentStatus>().notNull(),
    impact: text("impact").$type<IncidentImpact>().notNull(),
    isMaintenance: boolean("is_maintenance").notNull().default(false),
    affectedComponents: jsonb("affected_components")
      .$type<StatusComponentKey[]>()
      .notNull()
      .default([]),
    message: text("message").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [index("status_incidents_started_idx").on(table.startedAt)]
);

export const xccNodes = pgTable(
  "xcc_nodes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id")
      .notNull()
      .unique()
      .references(() => devices.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    hostname: text("hostname").notNull(),
    location: text("location"),
    osInfo: text("os_info").notNull(),
    instanceType: text("instance_type").notNull().default("amazon_k2_ubuntu"),
    cpuCores: integer("cpu_cores").notNull(),
    ramTotalMb: integer("ram_total_mb").notNull(),
    diskTotalGb: real("disk_total_gb").notNull(),
    status: text("status").$type<XccNodeStatus>().notNull().default("offline"),
    lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true }),
    alertThresholds: jsonb("alert_thresholds")
      .$type<XccAlertThresholds>()
      .notNull()
      .default({
        cpuPctWarn: 80,
        cpuPctCrit: 95,
        ramPctWarn: 80,
        ramPctCrit: 92,
        diskPctWarn: 80,
        diskPctCrit: 90
      }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [index("xcc_nodes_user_idx").on(table.userId)]
);

export const xccNodeMetricsRaw = pgTable(
  "xcc_node_metrics_raw",
  {
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
    nodeId: uuid("node_id")
      .notNull()
      .references(() => xccNodes.id, { onDelete: "cascade" }),
    cpuPct: real("cpu_pct").notNull(),
    ramUsedMb: integer("ram_used_mb").notNull(),
    ramTotalMb: integer("ram_total_mb").notNull(),
    swapUsedMb: integer("swap_used_mb").notNull(),
    swapTotalMb: integer("swap_total_mb").notNull(),
    diskUsedGb: real("disk_used_gb").notNull(),
    diskTotalGb: real("disk_total_gb").notNull(),
    load1m: real("load_1m").notNull(),
    load5m: real("load_5m").notNull(),
    load15m: real("load_15m").notNull(),
    netUpKbps: real("net_up_kbps").notNull(),
    netDownKbps: real("net_down_kbps").notNull(),
    uptimeSec: bigint("uptime_sec", { mode: "number" }).notNull()
  },
  (table) => [
    primaryKey({ columns: [table.nodeId, table.recordedAt] }),
    index("xcc_node_metrics_raw_recorded_idx").on(table.recordedAt)
  ]
);

export const xccServiceStatuses = pgTable(
  "xcc_service_statuses",
  {
    nodeId: uuid("node_id")
      .notNull()
      .references(() => xccNodes.id, { onDelete: "cascade" }),
    unitName: text("unit_name").notNull(),
    activeState: text("active_state").notNull(),
    subState: text("sub_state").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [primaryKey({ columns: [table.nodeId, table.unitName] })]
);

export const xccAvailabilityEvents = pgTable(
  "xcc_availability_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    nodeId: uuid("node_id")
      .notNull()
      .references(() => xccNodes.id, { onDelete: "cascade" }),
    eventType: text("event_type").notNull(),
    details: text("details").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [index("xcc_availability_events_node_idx").on(table.nodeId, table.createdAt)]
);

export const reminders = pgTable(
  "reminders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    notes: text("notes"),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    status: text("status").$type<ReminderStatus>().notNull().default("pending"),
    threadId: uuid("thread_id").references(() => emailThreads.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    repeat: text("repeat").$type<ReminderRepeat>(),
    // IANA zone the repeat follows, so "every day at 9" stays 9 across DST
    timeZone: text("time_zone")
  },
  (table) => [index("reminders_status_due_idx").on(table.status, table.dueAt), index("reminders_user_idx").on(table.userId)]
);

export const scheduledSends = pgTable(
  "scheduled_sends",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => emailAccounts.id, { onDelete: "cascade" }),
    replyToThreadId: uuid("reply_to_thread_id").references(() => emailThreads.id, { onDelete: "set null" }),
    to: jsonb("to_addrs").$type<string[]>().notNull(),
    cc: jsonb("cc_addrs").$type<string[]>().notNull(),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    sendAt: timestamp("send_at", { withTimezone: true }).notNull(),
    status: text("status").$type<ScheduledSendStatus>().notNull().default("pending"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [index("scheduled_sends_status_idx").on(table.status, table.sendAt), index("scheduled_sends_user_idx").on(table.userId)]
);

// Jarvis agent platform (docs/JARVIS_ARCHITECTURE.md). Every row is scoped to one user.
export const jarvisConversations = pgTable(
  "jarvis_conversations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [index("jarvis_conversations_user_idx").on(table.userId, table.updatedAt)]
);

export const jarvisMessages = pgTable(
  "jarvis_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => jarvisConversations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").$type<"user" | "assistant">().notNull(),
    content: text("content").notNull(),
    // the model that wrote an assistant message; null for the owner's own messages
    model: text("model"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    index("jarvis_messages_conversation_idx").on(table.conversationId, table.createdAt),
    index("jarvis_messages_fts_idx").using("gin", sql`to_tsvector('english', ${table.content})`)
  ]
);

// One row per model request, failed ones included: which model handled what, and why a fallback happened.
export const jarvisModelCalls = pgTable(
  "jarvis_model_calls",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id").references(() => jarvisConversations.id, { onDelete: "set null" }),
    purpose: text("purpose").notNull(),
    model: text("model").notNull(),
    ok: boolean("ok").notNull(),
    error: text("error"),
    errorKind: text("error_kind"),
    httpStatus: integer("http_status"),
    returnedModel: text("returned_model"),
    upstream: text("upstream"),
    imageInput: boolean("image_input").notNull().default(false),
    promptTokens: integer("prompt_tokens"),
    completionTokens: integer("completion_tokens"),
    /** estimated from the provider's published prices (Anthropic routes); null where unknown */
    costUsd: numeric("cost_usd", { precision: 12, scale: 8 }),
    latencyMs: integer("latency_ms").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [index("jarvis_model_calls_user_idx").on(table.userId, table.createdAt)]
);

// Jarvis Jobs (M2): an objective the agent works through in persisted steps. `transcript` is the checkpoint the
// worker resumes from; steps are written before they run, so a restart never repeats a side effect.
export const jarvisJobs = pgTable(
  "jarvis_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id").references(() => jarvisConversations.id, { onDelete: "set null" }),
    objective: text("objective").notNull(),
    state: text("state").notNull().default("QUEUED"),
    transcript: jsonb("transcript").$type<unknown[]>().notNull().default([]),
    outcome: text("outcome"),
    model: text("model"),
    cancelRequested: boolean("cancel_requested").notNull().default(false),
    /** the owner paused the Job: the runner stops between steps until it is resumed */
    pauseRequested: boolean("pause_requested").notNull().default(false),
    // a Job that runs a skill: the exact version (so a resumed Job uses the same tools), its inputs, and whether it is a test
    skillVersionId: uuid("skill_version_id"),
    skillInputs: jsonb("skill_inputs"),
    dryRun: boolean("dry_run").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true })
  },
  (table) => [index("jarvis_jobs_user_idx").on(table.userId, table.createdAt), index("jarvis_jobs_state_idx").on(table.state)]
);

export const jarvisJobSteps = pgTable(
  "jarvis_job_steps",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jarvisJobs.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    toolId: text("tool_id").notNull(),
    toolCallId: text("tool_call_id").notNull(),
    input: jsonb("input").$type<Record<string, unknown>>().notNull(),
    inputDigest: text("input_digest").notNull(),
    // job id + seq: a step exists once, whatever happens to the worker
    idempotencyKey: text("idempotency_key").notNull().unique(),
    status: text("status").notNull().default("planned"),
    sideEffect: boolean("side_effect").notNull(),
    approvalExpiresAt: timestamp("approval_expires_at", { withTimezone: true }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    result: jsonb("result").$type<unknown>(),
    error: text("error"),
    verified: boolean("verified"),
    verification: text("verification"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [index("jarvis_job_steps_job_idx").on(table.jobId, table.seq)]
);

// Every permission decision and tool execution, written before the result goes back to the model.
export const jarvisAudit = pgTable(
  "jarvis_audit",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    jobId: uuid("job_id").references(() => jarvisJobs.id, { onDelete: "set null" }),
    stepId: uuid("step_id").references(() => jarvisJobSteps.id, { onDelete: "set null" }),
    toolId: text("tool_id"),
    event: text("event").notNull(),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [index("jarvis_audit_user_idx").on(table.userId, table.createdAt)]
);

// Owner's grants per scope: 0 revoked, 1 observe, 2 prepare, 3 approval per action, 4 earned autonomy.
export const jarvisPermissions = pgTable(
  "jarvis_permissions",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scope: text("scope").notNull(),
    level: integer("level").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [primaryKey({ columns: [table.userId, table.scope] })]
);

// Jarvis memory (M2 step 2). A correction writes a new row and points the old one at it; recall ignores superseded rows.
export const jarvisMemories = pgTable(
  "jarvis_memories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    category: text("category").notNull(),
    content: text("content").notNull(),
    // lower-cased, punctuation-free content: the same fact saved twice is one row
    normalized: text("normalized").notNull(),
    // confirmed (the owner said so through the API), inferred (Jarvis wrote it), unverified (imported or doubtful)
    status: text("status").notNull(),
    confidence: real("confidence").notNull(),
    entity: text("entity"),
    // where it came from: { kind: "owner" | "conversation" | "job", conversationId?, jobId?, stepId? }
    source: jsonb("source").notNull(),
    // shortcut: 2048 dims exceeds pgvector's 2000-dim index limit, so recall scans exactly; fine for one owner's thousands of rows, use halfvec + HNSW past ~50k
    embedding: vector("embedding", { dimensions: 2048 }),
    embeddingModel: text("embedding_model"),
    supersededBy: uuid("superseded_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    lastRecalledAt: timestamp("last_recalled_at", { withTimezone: true })
  },
  (table) => [
    index("jarvis_memories_user_idx").on(table.userId, table.updatedAt),
    uniqueIndex("jarvis_memories_active_unique").on(table.userId, table.normalized).where(sql`${table.supersededBy} is null`),
    index("jarvis_memories_fts_idx").using("gin", sql`to_tsvector('english', ${table.content})`)
  ]
);

// Jarvis skills (M2 step 2). Versions never change once written; the skill points at its active (approved) version.
export const jarvisSkills = pgTable(
  "jarvis_skills",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull(),
    activeVersionId: uuid("active_version_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [uniqueIndex("jarvis_skills_user_name_unique").on(table.userId, table.name)]
);

export const jarvisSkillVersions = pgTable(
  "jarvis_skill_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    skillId: uuid("skill_id")
      .notNull()
      .references(() => jarvisSkills.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    instructions: text("instructions").notNull(),
    // tool ids the skill may use: a subset of the registry, never more
    tools: jsonb("tools").notNull(),
    // [{ name, description, required }]
    inputs: jsonb("inputs").notNull(),
    // other skills it runs first, pinned: [{ skill, version }]
    uses: jsonb("uses").notNull(),
    // [{ name, inputs, expectTools?, forbidTools?, expectInOutcome? }]
    tests: jsonb("tests").notNull(),
    // draft -> tested (all dry-run tests passed) or failed -> approved (by the owner) -> retired
    status: text("status").notNull().default("draft"),
    testJobIds: jsonb("test_job_ids").notNull().default([]),
    testReport: jsonb("test_report"),
    createdFrom: jsonb("created_from"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    approvedAt: timestamp("approved_at", { withTimezone: true })
  },
  (table) => [uniqueIndex("jarvis_skill_versions_unique").on(table.skillId, table.version)]
);

/** One row per request attempt to a quota-managed route (Gemini free tier), reserved before it is sent. */
export const jarvisQuotaEvents = pgTable(
  "jarvis_quota_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    route: text("route").notNull(),
    /** Pacific-time calendar day: Google resets daily quota at midnight PT */
    day: text("day").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
    tokens: integer("tokens").notNull(),
    priority: text("priority").notNull(),
    outcome: text("outcome")
  },
  (table) => [index("jarvis_quota_events_route_at_idx").on(table.route, table.at), index("jarvis_quota_events_route_day_idx").on(table.route, table.day)]
);

/** A provider's own 429 for a route, shared by every process. */
export const jarvisQuotaBlocks = pgTable("jarvis_quota_blocks", {
  route: text("route").primaryKey(),
  blockedUntil: timestamp("blocked_until", { withTimezone: true }).notNull(),
  reason: text("reason").notNull()
});

/** One desktop action of a Job step, delivered to the owner's PC (docs/JARVIS_DESKTOP_COMPANION.md, D2 state machine). */
export const jarvisDeviceCommands = pgTable(
  "jarvis_device_commands",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id").notNull().references(() => devices.id, { onDelete: "cascade" }),
    jobId: uuid("job_id").notNull().references(() => jarvisJobs.id, { onDelete: "cascade" }),
    stepId: uuid("step_id").notNull().unique().references(() => jarvisJobSteps.id, { onDelete: "cascade" }),
    // the step's idempotency key: the PC's journal is keyed by it, so a command exists once and runs at most once
    key: text("key").notNull().unique(),
    kind: text("kind").notNull(),
    input: jsonb("input").$type<Record<string, unknown>>().notNull(),
    state: text("state").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    result: jsonb("result").$type<unknown>(),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [index("jarvis_device_commands_device_idx").on(table.deviceId, table.state), index("jarvis_device_commands_state_idx").on(table.state)]
);

/** D6: one approved keyboard/mouse control session on one enrolled PC, bound to one Job and one window. */
export const jarvisInputSessions = pgTable(
  "jarvis_input_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id").notNull().references(() => devices.id, { onDelete: "cascade" }),
    jobId: uuid("job_id").notNull().references(() => jarvisJobs.id, { onDelete: "cascade" }),
    // the approved pc_control_session step: one session per approval, never reused
    stepId: uuid("step_id").notNull().unique().references(() => jarvisJobSteps.id, { onDelete: "cascade" }),
    purpose: text("purpose").notNull(),
    capabilities: jsonb("capabilities").$type<string[]>().notNull(),
    window: jsonb("window").$type<{ pid: number; title: string }>().notNull(),
    minutes: integer("minutes").notNull(),
    state: text("state").notNull().default("approved"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endReason: text("end_reason"),
    actions: integer("actions").notNull().default(0),
    failedActions: integer("failed_actions").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [index("jarvis_input_sessions_open_idx").on(table.userId, table.state)]
);

// M4 dreaming: per owner, off until switched on. The watermark is the newest owner chat message already read, so a
// re-run reads nothing twice; runs_today caps model calls per UTC day; claimed_until stops two workers dreaming at once.
export const jarvisDreamState = pgTable("jarvis_dream_state", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  watermark: timestamp("watermark", { withTimezone: true }),
  day: text("day"),
  runsToday: integer("runs_today").notNull().default(0),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  claimedUntil: timestamp("claimed_until", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
});

// Changes dreaming may not make on its own (merging, correcting, owner-style instructions, uncertain facts): the owner
// accepts or rejects each one. A proposal whose memories changed since it was made becomes stale instead of applying.
export const jarvisMemoryProposals = pgTable(
  "jarvis_memory_proposals",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // add | correct | merge
    kind: text("kind").notNull(),
    memoryIds: jsonb("memory_ids").$type<string[]>().notNull().default([]),
    content: text("content").notNull(),
    category: text("category"),
    entity: text("entity"),
    reason: text("reason").notNull(),
    source: jsonb("source").notNull(),
    // pending | accepted | rejected | stale
    state: text("state").notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp("decided_at", { withTimezone: true })
  },
  (table) => [index("jarvis_memory_proposals_user_idx").on(table.userId, table.state, table.createdAt)]
);

/** A Google Calendar signed in for one owner (calendar.events scope). Tokens are encrypted like mail's. */
export const calendarAccounts = pgTable(
  "calendar_accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").$type<"google">().notNull(),
    emailAddress: text("email_address").notNull(),
    credentialsEnc: text("credentials_enc").notNull(),
    syncToken: text("sync_token"),
    status: text("status").$type<"active" | "error">().notNull().default("active"),
    lastError: text("last_error"),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    syncLeaseUntil: timestamp("sync_lease_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [uniqueIndex("calendar_accounts_user_uidx").on(table.userId)]
);

/**
 * Nexus's own copy of the owner's calendar: the source of truth, kept on the server so the calendar works when Google
 * does not. Timed events use starts_at/ends_at; all-day events use dates (end exclusive), never UTC midnights.
 */
export const calendarEvents = pgTable(
  "calendar_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: uuid("account_id").references(() => calendarAccounts.id, { onDelete: "set null" }),
    externalId: text("external_id"),
    title: text("title").notNull(),
    location: text("location"),
    notes: text("notes"),
    allDay: boolean("all_day").notNull().default(false),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    startDate: date("start_date", { mode: "string" }),
    endDate: date("end_date", { mode: "string" }),
    syncState: text("sync_state").$type<"local" | "synced" | "pending_create" | "pending_update" | "pending_delete">().notNull().default("local"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex("calendar_events_account_external_uidx").on(table.accountId, table.externalId),
    index("calendar_events_user_starts_idx").on(table.userId, table.startsAt),
    index("calendar_events_user_date_idx").on(table.userId, table.startDate)
  ]
);

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

export type DesktopTaskState = "queued" | "running" | "awaiting_approval" | "completed" | "failed" | "cancelled";

/** A task Claude does on its own desktop (a sandboxed container on the VPS), driven by the computer-use loop. */
export const desktopTasks = pgTable(
  "desktop_tasks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    instruction: text("instruction").notNull(),
    state: text("state").$type<DesktopTaskState>().notNull().default("queued"),
    result: text("result"),
    /** what Claude asked before an action with real-world consequences; the owner answers it */
    question: text("question"),
    decision: text("decision").$type<"approved" | "declined">(),
    cancelRequested: boolean("cancel_requested").notNull().default(false),
    steps: integer("steps").notNull().default(0),
    costUsd: numeric("cost_usd", { precision: 10, scale: 6, mode: "number" }).notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true })
  },
  (table) => [index("desktop_tasks_user_idx").on(table.userId, table.createdAt)]
);

/** Every action Claude took on its desktop, with the screenshot it saw (kept 7 days). */
export const desktopTaskSteps = pgTable(
  "desktop_task_steps",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => desktopTasks.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"action" | "say" | "ask" | "answer" | "error">().notNull(),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull(),
    screenshot: bytea("screenshot"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [index("desktop_task_steps_task_idx").on(table.taskId, table.id)]
);
