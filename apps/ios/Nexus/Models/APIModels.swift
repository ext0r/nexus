import Foundation

struct ApiErrorEnvelope: Codable, Sendable {
    struct ApiErrorBody: Codable, Sendable {
        let code: String
        let message: String
        let requestId: String?
    }
    let error: ApiErrorBody
}

struct UserProfile: Codable, Identifiable, Sendable {
    let id: String
    let username: String
    let displayName: String
    let totpEnabled: Bool
    let createdAt: String
}

struct ProfileInfo: Codable, Sendable {
    let username: String
    let displayName: String
    let avatarUpdatedAt: String?
}

struct AvatarPicture: Codable, Sendable {
    let mime: String
    let data: String
    let updatedAt: String
}

struct AuthTokensResponse: Codable, Sendable {
    let accessToken: String
    let refreshToken: String
    let expiresInSeconds: Int
    let deviceId: String
    let sessionId: String
    let user: UserProfile
}

struct LoginResponse: Codable, Sendable {
    let requires2fa: Bool
    let challengeToken: String?
    let expiresInSeconds: Int?
    let accessToken: String?
    let refreshToken: String?
    let deviceId: String?
    let sessionId: String?
    let user: UserProfile?
}

struct OwnerBootstrapResponse: Codable, Sendable {
    struct TotpSetup: Codable, Sendable {
        let otpauthUri: String
    }
    let user: UserProfile
    let totp: TotpSetup
}

struct StatusComponentItem: Codable, Identifiable, Sendable {
    var id: String { key }
    let key: String
    let name: String
    let description: String
    let status: String
    let uptime24hPct: Double?
    let uptime7dPct: Double?
    let uptime30dPct: Double?
    let sampleCount24h: Int
    let sampleCount7d: Int
    let sampleCount30d: Int
    let lastCheckedAt: String?
    let note: String
}

struct StatusIncidentItem: Codable, Identifiable, Sendable {
    let id: String
    let title: String
    let status: String
    let impact: String
    let isMaintenance: Bool
    let affectedComponents: [String]
    let message: String
    let startedAt: String
    let resolvedAt: String?
    let updatedAt: String
}

struct PublicStatusResponse: Codable, Sendable {
    let overallStatus: String
    let overallLabel: String
    let generatedAt: String
    let components: [StatusComponentItem]
    let activeIncidents: [StatusIncidentItem]
    let scheduledMaintenance: [StatusIncidentItem]
    let recentIncidents: [StatusIncidentItem]
}

struct EmailAccountSummary: Codable, Identifiable, Sendable {
    let id: String
    let provider: String
    let emailAddress: String
    let displayName: String
    let notifyMode: String
    let status: String
    let lastError: String?
    let lastSyncedAt: String?
    let createdAt: String
}

struct EmailAccountsResponse: Codable, Sendable {
    let accounts: [EmailAccountSummary]
}

struct EmailThreadSummary: Codable, Identifiable, Sendable {
    let id: String
    let accountId: String
    let subject: String
    let snippet: String
    let participants: [String]
    let lastMessageAt: String
    let unreadCount: Int
    let isStarred: Bool
    let isArchived: Bool
    let category: String
    let messageCount: Int
}

struct EmailThreadsResponse: Codable, Sendable {
    let threads: [EmailThreadSummary]
}

struct EmailMessageItem: Codable, Identifiable, Sendable {
    let id: String
    let accountId: String
    let threadId: String
    let fromAddr: String
    let toAddrs: [String]
    let ccAddrs: [String]
    let subject: String
    let bodyText: String
    let bodyHtmlSanitized: String?
    let receivedAt: String
    let isRead: Bool
    let isStarred: Bool
    let hasAttachments: Bool
}

struct EmailThreadDetailResponse: Codable, Sendable {
    let thread: EmailThreadSummary
    let messages: [EmailMessageItem]
}

struct PackageSummary: Codable, Identifiable, Sendable {
    let id: String
    let trackingNumber: String
    let carrierCode: String
    let carrierName: String
    let customLabel: String?
    let trackingSource: String
    let status: String
    let estimatedDeliveryAt: String?
    let deliveredAt: String?
    let trackingUrl: String?
    let isArchived: Bool
    let lastCheckedAt: String?
    let createdAt: String
}

struct PackagesListResponse: Codable, Sendable {
    let packages: [PackageSummary]
}

struct PackageEventItem: Codable, Identifiable, Sendable {
    let id: Int
    let occurredAt: String
    let status: String
    let description: String
    let location: String?
}

struct PackageDetailResponse: Codable, Sendable {
    let package: PackageSummary
    let events: [PackageEventItem]
}

struct PackageWrapperResponse: Codable, Sendable {
    let package: PackageSummary
}

struct PcMetricPoint: Codable, Sendable {
    let recordedAt: String
    let cpuPct: Double
    let cpuTempC: Double?
    let gpuPct: Double?
    let gpuTempC: Double?
    let gpuVramUsedMb: Int?
    let gpuVramTotalMb: Int?
    let ramUsedMb: Int
    let ramTotalMb: Int
    let diskUsedPct: Double
    let diskReadKbps: Double
    let diskWriteKbps: Double
    let netUpKbps: Double
    let netDownKbps: Double
    let uptimeSec: Int
}

struct PcHostSummary: Codable, Identifiable, Sendable {
    let id: String
    let deviceId: String
    let hostname: String
    let osVersion: String
    let cpuModel: String
    let gpuModel: String
    let ramTotalMb: Int
    let motherboard: String
    let status: String
    let lastHeartbeatAt: String?
    let bootTimeAt: String?
    let latestMetric: PcMetricPoint?
}

struct PcStatusListResponse: Codable, Sendable {
    let hosts: [PcHostSummary]
}

struct PcAnalyticsBucket: Codable, Identifiable, Sendable {
    var id: String { bucketAt }
    let bucketAt: String
    let cpuPctAvg: Double?
    let cpuPctMax: Double?
    let cpuTempCAvg: Double?
    let gpuPctAvg: Double?
    let gpuTempCAvg: Double?
    let ramUsedMbAvg: Double?
    let ramTotalMbAvg: Double?
    let sampleCount: Int
    let isOfflineGap: Bool
}

struct PcAnalyticsSummary: Codable, Sendable {
    let totalBuckets: Int
    let populatedBuckets: Int
    let uptimePctInRange: Double?
    let maxCpuPct: Double?
    let maxCpuTempC: Double?
    let maxGpuTempC: Double?
    let peakRamUsedMb: Double?
}

struct PcAnalyticsResponse: Codable, Sendable {
    let hostId: String
    let range: String
    let bucketIntervalSec: Int
    let from: String
    let to: String
    let points: [PcAnalyticsBucket]
    let summary: PcAnalyticsSummary
}

struct XccMetricPoint: Codable, Sendable {
    let recordedAt: String
    let cpuPct: Double
    let ramUsedMb: Int
    let ramTotalMb: Int
    let swapUsedMb: Int
    let swapTotalMb: Int
    let diskUsedGb: Double
    let diskTotalGb: Double
    let load1m: Double
    let load5m: Double
    let load15m: Double
    let netUpKbps: Double
    let netDownKbps: Double
    let uptimeSec: Int
}

struct XccServiceStatusItem: Codable, Identifiable, Sendable {
    var id: String { unitName }
    let unitName: String
    let activeState: String
    let subState: String
    let updatedAt: String
}

struct XccNodeSummary: Codable, Identifiable, Sendable {
    let id: String
    let deviceId: String
    let name: String
    let hostname: String
    let location: String?
    let osInfo: String
    let instanceType: String
    let cpuCores: Int
    let ramTotalMb: Int
    let diskTotalGb: Double
    let status: String
    let lastHeartbeatAt: String?
    let latestMetric: XccMetricPoint?
    let services: [XccServiceStatusItem]
}

struct XccNodesListResponse: Codable, Sendable {
    let nodes: [XccNodeSummary]
}

struct XccAnalyticsBucket: Codable, Identifiable, Sendable {
    var id: String { bucketAt }
    let bucketAt: String
    let cpuPctAvg: Double?
    let cpuPctMax: Double?
    let ramUsedMbAvg: Double?
    let ramTotalMbAvg: Double?
    let diskUsedGbAvg: Double?
    let diskTotalGbAvg: Double?
    let load1mAvg: Double?
    let sampleCount: Int
    let isOfflineGap: Bool
}

struct XccAnalyticsResponse: Codable, Sendable {
    let nodeId: String
    let range: String
    let bucketIntervalSec: Int
    let from: String
    let to: String
    let points: [XccAnalyticsBucket]
}

struct ChatTurn: Codable, Sendable, Hashable {
    let role: String
    let content: String
}

struct AssistantAction: Codable, Sendable, Hashable {
    let tool: String
    let summary: String
}

/// A PC command the assistant prepared (close an app, shut down...) or a screenshot it took.
struct PendingControl: Codable, Hashable, Sendable {
    let id: String
    let summary: String
}

struct AssistantReply: Codable, Sendable {
    let reply: String
    let actions: [AssistantAction]
    let model: String
    let pending: [PendingControl]?
    let screenshots: [PendingControl]?
}

struct ControlCommandInfo: Codable, Sendable {
    let id: String
    let summary: String
    let status: String
    let message: String?
}

struct NotificationItem: Codable, Identifiable, Sendable {
    let id: String
    let category: String
    let priority: String
    let title: String
    let body: String
    let deepLink: String?
    let readAt: String?
    let createdAt: String
}

struct NotificationsListResponse: Codable, Sendable {
    let notifications: [NotificationItem]
}

struct DeviceSummary: Codable, Identifiable, Sendable {
    let id: String
    let name: String
    let platform: String
    let scopes: [String]
    let lastSeenAt: String?
    let revokedAt: String?
    let createdAt: String
}

struct DevicesListResponse: Codable, Sendable {
    let devices: [DeviceSummary]
}

struct SessionSummary: Codable, Identifiable, Sendable {
    let id: String
    let deviceId: String
    let ipAddress: String?
    let userAgent: String?
    let expiresAt: String
    let revokedAt: String?
    let createdAt: String
}

struct SessionsListResponse: Codable, Sendable {
    let sessions: [SessionSummary]
}

struct PairingInitResponse: Codable, Sendable {
    let pairingCode: String
    let platform: String
    let scopes: [String]
    let expiresAt: String
}

struct WsTicketResponse: Codable, Sendable {
    let ticket: String
    let expiresInSeconds: Int
}

/// metadata is free-form JSON on the server; not decoded (unknown keys are ignored).
struct SecurityAuditEvent: Codable, Identifiable, Sendable {
    let id: Int
    let actorType: String
    let actorId: String?
    let eventType: String
    let ipAddress: String?
    let createdAt: String
}

struct SecurityAuditResponse: Codable, Sendable {
    let events: [SecurityAuditEvent]
}

struct BriefingResponse: Codable, Sendable {
    let summary: String
    let createdAt: String
}

// MARK: - Tasks: reminders (push through ntfy at their time) and scheduled email

struct ReminderItem: Codable, Identifiable, Hashable, Sendable {
    let id: String
    let title: String
    let notes: String?
    let dueAt: String
    let status: String
    let threadId: String?
    let createdAt: String
    let repeats: String?

    enum CodingKeys: String, CodingKey {
        case id, title, notes, dueAt, status, threadId, createdAt
        case repeats = "repeat"
    }
}

struct RemindersResponse: Decodable { let reminders: [ReminderItem] }
struct ReminderEnvelope: Decodable { let reminder: ReminderItem }

struct ScheduledSendItem: Codable, Identifiable, Hashable, Sendable {
    let id: String
    let accountId: String
    let replyToThreadId: String?
    let to: [String]
    let subject: String
    let sendAt: String
    let status: String
    let error: String?
}

struct ScheduledSendsResponse: Decodable { let scheduled: [ScheduledSendItem] }
