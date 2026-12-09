using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Nexus.Tray.Models;

namespace Nexus.Tray.Services;

public sealed class NexusApiException(int status, string code, string message) : Exception(message)
{
    public int Status { get; } = status;
    public string Code { get; } = code;
}

public abstract record SignInStep;
public sealed record SignedIn(AuthTokens Tokens) : SignInStep;
public sealed record NeedsTwoFactor(string ChallengeToken) : SignInStep;

/// <summary>
/// Talks to the Nexus API as an interactive client. The access token lives only in memory;
/// the refresh token rotates on every refresh and each new one is handed to <see cref="RefreshTokenRotated"/>
/// so it can be persisted (reusing an old one makes the server revoke the whole session family).
/// </summary>
public sealed class NexusApiClient : IDisposable
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private readonly HttpClient _http;
    private readonly SemaphoreSlim _refreshLock = new(1, 1);
    private string? _accessToken;
    private string? _refreshToken;
    private AuthTokens? _lastTokens;

    public NexusApiClient(Uri serverUrl, HttpMessageHandler? handler = null)
    {
        ServerUrl = ValidateServerUrl(serverUrl);
        _http = handler is null ? new HttpClient() : new HttpClient(handler);
        _http.BaseAddress = ServerUrl;
        _http.Timeout = Timeout.InfiniteTimeSpan; // per call instead: 20 s normally, longer for the assistant
        _http.DefaultRequestHeaders.UserAgent.ParseAdd("NexusTray/1.0");
    }

    public Uri ServerUrl { get; }

    public event Action<string>? RefreshTokenRotated;

    /// <summary>Only https is allowed, except for a loopback address during local development.</summary>
    public static Uri ValidateServerUrl(Uri url)
    {
        if (!url.IsAbsoluteUri)
            throw new ArgumentException("Server URL must be absolute.", nameof(url));
        var isLoopback = url.IsLoopback;
        if (url.Scheme != Uri.UriSchemeHttps && !(isLoopback && url.Scheme == Uri.UriSchemeHttp))
            throw new ArgumentException("Server URL must use https.", nameof(url));
        return new Uri(url.GetLeftPart(UriPartial.Authority) + "/");
    }

    public void UseRefreshToken(string refreshToken) => _refreshToken = refreshToken;

    public async Task<SignInStep> SignInAsync(string username, string password, CancellationToken ct = default)
    {
        var body = new { username, password, deviceName = DeviceName, platform = "windows_desktop" };
        var res = await SendAsync<LoginResponse>(HttpMethod.Post, "api/v1/auth/login", body, authorized: false, ct);
        if (res.Requires2fa)
            return new NeedsTwoFactor(res.ChallengeToken ?? throw new NexusApiException(500, "BAD_RESPONSE", "Missing 2FA challenge."));

        var tokens = new AuthTokens(res.AccessToken!, res.RefreshToken!, res.ExpiresInSeconds, res.DeviceId!, res.SessionId!, res.User!);
        Adopt(tokens);
        return new SignedIn(tokens);
    }

    public async Task<AuthTokens> VerifyTwoFactorAsync(string challengeToken, string code, CancellationToken ct = default)
    {
        var body = new { challengeToken, code, deviceName = DeviceName, platform = "windows_desktop" };
        var tokens = await SendAsync<AuthTokens>(HttpMethod.Post, "api/v1/auth/2fa/verify", body, authorized: false, ct);
        Adopt(tokens);
        return tokens;
    }

    /// <summary>Restores a saved session; returns false when the refresh token is no longer accepted.</summary>
    public async Task<UserProfile?> ResumeAsync(CancellationToken ct = default)
    {
        try
        {
            return (await RefreshAsync(ct)).User;
        }
        catch (NexusApiException ex) when (ex.Status == 401)
        {
            return null;
        }
    }

    public Task<PackageList> GetPackagesAsync(CancellationToken ct = default) =>
        SendAsync<PackageList>(HttpMethod.Get, "api/v1/packages?archived=false&limit=50", null, authorized: true, ct);

    public Task<PackageDetail> GetPackageAsync(string id, CancellationToken ct = default) =>
        SendAsync<PackageDetail>(HttpMethod.Get, "api/v1/packages/" + Uri.EscapeDataString(id), null, authorized: true, ct);

    /// <summary>
    /// Threads in one folder (<paramref name="folder"/> is a query fragment such as "archived=true" or "category=finance");
    /// with a search term, every account's mail including archived.
    /// </summary>
    public Task<ThreadList> GetThreadsAsync(string? search = null, string folder = "archived=false", CancellationToken ct = default) =>
        SendAsync<ThreadList>(HttpMethod.Get, string.IsNullOrWhiteSpace(search)
            ? "api/v1/mail/threads?limit=100&" + folder
            : "api/v1/mail/threads?limit=100&q=" + Uri.EscapeDataString(search.Trim()), null, authorized: true, ct);

    /// <summary>Sends as one of the owner's accounts; only ever called from a Send button.</summary>
    public Task<JsonElement> SendMailAsync(object message, CancellationToken ct = default) =>
        SendAsync<JsonElement>(HttpMethod.Post, "api/v1/mail/send", message, authorized: true, ct);

    /// <summary>Moves the thread to Gmail/Outlook trash and removes it from Nexus.</summary>
    public Task<JsonElement> DeleteThreadAsync(string id, CancellationToken ct = default) =>
        SendAsync<JsonElement>(HttpMethod.Delete, "api/v1/mail/threads/" + Uri.EscapeDataString(id), null, authorized: true, ct);

    public Task<SecurityEventList> GetSecurityEventsAsync(CancellationToken ct = default) =>
        SendAsync<SecurityEventList>(HttpMethod.Get, "api/v1/security/audit?limit=6", null, authorized: true, ct);

    /// <summary>The latest morning briefing, stored as an ai_summary notification.</summary>
    public Task<NotificationList> GetLatestSummaryAsync(CancellationToken ct = default) =>
        SendAsync<NotificationList>(HttpMethod.Get, "api/v1/notifications?category=ai_summary&limit=1", null, authorized: true, ct);

    /// <summary>A short briefing written now; the server runs it read-only, so it can never act on anything.</summary>
    public async Task<Briefing> GetBriefingAsync(CancellationToken ct = default)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(120));
        return await SendAsync<Briefing>(HttpMethod.Post, "api/v1/ai/briefing", new { }, authorized: true, timeout.Token);
    }

    /// <summary>The read-only AI summary of one conversation; the server caches it until a new message arrives.</summary>
    public async Task<Briefing> GetThreadSummaryAsync(string threadId, CancellationToken ct = default)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(90));
        return await SendAsync<Briefing>(HttpMethod.Post, $"api/v1/mail/threads/{Uri.EscapeDataString(threadId)}/summary", new { }, authorized: true, timeout.Token);
    }

    /// <summary>Bucketed history of the first PC, for the Home load chart.</summary>
    public Task<PcAnalytics> GetPcAnalyticsAsync(string range = "1h", CancellationToken ct = default) =>
        SendAsync<PcAnalytics>(HttpMethod.Get, "api/v1/pc/analytics?range=" + range, null, authorized: true, ct);

    public Task<EmailThreadDetail> GetThreadAsync(string id, CancellationToken ct = default) =>
        SendAsync<EmailThreadDetail>(HttpMethod.Get, "api/v1/mail/threads/" + Uri.EscapeDataString(id), null, authorized: true, ct);

    /// <summary>Read, star or archive; the server mirrors the change to Gmail or Outlook.</summary>
    public Task<JsonElement> UpdateThreadAsync(string id, object patch, CancellationToken ct = default) =>
        SendAsync<JsonElement>(HttpMethod.Patch, "api/v1/mail/threads/" + Uri.EscapeDataString(id), patch, authorized: true, ct);

    public Task<byte[]> DownloadAttachmentAsync(string id, CancellationToken ct = default) =>
        GetBytesAsync($"api/v1/mail/attachments/{Uri.EscapeDataString(id)}/download", "The attachment could not be downloaded.", ct);

    public Task<PcStatusList> GetPcStatusAsync(CancellationToken ct = default) =>
        SendAsync<PcStatusList>(HttpMethod.Get, "api/v1/pc/status", null, authorized: true, ct);

    public Task<PcLiveSnapshot> GetPcLiveAsync(string hostId, CancellationToken ct = default) =>
        SendAsync<PcLiveSnapshot>(HttpMethod.Get, "api/v1/pc/processes?hostId=" + Uri.EscapeDataString(hostId), null, authorized: true, ct);

    public Task<XccNodeList> GetServersAsync(CancellationToken ct = default) =>
        SendAsync<XccNodeList>(HttpMethod.Get, "api/v1/xcc/nodes", null, authorized: true, ct);

    public Task<AccountList> GetMailAccountsAsync(CancellationToken ct = default) =>
        SendAsync<AccountList>(HttpMethod.Get, "api/v1/mail/accounts", null, authorized: true, ct);

    /// <summary>Starts Gmail or Outlook sign-in; the returned URL is opened in the browser and lands back on the web console.</summary>
    public Task<OAuthStart> StartMailOAuthAsync(string provider, CancellationToken ct = default) =>
        SendAsync<OAuthStart>(HttpMethod.Post, "api/v1/mail/accounts/oauth/" + Uri.EscapeDataString(provider) + "/start", new { }, authorized: true, ct);

    public Task<JsonElement> SyncMailAccountAsync(string accountId, CancellationToken ct = default) =>
        SendAsync<JsonElement>(HttpMethod.Post, "api/v1/mail/accounts/" + Uri.EscapeDataString(accountId) + "/sync", new { }, authorized: true, ct);

    public Task<JsonElement> AddPackageAsync(string trackingNumber, string? label, CancellationToken ct = default) =>
        SendAsync<JsonElement>(HttpMethod.Post, "api/v1/packages",
            string.IsNullOrWhiteSpace(label) ? new { trackingNumber } : new { trackingNumber, customLabel = label.Trim() },
            authorized: true, ct);

    /// <summary>The Nexus assistant; one answer can take several model round trips, so it gets its own long timeout.</summary>
    public Task<SenderAvatars> GetSenderAvatarsAsync(IEnumerable<string> emails, CancellationToken ct = default) =>
        SendAsync<SenderAvatars>(HttpMethod.Get, "api/v1/mail/sender-avatars?emails=" + Uri.EscapeDataString(string.Join(",", emails)), null, authorized: true, ct);

    public Task<ServerActionEnvelope> StartServerActionAsync(string nodeId, string kind, string unit, bool confirmed, CancellationToken ct = default) =>
        SendAsync<ServerActionEnvelope>(HttpMethod.Post, $"api/v1/xcc/nodes/{Uri.EscapeDataString(nodeId)}/actions", new { kind, unit, confirmed }, authorized: true, ct);

    public Task<ServerActionEnvelope> GetServerActionAsync(string id, CancellationToken ct = default) =>
        SendAsync<ServerActionEnvelope>(HttpMethod.Get, $"api/v1/xcc/actions/{Uri.EscapeDataString(id)}", null, authorized: true, ct);

    public Task<JsonElement> SnoozeThreadAsync(string id, DateTimeOffset? until, CancellationToken ct = default) =>
        SendAsync<JsonElement>(HttpMethod.Put, $"api/v1/mail/threads/{Uri.EscapeDataString(id)}/snooze", new { until = until?.ToUniversalTime().ToString("o") }, authorized: true, ct);

    public Task<DraftReply> DraftReplyAsync(string threadId, string? instructions, CancellationToken ct = default) =>
        SendAsync<DraftReply>(HttpMethod.Post, $"api/v1/mail/threads/{Uri.EscapeDataString(threadId)}/draft",
            string.IsNullOrWhiteSpace(instructions) ? new { } : new { instructions }, authorized: true, ct);

    public Task<DeadlineList> FindDeadlinesAsync(string threadId, CancellationToken ct = default) =>
        SendAsync<DeadlineList>(HttpMethod.Post, $"api/v1/mail/threads/{Uri.EscapeDataString(threadId)}/deadlines",
            new { timeZone = IanaZone() }, authorized: true, ct);

    private static string IanaZone() => TimeZoneInfo.TryConvertWindowsIdToIanaId(TimeZoneInfo.Local.Id, out var iana) ? iana : "UTC";

    public Task<ReminderList> GetRemindersAsync(CancellationToken ct = default) =>
        SendAsync<ReminderList>(HttpMethod.Get, "api/v1/reminders", null, authorized: true, ct);

    public Task<ReminderEnvelope> CreateReminderAsync(string title, DateTimeOffset dueAt, string? threadId = null, string? notes = null, string? repeat = null, CancellationToken ct = default)
    {
        var body = new Dictionary<string, object?> { ["title"] = title, ["dueAt"] = dueAt.ToUniversalTime().ToString("o"), ["notes"] = notes };
        if (threadId is not null) body["threadId"] = threadId;
        if (repeat is not null) { body["repeat"] = repeat; body["timeZone"] = IanaZone(); }
        return SendAsync<ReminderEnvelope>(HttpMethod.Post, "api/v1/reminders", body, authorized: true, ct);
    }

    public Task<ReminderEnvelope> StopRepeatingAsync(string id, CancellationToken ct = default) =>
        SendAsync<ReminderEnvelope>(HttpMethod.Patch, $"api/v1/reminders/{Uri.EscapeDataString(id)}", new Dictionary<string, object?> { ["repeat"] = null }, authorized: true, ct);

    public Task<ScheduledSendList> GetScheduledAsync(CancellationToken ct = default) =>
        SendAsync<ScheduledSendList>(HttpMethod.Get, "api/v1/mail/scheduled", null, authorized: true, ct);

    public Task<JsonElement> CancelScheduledAsync(string id, CancellationToken ct = default) =>
        SendAsync<JsonElement>(HttpMethod.Delete, $"api/v1/mail/scheduled/{Uri.EscapeDataString(id)}", null, authorized: true, ct);

    public Task<ReminderEnvelope> UpdateReminderAsync(string id, object patch, CancellationToken ct = default) =>
        SendAsync<ReminderEnvelope>(HttpMethod.Patch, $"api/v1/reminders/{Uri.EscapeDataString(id)}", patch, authorized: true, ct);

    public Task<JsonElement> DeleteReminderAsync(string id, CancellationToken ct = default) =>
        SendAsync<JsonElement>(HttpMethod.Delete, $"api/v1/reminders/{Uri.EscapeDataString(id)}", null, authorized: true, ct);

    public Task<JsonElement> SetPcThresholdsAsync(string hostId, PcAlertThresholds t, CancellationToken ct = default) =>
        SendAsync<JsonElement>(HttpMethod.Patch, $"api/v1/pc/hosts/{Uri.EscapeDataString(hostId)}/thresholds", t, authorized: true, ct);

    public Task<JsonElement> SetServerThresholdsAsync(string nodeId, XccAlertThresholds t, CancellationToken ct = default) =>
        SendAsync<JsonElement>(HttpMethod.Patch, $"api/v1/xcc/nodes/{Uri.EscapeDataString(nodeId)}/thresholds", t, authorized: true, ct);

    public Task<ProfileInfo> GetProfileAsync(CancellationToken ct = default) =>
        SendAsync<ProfileInfo>(HttpMethod.Get, "api/v1/profile", null, authorized: true, ct);

    public Task<JsonElement> SetDisplayNameAsync(string displayName, CancellationToken ct = default) =>
        SendAsync<JsonElement>(HttpMethod.Patch, "api/v1/profile", new { displayName }, authorized: true, ct);

    public Task<AvatarPicture> GetAvatarAsync(CancellationToken ct = default) =>
        SendAsync<AvatarPicture>(HttpMethod.Get, "api/v1/profile/avatar", null, authorized: true, ct);

    public Task<JsonElement> SetAvatarAsync(byte[] image, CancellationToken ct = default) =>
        SendAsync<JsonElement>(HttpMethod.Put, "api/v1/profile/avatar", new { data = Convert.ToBase64String(image) }, authorized: true, ct);

    public Task<JsonElement> RemoveAvatarAsync(CancellationToken ct = default) =>
        SendAsync<JsonElement>(HttpMethod.Delete, "api/v1/profile/avatar", null, authorized: true, ct);

    /// <summary>byVoice: asked by speaking to Jarvis, so the server answers with the Jarvis model (GPT) instead of Qwen.</summary>
    public async Task<AssistantReply> ChatAsync(IReadOnlyList<ChatTurn> turns, bool byVoice = false, CancellationToken ct = default)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(120));
        var body = new { messages = turns, timeZone = IanaZone(), channel = byVoice ? "voice" : "text" };
        return await SendAsync<AssistantReply>(HttpMethod.Post, "api/v1/ai/chat", body, authorized: true, timeout.Token);
    }

    // ---- Jarvis: history, memory, Jobs and approvals all live on the server; the app only shows them ----

    /// <summary>One Jarvis turn; the server keeps the history, so the same conversation continues on the web and the phone.</summary>
    public async Task<JarvisChatReply> JarvisChatAsync(string message, string? conversationId, CancellationToken ct = default)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(120));
        object body = conversationId is null ? new { message, timeZone = IanaZone() } : new { message, conversationId, timeZone = IanaZone() };
        return await SendAsync<JarvisChatReply>(HttpMethod.Post, "api/v1/jarvis/chat", body, authorized: true, timeout.Token);
    }

    public Task<JarvisConversationList> GetJarvisConversationsAsync(int limit = 20, CancellationToken ct = default) =>
        SendAsync<JarvisConversationList>(HttpMethod.Get, "api/v1/jarvis/conversations?limit=" + limit, null, authorized: true, ct);

    public Task<JarvisConversationDetail> GetJarvisConversationAsync(string id, CancellationToken ct = default) =>
        SendAsync<JarvisConversationDetail>(HttpMethod.Get, "api/v1/jarvis/conversations/" + Uri.EscapeDataString(id), null, authorized: true, ct);

    public Task<JarvisJobList> GetJobsAsync(int limit = 30, CancellationToken ct = default) =>
        SendAsync<JarvisJobList>(HttpMethod.Get, "api/v1/jarvis/jobs?limit=" + limit, null, authorized: true, ct);

    public Task<JarvisJobDetail> GetJobAsync(string id, CancellationToken ct = default) =>
        SendAsync<JarvisJobDetail>(HttpMethod.Get, "api/v1/jarvis/jobs/" + Uri.EscapeDataString(id), null, authorized: true, ct);

    public Task<JarvisJobEnvelope> CreateJobAsync(string objective, string? conversationId = null, CancellationToken ct = default) =>
        SendAsync<JarvisJobEnvelope>(HttpMethod.Post, "api/v1/jarvis/jobs",
            conversationId is null ? new { objective } : new { objective, conversationId }, authorized: true, ct);

    /// <summary>The server decides: it checks the step is still waiting, unexpired and unchanged (inputDigest) before it counts.</summary>
    public Task<JsonElement> DecideStepAsync(string jobId, string stepId, bool approve, string inputDigest, CancellationToken ct = default) =>
        SendAsync<JsonElement>(HttpMethod.Post, $"api/v1/jarvis/jobs/{Uri.EscapeDataString(jobId)}/approve", new { stepId, approve, inputDigest }, authorized: true, ct);

    // ---- M6 parity: memory (with dreaming proposals), skills and activity; the server decides everything ----
    public Task<JsonElement> JarvisGetAsync(string path, CancellationToken ct = default) =>
        SendAsync<JsonElement>(HttpMethod.Get, "api/v1/jarvis/" + path, null, authorized: true, ct);
    public Task<JsonElement> JarvisSendAsync(HttpMethod method, string path, object? body = null, CancellationToken ct = default) =>
        SendAsync<JsonElement>(method, "api/v1/jarvis/" + path, body, authorized: true, ct);

    /// <summary>action: pause, resume or cancel. All take effect between steps.</summary>
    public Task<JsonElement> JobActionAsync(string jobId, string action, CancellationToken ct = default) =>
        SendAsync<JsonElement>(HttpMethod.Post, $"api/v1/jarvis/jobs/{Uri.EscapeDataString(jobId)}/{action}", null, authorized: true, ct);

    /// <summary>Cancels every unfinished Job of the owner.</summary>
    /// <summary>Enrolls this PC as the Jarvis desktop companion with a fresh 2FA code; the token comes back once.</summary>
    public Task<JsonElement> EnrollCompanionAsync(string code, string machineId, string name, string publicKey, CancellationToken ct = default) =>
        SendAsync<JsonElement>(HttpMethod.Post, "api/v1/jarvis/companion/enroll", new { code, deviceId = machineId, name, publicKey }, authorized: true, ct);

    /// <summary>Revokes one device credential (Security Center); used to remove the companion from this PC.</summary>
    public Task<JsonElement> RevokeDeviceAsync(string deviceRowId, CancellationToken ct = default) =>
        SendAsync<JsonElement>(HttpMethod.Delete, "api/v1/security/devices/" + Uri.EscapeDataString(deviceRowId), null, authorized: true, ct);

    public Task<JsonElement> StopAllJobsAsync(CancellationToken ct = default) =>
        SendAsync<JsonElement>(HttpMethod.Post, "api/v1/jarvis/stop", null, authorized: true, ct);

    /// <summary>The spoken question (16 kHz WAV) as text, transcribed by the server (ElevenLabs Scribe).</summary>
    public async Task<string> TranscribeAsync(byte[] wav, CancellationToken ct = default)
    {
        if (_accessToken is null) await RefreshAsync(ct);
        for (var attempt = 0; ; attempt++)
        {
            using var content = new ByteArrayContent(wav);
            content.Headers.ContentType = new MediaTypeHeaderValue("audio/wav");
            using var request = new HttpRequestMessage(HttpMethod.Post, "api/v1/voice/transcribe") { Content = content };
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _accessToken);
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(TimeSpan.FromSeconds(45));
            using var response = await _http.SendAsync(request, timeout.Token);
            if (response.StatusCode == HttpStatusCode.Unauthorized && attempt == 0) { await RefreshAsync(ct); continue; }
            if (!response.IsSuccessStatusCode) throw new NexusApiException((int)response.StatusCode, "TRANSCRIBE_FAILED", "Jarvis couldn't make out the question.");
            using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
            return doc.RootElement.TryGetProperty("text", out var t) ? (t.GetString() ?? "").Trim() : "";
        }
    }

    /// <summary>
    /// Jarvis' ElevenLabs voice, rendered by the server so the voice key never reaches this PC: a WAV with Jarvis's synthetic
    /// colour, or an MP3 from a server that predates it. Tell them apart with <see cref="IsWav"/>.
    /// </summary>
    public async Task<byte[]> SpeakAsync(string text, CancellationToken ct = default)
    {
        if (_accessToken is null) await RefreshAsync(ct);
        for (var attempt = 0; ; attempt++)
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, "api/v1/voice/speak?format=wav") { Content = JsonContent.Create(new { text }, options: Json) };
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _accessToken);
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(TimeSpan.FromSeconds(30));
            using var response = await _http.SendAsync(request, timeout.Token);
            if (response.StatusCode == HttpStatusCode.Unauthorized && attempt == 0) { await RefreshAsync(ct); continue; }
            if (!response.IsSuccessStatusCode) throw new NexusApiException((int)response.StatusCode, "VOICE_FAILED", "The Jarvis voice is unavailable right now.");
            return await response.Content.ReadAsByteArrayAsync(ct);
        }
    }

    public static bool IsWav(byte[] audio) => audio.Length > 12 && audio[0] == (byte)'R' && audio[1] == (byte)'I' && audio[2] == (byte)'F' && audio[3] == (byte)'F';

    // ---------- remote control ----------

    public Task<ControlPoll> PollControlAsync(string deviceId, string name, IReadOnlyList<ScreenInfo> screens, CancellationToken ct = default) =>
        SendAsync<ControlPoll>(HttpMethod.Post, "api/v1/control/poll", new { deviceId, name, screens }, authorized: true, ct);

    public Task<JsonElement> ReportControlAsync(string id, string deviceId, bool ok, string message, string? imageJpegBase64, CancellationToken ct = default) =>
        SendAsync<JsonElement>(HttpMethod.Post, $"api/v1/control/commands/{Uri.EscapeDataString(id)}/result",
            imageJpegBase64 is null ? new { deviceId, ok, message } : new { deviceId, ok, message, imageJpegBase64 }, authorized: true, ct);

    public Task<ControlDeviceList> GetControlDevicesAsync(CancellationToken ct = default) =>
        SendAsync<ControlDeviceList>(HttpMethod.Get, "api/v1/control/devices", null, authorized: true, ct);

    /// <summary>A button press in this app; the press is the confirmation.</summary>
    public Task<ControlCommandInfo> SendControlAsync(string deviceId, string kind, object? screen = null, string? name = null, CancellationToken ct = default) =>
        SendAsync<ControlCommandInfo>(HttpMethod.Post, "api/v1/control/commands",
            new Dictionary<string, object?> { ["deviceId"] = deviceId, ["kind"] = kind, ["screen"] = screen, ["name"] = name }
                .Where(kv => kv.Value is not null).ToDictionary(), authorized: true, ct);

    public Task<ControlCommandInfo> GetControlAsync(string id, CancellationToken ct = default) =>
        SendAsync<ControlCommandInfo>(HttpMethod.Get, "api/v1/control/commands/" + Uri.EscapeDataString(id), null, authorized: true, ct);

    public Task<ControlCommandInfo> DecideControlAsync(string id, bool confirm, CancellationToken ct = default) =>
        SendAsync<ControlCommandInfo>(HttpMethod.Post, $"api/v1/control/commands/{Uri.EscapeDataString(id)}/{(confirm ? "confirm" : "cancel")}", null, authorized: true, ct);

    public Task<byte[]> GetControlImageAsync(string id, CancellationToken ct = default) =>
        GetBytesAsync($"api/v1/control/commands/{Uri.EscapeDataString(id)}/image", "The screenshot is no longer available.", ct);

    private async Task<byte[]> GetBytesAsync(string path, string missing, CancellationToken ct)
    {
        if (_accessToken is null) await RefreshAsync(ct);
        for (var attempt = 0; ; attempt++)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, path);
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _accessToken);
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(TimeSpan.FromSeconds(30));
            using var response = await _http.SendAsync(request, timeout.Token);
            if (response.StatusCode == HttpStatusCode.Unauthorized && attempt == 0) { await RefreshAsync(ct); continue; }
            if (!response.IsSuccessStatusCode) throw new NexusApiException((int)response.StatusCode, "DOWNLOAD_FAILED", missing);
            return await response.Content.ReadAsByteArrayAsync(ct);
        }
    }

    public async Task SignOutAsync(CancellationToken ct = default)
    {
        try
        {
            if (_accessToken is not null)
                await SendAsync<JsonElement>(HttpMethod.Post, "api/v1/auth/logout", new { }, authorized: true, ct);
        }
        catch (Exception)
        {
            // signing out locally must succeed even when the server is unreachable
        }
        _accessToken = null;
        _refreshToken = null;
        _lastTokens = null;
    }

    private static string DeviceName => $"Nexus Tray ({Environment.MachineName})";

    private void Adopt(AuthTokens tokens)
    {
        _lastTokens = tokens;
        _accessToken = tokens.AccessToken;
        _refreshToken = tokens.RefreshToken;
        RefreshTokenRotated?.Invoke(tokens.RefreshToken);
    }

    private async Task<AuthTokens> RefreshAsync(CancellationToken ct)
    {
        var tokenAtStart = _refreshToken;
        await _refreshLock.WaitAsync(ct);
        try
        {
            // another caller already rotated it while we waited: use theirs, never refresh twice
            if (_refreshToken != tokenAtStart && _lastTokens is not null)
                return _lastTokens;
            if (_refreshToken is null)
                throw new NexusApiException(401, "NO_SESSION", "Not signed in.");

            var tokens = await SendAsync<AuthTokens>(HttpMethod.Post, "api/v1/auth/refresh", new { refreshToken = _refreshToken }, authorized: false, ct);
            Adopt(tokens);
            return tokens;
        }
        finally
        {
            _refreshLock.Release();
        }
    }

    private async Task<T> SendAsync<T>(HttpMethod method, string path, object? body, bool authorized, CancellationToken ct)
    {
        if (authorized && _accessToken is null)
            await RefreshAsync(ct);

        var response = await SendOnceAsync(method, path, body, authorized, ct);
        if (authorized && response.StatusCode == HttpStatusCode.Unauthorized)
        {
            response.Dispose();
            await RefreshAsync(ct);
            response = await SendOnceAsync(method, path, body, authorized, ct);
        }

        using (response)
        {
            if (!response.IsSuccessStatusCode)
            {
                ApiErrorEnvelope? envelope = null;
                try { envelope = await response.Content.ReadFromJsonAsync<ApiErrorEnvelope>(Json, ct); }
                catch (JsonException) { }
                throw new NexusApiException(
                    (int)response.StatusCode,
                    envelope?.Error.Code ?? "HTTP_" + (int)response.StatusCode,
                    envelope?.Error.Message ?? $"Request failed ({(int)response.StatusCode}).");
            }
            return (await response.Content.ReadFromJsonAsync<T>(Json, ct))!;
        }
    }

    private async Task<HttpResponseMessage> SendOnceAsync(HttpMethod method, string path, object? body, bool authorized, CancellationToken ct)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        // model calls set their own longer deadline (a Jarvis turn may fall back through several providers)
        if (!path.StartsWith("api/v1/ai/", StringComparison.Ordinal) && path != "api/v1/jarvis/chat") deadline.CancelAfter(TimeSpan.FromSeconds(20));
        var request = new HttpRequestMessage(method, path);
        if (body is not null) request.Content = JsonContent.Create(body, options: Json);
        if (authorized && _accessToken is not null)
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _accessToken);
        try
        {
            return await _http.SendAsync(request, deadline.Token);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            throw new TaskCanceledException("The server took too long to answer.");
        }
    }

    public void Dispose()
    {
        _http.Dispose();
        _refreshLock.Dispose();
    }
}
