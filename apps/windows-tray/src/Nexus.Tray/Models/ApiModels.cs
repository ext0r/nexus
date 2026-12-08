namespace Nexus.Tray.Models;

// Mirrors packages/shared-types: auth, packages, mail, PC and XCC summaries (only the fields this app shows).

public sealed record UserProfile(string Id, string Username, string DisplayName, bool TotpEnabled);

public sealed record AuthTokens(
    string AccessToken,
    string RefreshToken,
    int ExpiresInSeconds,
    string DeviceId,
    string SessionId,
    UserProfile User);

/// <summary>/api/v1/auth/login answers with either tokens or a 2FA challenge.</summary>
public sealed record LoginResponse(
    bool Requires2fa,
    string? ChallengeToken,
    string? AccessToken,
    string? RefreshToken,
    int ExpiresInSeconds,
    string? DeviceId,
    string? SessionId,
    UserProfile? User);

public sealed record PackageSummary(
    string Id,
    string TrackingNumber,
    string CarrierName,
    string? CustomLabel,
    string Status,
    string? EstimatedDeliveryAt,
    string? DeliveredAt,
    string? TrackingUrl,
    bool IsArchived,
    string? LastCheckedAt);

public sealed record PackageEvent(long Id, string OccurredAt, string Status, string Description, string? Location);

public sealed record PackageDetail(PackageSummary Package, IReadOnlyList<PackageEvent> Events);

public sealed record PackageList(IReadOnlyList<PackageSummary> Packages);

public sealed record EmailThreadSummary(
    string Id,
    string Subject,
    string Snippet,
    IReadOnlyList<string> Participants,
    string LastMessageAt,
    int UnreadCount,
    bool IsStarred,
    string Category,
    int MessageCount = 1,
    string? SnoozedUntil = null);

public sealed record ThreadList(IReadOnlyList<EmailThreadSummary> Threads);

public sealed record EmailAttachment(string Id, string Filename, string MimeType, long SizeBytes);

public sealed record EmailMessage(
    string Id,
    string FromAddr,
    IReadOnlyList<string> ToAddrs,
    string Subject,
    string BodyText,
    string? BodyHtmlSanitized,
    string ReceivedAt,
    IReadOnlyList<EmailAttachment> Attachments,
    IReadOnlyList<string>? CcAddrs = null,
    UnsubscribeInfo? Unsubscribe = null)
{
    public IReadOnlyList<string> Cc => CcAddrs ?? [];
}

public sealed record EmailThreadDetail(EmailThreadSummary Thread, IReadOnlyList<EmailMessage> Messages);

public sealed record SecurityEvent(long Id, string EventType, string? IpAddress, string CreatedAt);

public sealed record SecurityEventList(IReadOnlyList<SecurityEvent> Events);

public sealed record NotificationItem(string Id, string Title, string Body, string CreatedAt);

public sealed record Briefing(string Summary, string CreatedAt);

public sealed record PcAnalyticsBucket(string BucketAt, double? CpuPctAvg, double? GpuPctAvg, double? RamUsedMbAvg, double? RamTotalMbAvg, bool IsOfflineGap);

public sealed record PcAnalytics(IReadOnlyList<PcAnalyticsBucket> Points);

public sealed record NotificationList(IReadOnlyList<NotificationItem> Notifications);

public sealed record EmailAccountSummary(
    string Id,
    string Provider,
    string EmailAddress,
    string DisplayName,
    string Status,
    string? LastError,
    string? LastSyncedAt);

public sealed record AccountList(IReadOnlyList<EmailAccountSummary> Accounts);

public sealed record OAuthStart(string Provider, string AuthorizationUrl);

public sealed record PcMetricPoint(
    string RecordedAt,
    double CpuPct,
    double? CpuTempC,
    double? GpuPct,
    double? GpuTempC,
    double? GpuVramUsedMb,
    double? GpuVramTotalMb,
    double RamUsedMb,
    double RamTotalMb,
    double DiskUsedPct,
    double NetUpKbps,
    double NetDownKbps,
    double UptimeSec);

public sealed record PcHostSummary(
    string Id,
    string Hostname,
    string OsVersion,
    string CpuModel,
    string GpuModel,
    string Status,
    string? LastHeartbeatAt,
    PcMetricPoint? LatestMetric,
    string AlertLevel = "ok",
    IReadOnlyList<string>? AlertReasons = null,
    PcAlertThresholds? AlertThresholds = null);

public sealed record PcAlertThresholds(
    double CpuPctWarn, double CpuPctCrit, double RamPctWarn, double RamPctCrit, double DiskPctWarn, double DiskPctCrit,
    double CpuTempWarn, double CpuTempCrit, double GpuTempWarn, double GpuTempCrit);

public sealed record XccAlertThresholds(double CpuPctWarn, double CpuPctCrit, double RamPctWarn, double RamPctCrit, double DiskPctWarn, double DiskPctCrit);

public sealed record PcStatusList(IReadOnlyList<PcHostSummary> Hosts);

public sealed record PcProcessInfo(int Pid, string ProcessName, double CpuPct, double RamMb, double? GpuPct);

public sealed record PcDiskHealthInfo(string Name, string Mount, double TotalGb, double UsedGb, string HealthStatus, double? TemperatureC);

public sealed record PcLiveSnapshot(string? UpdatedAt, IReadOnlyList<PcProcessInfo> Processes, IReadOnlyList<PcDiskHealthInfo> DisksHealth);

public sealed record XccMetricPoint(
    double CpuPct,
    double RamUsedMb,
    double RamTotalMb,
    double DiskUsedGb,
    double DiskTotalGb,
    double Load1m,
    double NetUpKbps,
    double NetDownKbps,
    double UptimeSec);

public sealed record XccServiceStatus(string UnitName, string ActiveState, string SubState);

public sealed record XccNodeSummary(
    string Id,
    string Name,
    string Hostname,
    string? Location,
    string OsInfo,
    int CpuCores,
    string Status,
    string? LastHeartbeatAt,
    XccMetricPoint? LatestMetric,
    IReadOnlyList<XccServiceStatus> Services,
    XccAlertThresholds? AlertThresholds = null,
    bool ActionsReady = false);

public sealed record ServerActionInfo(string Id, string Status, string? Kind = null, string? Unit = null, string? Output = null);
public sealed record ServerActionEnvelope(ServerActionInfo Action);

public sealed record XccNodeList(IReadOnlyList<XccNodeSummary> Nodes);

public sealed record ChatTurn(string Role, string Content);

public sealed record AssistantAction(string Tool, string Summary);

public sealed record PendingControl(string Id, string Summary);

public sealed record AssistantReply(
    string Reply,
    IReadOnlyList<AssistantAction> Actions,
    string Model,
    IReadOnlyList<PendingControl>? Pending,
    IReadOnlyList<PendingControl>? Screenshots);

public sealed record ScreenInfo(int Index, string Name, int Width, int Height, bool Primary);

public sealed record ControlCommandWire(
    string Id,
    string Kind,
    System.Text.Json.JsonElement Screen,
    string? Name,
    string? Action = null,
    string? Url = null,
    string? Browser = null);

public sealed record ControlPoll(IReadOnlyList<ControlCommandWire> Commands);

public sealed record ControlDevice(string DeviceId, string Name, bool Online, string LastSeenAt, IReadOnlyList<ScreenInfo> Screens);

public sealed record ControlDeviceList(IReadOnlyList<ControlDevice> Devices);

public sealed record ControlCommandInfo(string Id, string DeviceName, string Kind, string Summary, string Status, string? Message, bool HasImage);

public sealed record ApiErrorBody(string Code, string Message);

public sealed record ApiErrorEnvelope(ApiErrorBody Error);

public sealed record ProfileInfo(string Username, string DisplayName, string? AvatarUpdatedAt);
public sealed record AvatarPicture(string Mime, string Data, string UpdatedAt);
public sealed record SenderAvatars(IReadOnlyDictionary<string, AvatarPicture> Avatars, IReadOnlyList<string> Pending);

public sealed record UnsubscribeInfo(string? Web, string? Mail);
public sealed record DraftReply(string Draft);
public sealed record DeadlineSuggestion(string Title, string DueAt, string Evidence);
public sealed record DeadlineList(IReadOnlyList<DeadlineSuggestion> Deadlines);
public sealed record ReminderItem(string Id, string Title, string? Notes, string DueAt, string Status, string? ThreadId, string CreatedAt, string? Repeat = null);
public sealed record ScheduledSendItem(string Id, string AccountId, string? ReplyToThreadId, IReadOnlyList<string> To, string Subject, string SendAt, string Status, string? Error);
public sealed record ScheduledSendList(IReadOnlyList<ScheduledSendItem> Scheduled);
public sealed record ReminderList(IReadOnlyList<ReminderItem> Reminders);
public sealed record ReminderEnvelope(ReminderItem Reminder);

// ---- Jarvis (/api/v1/jarvis): server-side conversations, Jobs and approvals ----

public sealed record JarvisConversation(string Id, string? Title, string CreatedAt, string UpdatedAt);

public sealed record JarvisMessage(string Id, string Role, string Content, string? Model, string CreatedAt);

public sealed record JarvisChatReply(JarvisConversation Conversation, JarvisMessage Message, string Model);

public sealed record JarvisConversationList(IReadOnlyList<JarvisConversation> Conversations);

public sealed record JarvisConversationDetail(JarvisConversation Conversation, IReadOnlyList<JarvisMessage> Messages);

public sealed record JarvisJob(
    string Id,
    string Objective,
    string State,
    string? Outcome,
    string? Model,
    string? ConversationId,
    bool DryRun,
    bool PauseRequested,
    string CreatedAt,
    string UpdatedAt,
    string? FinishedAt);

/// <summary>What the server says about the tool, from code: never from the model.</summary>
public sealed record JarvisToolInfo(string Description, string Scope, string? Reversible);

public sealed record JarvisStep(
    string Id,
    int Seq,
    string ToolId,
    System.Text.Json.JsonElement Input,
    string InputDigest,
    string Status,
    bool SideEffect,
    string? ApprovalExpiresAt,
    string? Error,
    bool? Verified,
    string? Reason,
    JarvisToolInfo? Tool);

public sealed record JarvisJobList(IReadOnlyList<JarvisJob> Jobs);

public sealed record JarvisJobDetail(JarvisJob Job, IReadOnlyList<JarvisStep> Steps);

public sealed record JarvisJobEnvelope(JarvisJob Job);
