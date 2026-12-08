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

    public static string DefaultPath => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Nexus", "companion.bin");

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

public sealed record CompanionCommand(string Id, string Key, string Kind, JsonElement Input, string State);
public sealed record CompanionCommandList(IReadOnlyList<CompanionCommand> Commands);
public sealed record CompanionStatus(string DeviceId, string Name, DateTimeOffset ExpiresAt, DateTimeOffset RotateFrom);
public sealed record CompanionRotated(string Token, DateTimeOffset ExpiresAt);
public sealed record CommandOutcome(bool Ok, object? Result, string? Error);

/// <summary>The PC's side of the command protocol (docs/JARVIS_DESKTOP_COMPANION.md, D2 state machine).</summary>
public interface ICompanionApi
{
    Task<IReadOnlyList<CompanionCommand>> PollAsync(CancellationToken ct);
    Task AckAsync(string id, CancellationToken ct);
    /// <summary>Throws NexusApiException 409 when the server says do not start.</summary>
    Task StartAsync(string id, CancellationToken ct);
    Task ResultAsync(string id, CommandOutcome outcome, CancellationToken ct);
    Task DeclineAsync(string id, string reason, CancellationToken ct);
    Task<string> ReconcileAsync(string id, string journal, CommandOutcome? outcome, CancellationToken ct);
    Task<CompanionStatus> StatusAsync(CancellationToken ct);
    Task<CompanionRotated> RotateAsync(CancellationToken ct);
}

/// <summary>
/// Calls /jarvis/companion/* with the companion token and this machine's id. Separate from NexusApiClient on purpose:
/// it never refreshes the owner's session, so a 401 here means the credential itself is expired or revoked.
/// </summary>
public sealed class CompanionClient : ICompanionApi, IDisposable
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web) { DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull };
    private readonly HttpClient _http;
    private string _token;

    public CompanionClient(Uri serverUrl, string token, string machineId, HttpMessageHandler? handler = null)
    {
        _http = handler is null ? new HttpClient() : new HttpClient(handler);
        _http.BaseAddress = NexusApiClient.ValidateServerUrl(serverUrl);
        _http.Timeout = TimeSpan.FromSeconds(20);
        _http.DefaultRequestHeaders.UserAgent.ParseAdd("NexusTray-Companion/1.0");
        _http.DefaultRequestHeaders.Add("X-Nexus-Device-Id", machineId);
        _token = token;
    }

    public void UseToken(string token) => _token = token;

    private async Task<T> SendAsync<T>(string path, object? body, CancellationToken ct, HttpMethod? method = null)
    {
        using var request = new HttpRequestMessage(method ?? HttpMethod.Post, "api/v1/jarvis/companion/" + path);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _token);
        if ((method ?? HttpMethod.Post) == HttpMethod.Post) request.Content = JsonContent.Create(body ?? new { }, options: Json);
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
    public Task AckAsync(string id, CancellationToken ct) => SendAsync<JsonElement>(C(id) + "/ack", null, ct);
    public Task StartAsync(string id, CancellationToken ct) => SendAsync<JsonElement>(C(id) + "/start", null, ct);
    public Task ResultAsync(string id, CommandOutcome o, CancellationToken ct) => SendAsync<JsonElement>(C(id) + "/result", o, ct);
    public Task DeclineAsync(string id, string reason, CancellationToken ct) => SendAsync<JsonElement>(C(id) + "/decline", new { reason }, ct);
    public async Task<string> ReconcileAsync(string id, string journal, CommandOutcome? o, CancellationToken ct) =>
        (await SendAsync<JsonElement>(C(id) + "/reconcile", new { journal, ok = o?.Ok ?? false, result = o?.Result, error = o?.Error }, ct)).GetProperty("state").GetString()!;
    public Task<CompanionStatus> StatusAsync(CancellationToken ct) => SendAsync<CompanionStatus>("status", null, ct, HttpMethod.Get);
    public Task<CompanionRotated> RotateAsync(CancellationToken ct) => SendAsync<CompanionRotated>("rotate", null, ct);

    public void Dispose() => _http.Dispose();
}

/// <summary>
/// Append-only journal of every command this PC touched, keyed by the command key. "started" is flushed to disk
/// before the PC asks to start, so after a crash the PC knows whether an action might have run.
/// States: received, refused (did not act), started (may have acted), finished (outcome known), reported.
/// shortcut: the file only grows (a few hundred bytes per command); prune reported entries if it ever matters.
/// </summary>
public sealed class CommandJournal
{
    public sealed record Entry(string Key, string Id, string Kind, string State, bool? Ok = null, JsonElement? Result = null, string? Error = null);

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

    public static string DefaultPath => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Nexus", "companion-journal.jsonl");

    public Entry? Get(string key) { lock (_gate) return _latest.GetValueOrDefault(key); }

    public IReadOnlyList<Entry> Unreported() { lock (_gate) return _latest.Values.Where(e => e.State is "started" or "finished").ToList(); }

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

public interface ICommandExecutor
{
    /// <summary>null when this PC runs the command; otherwise why it refuses.</summary>
    string? Refusal(string kind, JsonElement input);
    Task<CommandOutcome> RunAsync(string kind, JsonElement input, CancellationToken ct);
}

/// <summary>The named commands this PC runs. Its own allowlist: the server's list is not trusted on its own.</summary>
public sealed class LocalExecutor : ICommandExecutor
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
        "pc_open_app" => input.TryGetProperty("app", out var a) && a.ValueKind == JsonValueKind.String && Apps.ContainsKey(a.GetString()!) ? null : "That app is not on this PC's allowlist",
        _ => $"This PC does not know the command {kind}"
    };

    public async Task<CommandOutcome> RunAsync(string kind, JsonElement input, CancellationToken ct)
    {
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
    private readonly CancellationTokenSource _stop = new();
    private DateTimeOffset _nextStatus = DateTimeOffset.MinValue;

    /// <summary>The server refused the credential (expired, revoked, other machine): the owner has to enroll again.</summary>
    public event Action<string>? CredentialRejected;
    /// <summary>After a rotation; the caller stores the new token with DPAPI.</summary>
    public event Action<CompanionRotated>? Rotated;

    public CompanionAgent(ICompanionApi api, CommandJournal journal, ICommandExecutor executor, Func<bool> controlAllowed, Action<string, string> notify)
    {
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
            catch (NexusApiException ex) when (ex.Status == 401)
            {
                CredentialRejected?.Invoke(ex.Message);
                return;
            }
            catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or JsonException) { }
            try { await Task.Delay(TimeSpan.FromSeconds(3), _stop.Token); } catch (TaskCanceledException) { return; }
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

    private async Task HandleAsync(CompanionCommand cmd, CancellationToken ct)
    {
        var seen = _journal.Get(cmd.Key);
        // started, finished or reported before: never run again; tell the server what the journal knows
        if (seen is { State: not ("received" or "refused") })
        {
            await ReportAsync(seen, ct);
            return;
        }
        _journal.Write(new CommandJournal.Entry(cmd.Key, cmd.Id, cmd.Kind, "received"));
        await _api.AckAsync(cmd.Id, ct);

        var refusal = !_controlAllowed() ? "Control of this PC is switched off" : _executor.Refusal(cmd.Kind, cmd.Input);
        if (refusal is not null)
        {
            _journal.Write(new CommandJournal.Entry(cmd.Key, cmd.Id, cmd.Kind, "refused", Error: refusal));
            await _api.DeclineAsync(cmd.Id, refusal, ct);
            return;
        }

        _journal.Write(new CommandJournal.Entry(cmd.Key, cmd.Id, cmd.Kind, "started"));
        try
        {
            await _api.StartAsync(cmd.Id, ct);
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException)
        {
            // no yes from the server, so nothing was done
            _journal.Write(new CommandJournal.Entry(cmd.Key, cmd.Id, cmd.Kind, "refused", Error: ex.Message));
            if (ex is NexusApiException { Status: 401 }) throw;
            return;
        }

        CommandOutcome outcome;
        using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct))
        {
            timeout.CancelAfter(TimeSpan.FromSeconds(15));
            try { outcome = await _executor.RunAsync(cmd.Kind, cmd.Input, timeout.Token); }
            catch (Exception ex) { outcome = new CommandOutcome(false, null, ex.Message); }
        }
        if (outcome.Error is { Length: > 900 }) outcome = outcome with { Error = outcome.Error[..900] }; // the server takes at most 1000
        var result = outcome.Result is null ? (JsonElement?)null : JsonSerializer.SerializeToElement(outcome.Result);
        _journal.Write(new CommandJournal.Entry(cmd.Key, cmd.Id, cmd.Kind, "finished", outcome.Ok, result, outcome.Error));
        if (cmd.Kind != "pc_disk_usage") _notify("Jarvis acted on this PC", $"{cmd.Kind}: {(outcome.Ok ? "done" : outcome.Error)}");
        await ReportAsync(_journal.Get(cmd.Key)!, ct);
    }

    private async Task ReportAsync(CommandJournal.Entry e, CancellationToken ct)
    {
        try
        {
            if (e.State == "finished")
                await _api.ResultAsync(e.Id, new CommandOutcome(e.Ok ?? false, e.Result, e.Error), ct);
            else if (e.State == "started")
                await _api.ReconcileAsync(e.Id, "started", null, ct); // it may have run: the owner decides
            else return;
        }
        catch (NexusApiException ex) when (ex.Status is >= 400 and < 500 and not 401)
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
