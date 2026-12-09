using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Nexus.Tray.Models;

namespace Nexus.Tray.Services;

/// <summary>The desktop companion's own credential (companion:desktop), never the owner's session.</summary>
public sealed record CompanionCredential(string Token, string DeviceRowId, DateTimeOffset ExpiresAt, string ServerUrl);

/// <summary>DPAPI for the current Windows user, with its own entropy, so the session store and this never mix.</summary>
public sealed class CompanionCredentialStore(string filePath)
{
    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("Nexus.Tray.Companion.v1");

    public static string DefaultPath => Path.Combine(Services.AppPaths.Data, "companion.bin");

    public void Save(CompanionCredential c)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(filePath)!);
        var temp = filePath + ".tmp";
        File.WriteAllBytes(temp, ProtectedData.Protect(JsonSerializer.SerializeToUtf8Bytes(c), Entropy, DataProtectionScope.CurrentUser));
        File.Move(temp, filePath, overwrite: true);
    }

    public CompanionCredential? Load()
    {
        if (!File.Exists(filePath)) return null;
        try { return JsonSerializer.Deserialize<CompanionCredential>(ProtectedData.Unprotect(File.ReadAllBytes(filePath), Entropy, DataProtectionScope.CurrentUser)); }
        catch (Exception ex) when (ex is CryptographicException or JsonException) { Clear(); return null; }
    }

    public void Clear()
    {
        if (File.Exists(filePath)) File.Delete(filePath);
    }
}

public sealed record CompanionCommand(string Id, string JobId, string Key, string Kind, JsonElement Input, string State, int Attempt);
public sealed record CompanionCommandList(IReadOnlyList<CompanionCommand> Commands);
public sealed record CompanionStatus(string DeviceId, string Name, DateTimeOffset ExpiresAt, DateTimeOffset RotateFrom);
public sealed record CompanionRotated(string Token, DateTimeOffset ExpiresAt);
public sealed record CommandOutcome(bool Ok, object? Result, string? Error);
public sealed record WsTicket(string Ticket, int ExpiresInSeconds, int Protocol);

/// <summary>The PC's side of the command protocol (docs/JARVIS_DESKTOP_COMPANION.md, D2 state machine).</summary>
public interface ICompanionApi
{
    Task<IReadOnlyList<CompanionCommand>> PollAsync(CancellationToken ct);
    /// <summary>attempt: the delivery this PC was handed; a newer delivery of the same command answers 409 COMMAND_STALE_DELIVERY.</summary>
    Task AckAsync(string id, int attempt, CancellationToken ct);
    /// <summary>Throws NexusApiException 409 when the server says do not start.</summary>
    Task StartAsync(string id, int attempt, CancellationToken ct);
    Task ResultAsync(string id, CommandOutcome outcome, CancellationToken ct);
    Task DeclineAsync(string id, int attempt, string reason, CancellationToken ct);
    Task<string> ReconcileAsync(string id, int attempt, string journal, CommandOutcome? outcome, CancellationToken ct);
    Task<CompanionStatus> StatusAsync(CancellationToken ct);
    Task<CompanionRotated> RotateAsync(CancellationToken ct);
    /// <summary>Emergency stop from this PC: the server cancels the owner's Jobs. Returns how many.</summary>
    Task<int> EmergencyStopAsync(CancellationToken ct);
    /// <summary>
    /// D4: the screenshot of this delivery of a running pc_screenshot command, once, over HTTPS (far over the socket's
    /// message size). The server checks and analyses it and records the outcome itself; it keeps no image.
    /// </summary>
    Task UploadScreenshotAsync(string id, int attempt, byte[] jpeg, int? screen, CancellationToken ct);
}

/// <summary>
/// Calls /jarvis/companion/* over HTTPS (the polling transport) with the companion token, this machine's id, and a
/// signature of every request by the machine key. Separate from NexusApiClient on purpose: it never refreshes the
/// owner's session.
/// </summary>
public sealed class CompanionClient : ICompanionApi, IDisposable
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web) { DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull };
    private readonly HttpClient _http;
    private readonly CompanionMachineKey _key;
    private string _token;

    public CompanionClient(Uri serverUrl, string token, string machineId, CompanionMachineKey key, HttpMessageHandler? handler = null)
    {
        _key = key;
        _http = handler is null ? new HttpClient() : new HttpClient(handler);
        _http.BaseAddress = NexusApiClient.ValidateServerUrl(serverUrl);
        _http.Timeout = TimeSpan.FromSeconds(20);
        _http.DefaultRequestHeaders.UserAgent.ParseAdd("NexusTray-Companion/1.0");
        _http.DefaultRequestHeaders.Add("X-Nexus-Device-Id", machineId);
        _token = token;
    }

    public void UseToken(string token) => _token = token;
    public Uri BaseAddress => _http.BaseAddress!;

    private async Task<T> SendAsync<T>(string path, object? body, CancellationToken ct, HttpMethod? method = null)
    {
        method ??= HttpMethod.Post;
        using var request = new HttpRequestMessage(method, "api/v1/jarvis/companion/" + path);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _token);
        // the exact bytes sent are the bytes signed
        var bytes = method == HttpMethod.Post ? JsonSerializer.SerializeToUtf8Bytes(body ?? new { }, Json) : [];
        if (method == HttpMethod.Post)
        {
            request.Content = new ByteArrayContent(bytes);
            request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
        }
        var ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds().ToString(System.Globalization.CultureInfo.InvariantCulture);
        var pathAndQuery = new Uri(_http.BaseAddress!, request.RequestUri!).PathAndQuery;
        request.Headers.Add("X-Nexus-Timestamp", ts);
        request.Headers.Add("X-Nexus-Signature", Convert.ToBase64String(_key.Sign(CompanionMachineKey.RequestMessage(ts, method.Method, pathAndQuery, bytes))));
        using var response = await _http.SendAsync(request, ct);
        if (!response.IsSuccessStatusCode)
        {
            ApiErrorEnvelope? envelope = null;
            try { envelope = await response.Content.ReadFromJsonAsync<ApiErrorEnvelope>(Json, ct); } catch (JsonException) { }
            throw new NexusApiException((int)response.StatusCode, envelope?.Error.Code ?? "HTTP_" + (int)response.StatusCode, envelope?.Error.Message ?? $"Request failed ({(int)response.StatusCode}).");
        }
        return (await response.Content.ReadFromJsonAsync<T>(Json, ct))!;
    }

    private static string C(string id) => "commands/" + Uri.EscapeDataString(id);

    public async Task<IReadOnlyList<CompanionCommand>> PollAsync(CancellationToken ct) => (await SendAsync<CompanionCommandList>("commands/poll", null, ct)).Commands;
    public Task AckAsync(string id, int attempt, CancellationToken ct) => SendAsync<JsonElement>(C(id) + "/ack", new { attempt }, ct);
    public Task StartAsync(string id, int attempt, CancellationToken ct) => SendAsync<JsonElement>(C(id) + "/start", new { attempt }, ct);
    public Task ResultAsync(string id, CommandOutcome o, CancellationToken ct) => SendAsync<JsonElement>(C(id) + "/result", o, ct);
    public Task DeclineAsync(string id, int attempt, string reason, CancellationToken ct) => SendAsync<JsonElement>(C(id) + "/decline", new { attempt, reason }, ct);
    public async Task<string> ReconcileAsync(string id, int attempt, string journal, CommandOutcome? o, CancellationToken ct) =>
        (await SendAsync<JsonElement>(C(id) + "/reconcile", new { attempt, journal, ok = o?.Ok ?? false, result = o?.Result, error = o?.Error }, ct)).GetProperty("state").GetString()!;
    public Task<CompanionStatus> StatusAsync(CancellationToken ct) => SendAsync<CompanionStatus>("status", null, ct, HttpMethod.Get);
    public Task<CompanionRotated> RotateAsync(CancellationToken ct) => SendAsync<CompanionRotated>("rotate", null, ct);
    public async Task<int> EmergencyStopAsync(CancellationToken ct) => (await SendAsync<JsonElement>("stop", null, ct)).GetProperty("cancelled").GetInt32();
    public Task<WsTicket> WsTicketAsync(CancellationToken ct) => SendAsync<WsTicket>("ws-ticket", null, ct);
    public Task EndInputSessionAsync(string sessionId, string reason, string? error, CancellationToken ct) =>
        SendAsync<JsonElement>("input-sessions/" + Uri.EscapeDataString(sessionId) + "/end", error is null ? new { reason } : new { reason, error }, ct);
    public Task UploadScreenshotAsync(string id, int attempt, byte[] jpeg, int? screen, CancellationToken ct) =>
        SendAsync<JsonElement>(C(id) + "/screenshot", new { attempt, screen, image = Convert.ToBase64String(jpeg) }, ct);

    public void Dispose() => _http.Dispose();
}

/// <summary>
/// Append-only journal of every command this PC touched, keyed by the command key. "started" is flushed to disk
/// before the PC asks to start, so after a crash the PC knows whether an action might have run.
/// States: received, refused (did not act), not_started (did not act, server not told yet), started (may have acted),
/// finished (outcome known), reported.
/// shortcut: the file only grows (a few hundred bytes per command); prune reported entries if it ever matters.
/// </summary>
public sealed class CommandJournal
{
    public sealed record Entry(string Key, string Id, string Kind, string State, bool? Ok = null, JsonElement? Result = null, string? Error = null, int Attempt = 1);

    private readonly string _path;
    private readonly Dictionary<string, Entry> _latest = new();
    private readonly object _gate = new();

    public CommandJournal(string path)
    {
        _path = path;
        if (!File.Exists(path)) return;
        foreach (var line in File.ReadLines(path))
        {
            try { if (JsonSerializer.Deserialize<Entry>(line) is { } e) _latest[e.Key] = e; }
            catch (JsonException) { } // a line torn by a crash: the entry before it stands
        }
    }

    public static string DefaultPath => Path.Combine(Services.AppPaths.Data, "companion-journal.jsonl");

    public Entry? Get(string key) { lock (_gate) return _latest.GetValueOrDefault(key); }

    public IReadOnlyList<Entry> Unreported() { lock (_gate) return _latest.Values.Where(e => e.State is "started" or "finished" or "not_started").ToList(); }

    public void Write(Entry e)
    {
        lock (_gate)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
            using var fs = new FileStream(_path, FileMode.Append, FileAccess.Write, FileShare.Read);
            var bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(e) + "\n");
            fs.Write(bytes);
            fs.Flush(flushToDisk: true);
            _latest[e.Key] = e;
        }
    }
}

/// <summary>A screenshot taken for Jarvis: uploaded once by the agent, never written to the journal.</summary>
public sealed record ScreenshotCapture(byte[] Jpeg, int? Screen);

/// <summary>Fits a screenshot for the vision model: at most MaxSide pixels on the long edge and MaxBytes as JPEG.</summary>
public static class ScreenshotImage
{
    // shortcut: one size for every layout; several monitors captured together get small text, so ask for one screen
    public const int MaxSide = 2560;
    public const int MaxBytes = 4_500_000; // the server takes 5 MB

    public static byte[] ForVision(byte[] jpeg)
    {
        using var src = new System.Drawing.Bitmap(new MemoryStream(jpeg));
        var scale = Math.Min(1.0, (double)MaxSide / Math.Max(src.Width, src.Height));
        if (scale >= 1.0 && jpeg.Length <= MaxBytes) return jpeg;
        int w = Math.Max(16, (int)Math.Round(src.Width * scale)), h = Math.Max(16, (int)Math.Round(src.Height * scale));
        using var dst = new System.Drawing.Bitmap(w, h);
        using (var g = System.Drawing.Graphics.FromImage(dst))
        {
            g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
            g.DrawImage(src, 0, 0, w, h);
        }
        var codec = System.Drawing.Imaging.ImageCodecInfo.GetImageEncoders().First(c => c.FormatID == System.Drawing.Imaging.ImageFormat.Jpeg.Guid);
        foreach (var quality in new long[] { 85, 70, 55 })
        {
            using var p = new System.Drawing.Imaging.EncoderParameters(1);
            p.Param[0] = new System.Drawing.Imaging.EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
            using var ms = new MemoryStream();
            dst.Save(ms, codec, p);
            if (ms.Length <= MaxBytes) return ms.ToArray();
        }
        throw new InvalidOperationException("The screenshot is too large to send.");
    }
}

public interface ICommandExecutor
{
    /// <summary>null when this PC runs the command; otherwise why it refuses.</summary>
    string? Refusal(string kind, JsonElement input);
    Task<CommandOutcome> RunAsync(string kind, JsonElement input, CancellationToken ct);
}

/// <summary>The named commands this PC runs. Its own allowlist: the server's list is not trusted on its own.</summary>
public sealed class LocalExecutor(InputSessionManager? sessions = null) : ICommandExecutor
{
    // app name -> program to launch and the process that proves it opened (Windows 11 launches Store apps through stubs)
    // full paths, never a PATH or working-directory lookup; Paint is a Store app reached through its execution alias
    public static readonly IReadOnlyDictionary<string, (string Exe, string Process)> Apps = new Dictionary<string, (string, string)>
    {
        ["notepad"] = (Path.Combine(Environment.SystemDirectory, "notepad.exe"), "Notepad"),
        ["calculator"] = (Path.Combine(Environment.SystemDirectory, "calc.exe"), "CalculatorApp"),
        ["paint"] = (Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Microsoft", "WindowsApps", "mspaint.exe"), "mspaint")
    };

    private static bool Elevated()
    {
        using var id = System.Security.Principal.WindowsIdentity.GetCurrent();
        return new System.Security.Principal.WindowsPrincipal(id).IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator);
    }

    public string? Refusal(string kind, JsonElement input) => Elevated() ? "Nexus is running as administrator; Jarvis never acts elevated" : kind switch
    {
        "pc_disk_usage" => null,
        "pc_screenshot" => ScreenIndex(input, out _) ? null : "That screen does not exist on this PC",
        "pc_open_app" => input.TryGetProperty("app", out var a) && a.ValueKind == JsonValueKind.String && Apps.ContainsKey(a.GetString()!) ? null : "That app is not on this PC's allowlist",
        "pc_control_session" or "pc_input" => sessions is null ? "Keyboard and mouse control is not available in this app" : InputSessionManager.Refusal(kind, input),
        _ => PcCommands.Refusal(kind, input) // D5 commands; unknown kinds are refused there
    };

    /// <summary>No screen asked = all screens together; otherwise an index of a screen this PC has.</summary>
    internal static bool ScreenIndex(JsonElement input, out int? screen)
    {
        screen = null;
        if (input.ValueKind != JsonValueKind.Object || !input.TryGetProperty("screen", out var s) || s.ValueKind == JsonValueKind.Null) return true;
        if (s.ValueKind != JsonValueKind.Number || !s.TryGetInt32(out var i) || i < 0 || i >= RemoteControlAgent.ListScreens().Count) return false;
        screen = i;
        return true;
    }

    public async Task<CommandOutcome> RunAsync(string kind, JsonElement input, CancellationToken ct)
    {
        if (kind == "pc_control_session") return await sessions!.StartAsync(input, ct);
        if (kind == "pc_input") return sessions!.Act(input);
        if (kind == "pc_screenshot")
        {
            ScreenIndex(input, out var screen);
            // the remote-control capture: per-monitor DPI, real pixels, one screen or all of them
            try { return new CommandOutcome(true, new ScreenshotCapture(ScreenshotImage.ForVision(RemoteControlAgent.Capture(screen)), screen), null); }
            catch (Exception ex) when (ex is System.ComponentModel.Win32Exception or System.Runtime.InteropServices.ExternalException or ArgumentException)
            {
                // the desktop is locked, on the secure desktop, or has no screen to read
                return new CommandOutcome(false, null, "The screen is locked or unavailable; no screenshot was taken.");
            }
        }
        if (PcCommands.Reads.Contains(kind) || PcCommands.Changes.Contains(kind)) return await PcCommands.RunAsync(kind, input, ct);
        if (kind == "pc_disk_usage")
        {
            var drives = DriveInfo.GetDrives().Where(d => d.DriveType == DriveType.Fixed && d.IsReady)
                .Select(d => new { name = d.Name.TrimEnd('\\'), freeGb = Math.Round(d.AvailableFreeSpace / 1e9, 1), totalGb = Math.Round(d.TotalSize / 1e9, 1) }).ToList();
            return new CommandOutcome(true, new { drives }, null);
        }
        var (exe, processName) = Apps[input.GetProperty("app").GetString()!];
        var launched = DateTime.Now.AddSeconds(-1);
        // never elevated: plain shell launch of a fixed program, no arguments
        Process.Start(new ProcessStartInfo(exe) { UseShellExecute = true })?.Dispose();
        // read-back: a process of that app that started after the launch
        for (var i = 0; i < 20; i++)
        {
            foreach (var p in Process.GetProcessesByName(processName))
            {
                using (p)
                {
                    try { if (p.StartTime >= launched) return new CommandOutcome(true, new { running = true, pid = p.Id }, null); }
                    catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception) { }
                }
            }
            await Task.Delay(250, ct);
        }
        return new CommandOutcome(true, new { running = false }, null);
    }
}

/// <summary>
/// Runs Jarvis device commands on this PC. Polls only while enrolled and while the owner's master switch is on.
/// A command runs at most once: the journal is checked before acting and written before asking to start.
/// Cancel and emergency stop refuse to start; an action already running is not interrupted.
/// </summary>
public sealed class CompanionAgent : IDisposable
{
    private readonly ICompanionApi _api;
    private readonly CommandJournal _journal;
    private readonly ICommandExecutor _executor;
    private readonly Func<bool> _controlAllowed;
    private readonly Action<string, string> _notify;
    private readonly Func<CancellationToken, Task> _waitForWork;
    private readonly CancellationTokenSource _stop = new();
    private DateTimeOffset _nextStatus = DateTimeOffset.MinValue;

    /// <summary>The server refused the credential (expired, revoked, other machine): the owner has to enroll again.</summary>
    public event Action<string>? CredentialRejected;
    /// <summary>After a rotation; the caller stores the new token with DPAPI.</summary>
    public event Action<CompanionRotated>? Rotated;

    /// <summary>waitForWork: between ticks; by default 3 s (polling). With a ready WebSocket it returns on "commands available".</summary>
    public CompanionAgent(ICompanionApi api, CommandJournal journal, ICommandExecutor executor, Func<bool> controlAllowed, Action<string, string> notify,
        Func<CancellationToken, Task>? waitForWork = null)
    {
        _waitForWork = waitForWork ?? (ct => Task.Delay(TimeSpan.FromSeconds(3), ct));
        _api = api;
        _journal = journal;
        _executor = executor;
        _controlAllowed = controlAllowed;
        _notify = notify;
    }

    public void Start() => _ = Task.Run(LoopAsync);

    private async Task LoopAsync()
    {
        while (!_stop.IsCancellationRequested)
        {
            try
            {
                if (_controlAllowed()) await RunOnceAsync(_stop.Token);
            }
            catch (NexusApiException ex) when (MeansEnrollAgain(ex))
            {
                CredentialRejected?.Invoke(ex.Message);
                return;
            }
            catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or JsonException or CompanionSocketException) { }
            try { await _waitForWork(_stop.Token); } catch (OperationCanceledException) { return; }
        }
    }

    /// <summary>One tick: report what an earlier run left unreported, rotate when due, then take new commands.</summary>
    public async Task RunOnceAsync(CancellationToken ct)
    {
        foreach (var e in _journal.Unreported()) await ReportAsync(e, ct);
        if (DateTimeOffset.UtcNow >= _nextStatus)
        {
            var status = await _api.StatusAsync(ct);
            if (DateTimeOffset.UtcNow >= status.RotateFrom) Rotated?.Invoke(await _api.RotateAsync(ct));
            _nextStatus = DateTimeOffset.UtcNow.AddHours(1);
        }
        foreach (var cmd in await _api.PollAsync(ct)) await HandleAsync(cmd, ct);
    }

    /// <summary>
    /// Only these mean the credential or key is gone for good. A bad clock, a replayed or rejected signature, the
    /// owner's switch or the server's kill switch are retried later and never clear the credential.
    /// </summary>
    public static bool MeansEnrollAgain(NexusApiException ex) =>
        ex.Status == 401 && ex.Code is "INVALID_DEVICE_TOKEN" or "DEVICE_TOKEN_EXPIRED" or "COMPANION_REVOKED" or "DEVICE_MISMATCH" or "COMPANION_KEY_MISSING";

    private async Task HandleAsync(CompanionCommand cmd, CancellationToken ct)
    {
        var seen = _journal.Get(cmd.Key);
        // started, finished or reported before: never run again; tell the server what the journal knows
        if (seen is { State: not ("received" or "refused") })
        {
            await ReportAsync(seen, ct);
            return;
        }
        _journal.Write(new CommandJournal.Entry(cmd.Key, cmd.Id, cmd.Kind, "received", Attempt: cmd.Attempt));
        try
        {
            await _api.AckAsync(cmd.Id, cmd.Attempt, ct);
        }
        catch (NexusApiException ex) when (ex.Status == 409)
        {
            // an older delivery (another one owns it now) or already settled: not ours to run
            _journal.Write(new CommandJournal.Entry(cmd.Key, cmd.Id, cmd.Kind, "refused", Error: ex.Code, Attempt: cmd.Attempt));
            return;
        }

        var refusal = !_controlAllowed() ? "Control of this PC is switched off" : _executor.Refusal(cmd.Kind, cmd.Input);
        if (refusal is not null)
        {
            _journal.Write(new CommandJournal.Entry(cmd.Key, cmd.Id, cmd.Kind, "refused", Error: refusal, Attempt: cmd.Attempt));
            await _api.DeclineAsync(cmd.Id, cmd.Attempt, refusal, ct);
            return;
        }

        _journal.Write(new CommandJournal.Entry(cmd.Key, cmd.Id, cmd.Kind, "started", Attempt: cmd.Attempt));
        try
        {
            await _api.StartAsync(cmd.Id, cmd.Attempt, ct);
        }
        catch (NexusApiException ex)
        {
            // the server said no (cancelled, stale delivery, switched off): nothing was done
            _journal.Write(new CommandJournal.Entry(cmd.Key, cmd.Id, cmd.Kind, "refused", Error: ex.Code, Attempt: cmd.Attempt));
            if (MeansEnrollAgain(ex)) throw;
            return;
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or CompanionSocketException)
        {
            // no answer: the server may have said yes, but this PC did not act. Tell it so before anything else.
            _journal.Write(new CommandJournal.Entry(cmd.Key, cmd.Id, cmd.Kind, "not_started", Error: ex.Message, Attempt: cmd.Attempt));
            return;
        }
        if (!_controlAllowed())
        {
            // emergency stop while the start was in flight: the server said yes, but this PC does not act
            _journal.Write(new CommandJournal.Entry(cmd.Key, cmd.Id, cmd.Kind, "not_started", Error: "Stopped on this PC before it began", Attempt: cmd.Attempt));
            return;
        }

        CommandOutcome outcome;
        using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct))
        {
            timeout.CancelAfter(TimeSpan.FromSeconds(15));
            try { outcome = await _executor.RunAsync(cmd.Kind, cmd.Input, timeout.Token); }
            catch (Exception ex) { outcome = new CommandOutcome(false, null, ex.Message); }
        }
        if (outcome.Result is ScreenshotCapture shot)
        {
            if (await UploadAsync(cmd, shot, ct)) return;
            outcome = _controlAllowed() ? new CommandOutcome(false, null, "The screenshot could not be uploaded.") : new CommandOutcome(false, null, "Stopped on this PC; the screenshot was discarded.");
        }
        if (outcome.Error is { Length: > 900 }) outcome = outcome with { Error = outcome.Error[..900] }; // the server takes at most 1000
        var result = outcome.Result is null ? (JsonElement?)null : JsonSerializer.SerializeToElement(outcome.Result);
        _journal.Write(new CommandJournal.Entry(cmd.Key, cmd.Id, cmd.Kind, "finished", outcome.Ok, result, outcome.Error, cmd.Attempt));
        // reads tell the owner nothing new; every change is announced (the screenshot has its own notice)
        // input actions are shown by the control indicator, not one balloon each
        if (cmd.Kind is not ("pc_disk_usage" or "pc_screenshot" or "pc_input") && !PcCommands.Reads.Contains(cmd.Kind)) _notify("Jarvis acted on this PC", $"{cmd.Kind}: {(outcome.Ok ? "done" : outcome.Error)}");
        await ReportAsync(_journal.Get(cmd.Key)!, ct);
    }

    /// <summary>
    /// Sends a screenshot once. true = the server has it, or settled the command itself (cancelled, image refused);
    /// either way the server records the outcome and the image goes no further. false = not sent.
    /// </summary>
    private async Task<bool> UploadAsync(CompanionCommand cmd, ScreenshotCapture shot, CancellationToken ct)
    {
        if (!_controlAllowed()) return false; // emergency stop while capturing: the image is dropped here
        _notify("Jarvis took a screenshot", "You approved it in Nexus. It is analysed and not kept.");
        try
        {
            await _api.UploadScreenshotAsync(cmd.Id, cmd.Attempt, shot.Jpeg, shot.Screen, ct);
            _journal.Write(new CommandJournal.Entry(cmd.Key, cmd.Id, cmd.Kind, "reported", true, Attempt: cmd.Attempt));
            return true;
        }
        catch (NexusApiException ex) when (ex.Status is 409 or 422)
        {
            _journal.Write(new CommandJournal.Entry(cmd.Key, cmd.Id, cmd.Kind, "reported", false, Error: ex.Code, Attempt: cmd.Attempt));
            return true;
        }
        catch (NexusApiException ex) when (MeansEnrollAgain(ex)) { throw; }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { return false; }
    }

    private async Task ReportAsync(CommandJournal.Entry e, CancellationToken ct)
    {
        if (e.State == "not_started")
        {
            // the start reply was lost; this PC never acted, so the server settles it as never started (or delivers it
            // again if the start never arrived). Refused, not reported: a new delivery of it may still run.
            try { await _api.ReconcileAsync(e.Id, e.Attempt, "refused", null, ct); }
            catch (NexusApiException ex) when (ex.Status is >= 400 and < 500 and not 401 and not 429) { }
            _journal.Write(e with { State = "refused" });
            return;
        }
        try
        {
            if (e.State == "finished")
                await _api.ResultAsync(e.Id, new CommandOutcome(e.Ok ?? false, e.Result, e.Error), ct);
            else if (e.State == "started")
                await _api.ReconcileAsync(e.Id, e.Attempt, "started", null, ct); // it may have run: the owner decides
            else return;
        }
        catch (NexusApiException ex) when (ex.Status is >= 400 and < 500 and not 401 and not 429)
        {
            // settled differently, forgotten, or refused as malformed: retrying the same report would block every later
            // command, so stop here; the journal keeps what happened on this PC
        }
        _journal.Write(e with { State = "reported" });
    }

    public void Dispose()
    {
        _stop.Cancel();
        _stop.Dispose();
    }
}
