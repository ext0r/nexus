namespace Nexus.Tray.Models;

// Mirrors packages/shared-types (AuthTokensResponse, LoginResponse, PackageSummary, EmailThreadSummary).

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

public sealed record PackageList(IReadOnlyList<PackageSummary> Packages);

public sealed record EmailThreadSummary(
    string Id,
    string Subject,
    string Snippet,
    IReadOnlyList<string> Participants,
    string LastMessageAt,
    int UnreadCount,
    bool IsStarred,
    string Category);

public sealed record ThreadList(IReadOnlyList<EmailThreadSummary> Threads);

public sealed record ApiErrorBody(string Code, string Message);

public sealed record ApiErrorEnvelope(ApiErrorBody Error);
