using System.Collections.Concurrent;
using System.IO;
using System.Net.Http;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Nexus.Tray.Services;

/// <summary>
/// This PC's machine key: ECDSA P-256, made at enrolment. The private key is stored only here, as PKCS#8 protected with
/// DPAPI for the current Windows user; the server holds the public key. Software protection, not a TPM: anyone who can
/// run code as this Windows user can use it. If DPAPI can no longer read it (new Windows profile, restored backup), the
/// owner enrolls again, which makes a new key.
/// </summary>
public sealed class CompanionMachineKey : IDisposable
{
    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("Nexus.Tray.Companion.Key.v1");
    private readonly ECDsa _ecdsa;

    private CompanionMachineKey(ECDsa ecdsa) => _ecdsa = ecdsa;

    public static string DefaultPath => Path.Combine(Services.AppPaths.Data, "companion-key.bin");

    /// <summary>A new key, replacing any old one at that path.</summary>
    public static CompanionMachineKey Create(string path)
    {
        var ecdsa = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var pkcs8 = ecdsa.ExportPkcs8PrivateKey();
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllBytes(path + ".tmp", ProtectedData.Protect(pkcs8, Entropy, DataProtectionScope.CurrentUser));
            File.Move(path + ".tmp", path, overwrite: true);
        }
        finally { CryptographicOperations.ZeroMemory(pkcs8); }
        return new CompanionMachineKey(ecdsa);
    }

    /// <summary>null when there is none or DPAPI can not read it: enroll again.</summary>
    public static CompanionMachineKey? Load(string path)
    {
        if (!File.Exists(path)) return null;
        try { return FromPkcs8(ProtectedData.Unprotect(File.ReadAllBytes(path), Entropy, DataProtectionScope.CurrentUser)); }
        catch (CryptographicException) { return null; }
    }

    public static CompanionMachineKey FromPkcs8(byte[] pkcs8)
    {
        var ecdsa = ECDsa.Create();
        try { ecdsa.ImportPkcs8PrivateKey(pkcs8, out _); }
        finally { CryptographicOperations.ZeroMemory(pkcs8); }
        if (ecdsa.KeySize != 256) throw new CryptographicException("Not a P-256 key.");
        return new CompanionMachineKey(ecdsa);
    }

    public static void Delete(string path) { if (File.Exists(path)) File.Delete(path); }

    public string PublicKeySpki => Convert.ToBase64String(_ecdsa.ExportSubjectPublicKeyInfo());

    /// <summary>ECDSA P-256 over SHA-256, IEEE P1363 (r||s, 64 bytes): .NET's default, and what the server verifies.</summary>
    public byte[] Sign(string message) => _ecdsa.SignData(Encoding.UTF8.GetBytes(message), HashAlgorithmName.SHA256);

    public static string RequestMessage(string timestamp, string method, string pathAndQuery, byte[] body) =>
        $"NEXUS-COMPANION-REQ-v1\n{timestamp}\n{method.ToUpperInvariant()}\n{pathAndQuery}\n{Convert.ToHexString(SHA256.HashData(body)).ToLowerInvariant()}";

    public static string WsProofMessage(string deviceRowId, string nonce) => $"NEXUS-COMPANION-WS-v1\n{deviceRowId}\n{nonce}";

    public void Dispose() => _ecdsa.Dispose();
}

/// <summary>The socket closed or broke before the server answered: the call may be repeated over HTTPS.</summary>
public sealed class CompanionSocketException(string message) : Exception(message);

/// <summary>
/// The companion's WebSocket (protocol 1, docs/JARVIS_DESKTOP_COMPANION.md). It carries the same calls as HTTPS and
/// a "commands available" hint; it never runs anything on its own. Every server message is checked against the
/// protocol, and anything else closes the socket (the PC falls back to polling).
/// </summary>
public sealed class CompanionSocket : IAsyncDisposable
{
    public const int Protocol = 1;
    private const int MaxMessageBytes = 64 * 1024;
    private static readonly HashSet<string> ServerTypes = ["challenge", "ready", "reply", "commands_available", "job", "credential", "heartbeat", "bye", "input_session_end"];
    private static readonly TimeSpan CallTimeout = TimeSpan.FromSeconds(20);
    private static readonly TimeSpan HeartbeatEvery = TimeSpan.FromSeconds(15);
    private static readonly TimeSpan SilentFor = TimeSpan.FromSeconds(45);

    private readonly ClientWebSocket _ws;
    private readonly SemaphoreSlim _sendLock = new(1, 1);
    private readonly ConcurrentDictionary<int, TaskCompletionSource<JsonElement>> _pending = new();
    private readonly TaskCompletionSource<(int Code, string Reason)> _closed = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly CancellationTokenSource _life = new();
    private readonly Action<string> _log;
    private int _req;
    private long _lastHeard = Environment.TickCount64;

    public event Action? CommandsAvailable;
    /// <summary>D6: the server ended a control session (emergency stop, revoked, switched off, Job over): session id, reason.</summary>
    public event Action<string, string>? InputSessionEnded;

    /// <summary>Close code and reason (the server's code text, e.g. COMPANION_REVOKED); 0 when the line just broke.</summary>
    public Task<(int Code, string Reason)> Closed => _closed.Task;

    private CompanionSocket(ClientWebSocket ws, Action<string> log)
    {
        _ws = ws;
        _log = log;
    }

    /// <summary>https -> wss; plain ws only for a loopback server (development and the SSH tunnel).</summary>
    public static Uri SocketUri(Uri serverBase)
    {
        if (serverBase.Scheme != Uri.UriSchemeHttps && !serverBase.IsLoopback) throw new ArgumentException("The companion socket needs wss.");
        var b = new UriBuilder(serverBase) { Scheme = serverBase.Scheme == Uri.UriSchemeHttps ? "wss" : "ws", Path = "/api/v1/jarvis/companion/ws", Query = "" };
        return b.Uri;
    }

    /// <summary>Ticket in the first message (never the URL), then the machine-key proof over the server's nonce.</summary>
    public static async Task<CompanionSocket> ConnectAsync(Uri serverBase, string ticket, string deviceRowId, CompanionMachineKey key, Action<string>? log, CancellationToken ct)
    {
        var ws = new ClientWebSocket();
        ws.Options.KeepAliveInterval = TimeSpan.FromSeconds(20);
        var socket = new CompanionSocket(ws, log ?? (_ => { }));
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(TimeSpan.FromSeconds(15));
        try
        {
            await ws.ConnectAsync(SocketUri(serverBase), deadline.Token);
            await socket.SendAsync(new JsonObject { ["v"] = Protocol, ["type"] = "auth", ["ticket"] = ticket }, deadline.Token);
            var challenge = await socket.ReceiveOneAsync(deadline.Token);
            if (challenge is null || Type(challenge.Value) != "challenge" || !challenge.Value.TryGetProperty("nonce", out var nonce) || nonce.ValueKind != JsonValueKind.String)
                throw new CompanionSocketException("The server did not send a challenge.");
            var proof = Convert.ToBase64String(key.Sign(WsProofMessageFor(deviceRowId, nonce.GetString()!)));
            await socket.SendAsync(new JsonObject { ["v"] = Protocol, ["type"] = "proof", ["signature"] = proof }, deadline.Token);
            var ready = await socket.ReceiveOneAsync(deadline.Token);
            if (ready is null || Type(ready.Value) != "ready") throw new CompanionSocketException("The server did not accept this PC.");
        }
        catch (Exception ex) when (ex is WebSocketException or OperationCanceledException or JsonException or CompanionSocketException)
        {
            var (code, reason) = ((int?)ws.CloseStatus ?? 0, ws.CloseStatusDescription ?? "");
            ws.Abort();
            ws.Dispose();
            throw new CompanionSocketRejected(code, reason, ex is CompanionSocketException ? ex.Message : "The socket did not open.");
        }
        socket._log("companion socket ready");
        _ = Task.Run(socket.ReceiveLoopAsync);
        _ = Task.Run(socket.HeartbeatLoopAsync);
        return socket;
    }

    private static string WsProofMessageFor(string rowId, string nonce) => CompanionMachineKey.WsProofMessage(rowId, nonce);

    private static string? Type(JsonElement m) => m.ValueKind == JsonValueKind.Object && m.TryGetProperty("type", out var t) && t.ValueKind == JsonValueKind.String ? t.GetString() : null;

    private async Task SendAsync(JsonObject message, CancellationToken ct)
    {
        var bytes = Encoding.UTF8.GetBytes(message.ToJsonString());
        await _sendLock.WaitAsync(ct);
        try { await _ws.SendAsync(bytes, WebSocketMessageType.Text, true, ct); }
        finally { _sendLock.Release(); }
    }

    /// <summary>One whole text message, checked: protocol 1, a known type. null when the socket closed.</summary>
    private async Task<JsonElement?> ReceiveOneAsync(CancellationToken ct)
    {
        var buffer = new byte[8192];
        using var ms = new MemoryStream();
        while (true)
        {
            var r = await _ws.ReceiveAsync(buffer, ct);
            if (r.MessageType == WebSocketMessageType.Close) return null;
            if (r.MessageType != WebSocketMessageType.Text) throw new CompanionSocketException("Binary message.");
            ms.Write(buffer, 0, r.Count);
            if (ms.Length > MaxMessageBytes) throw new CompanionSocketException("Message too large.");
            if (r.EndOfMessage) break;
        }
        Interlocked.Exchange(ref _lastHeard, Environment.TickCount64);
        var m = JsonSerializer.Deserialize<JsonElement>(ms.ToArray());
        if (m.ValueKind != JsonValueKind.Object || !m.TryGetProperty("v", out var v) || v.ValueKind != JsonValueKind.Number || v.GetInt32() != Protocol)
            throw new CompanionSocketException("Unsupported protocol.");
        if (Type(m) is not { } type || !ServerTypes.Contains(type)) throw new CompanionSocketException("Unknown message.");
        return m;
    }

    private async Task ReceiveLoopAsync()
    {
        try
        {
            while (!_life.IsCancellationRequested)
            {
                if (await ReceiveOneAsync(_life.Token) is not { } m) break;
                switch (Type(m))
                {
                    case "reply":
                        if (!m.TryGetProperty("req", out var req) || req.ValueKind != JsonValueKind.Number || !m.TryGetProperty("ok", out var ok) || ok.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                            throw new CompanionSocketException("Malformed reply.");
                        if (_pending.TryRemove(req.GetInt32(), out var tcs)) tcs.TrySetResult(m.Clone());
                        break;
                    case "commands_available":
                        CommandsAvailable?.Invoke();
                        break;
                    case "input_session_end":
                        if (m.TryGetProperty("sessionId", out var sid) && sid.ValueKind == JsonValueKind.String)
                            InputSessionEnded?.Invoke(sid.GetString()!, m.TryGetProperty("reason", out var why) && why.ValueKind == JsonValueKind.String ? why.GetString()! : "ended");
                        break;
                }
            }
        }
        catch (Exception ex) when (ex is WebSocketException or OperationCanceledException or JsonException or CompanionSocketException or InvalidOperationException)
        {
            _log("companion socket ended: " + ex.GetType().Name);
        }
        Finish();
    }

    private async Task HeartbeatLoopAsync()
    {
        try
        {
            while (!_life.IsCancellationRequested)
            {
                await Task.Delay(HeartbeatEvery, _life.Token);
                // a half-open line: nothing heard for 45 s (the server answers every heartbeat)
                if (Environment.TickCount64 - Interlocked.Read(ref _lastHeard) > SilentFor.TotalMilliseconds) { _log("companion socket silent; dropping it"); _ws.Abort(); break; }
                await SendAsync(new JsonObject { ["v"] = Protocol, ["type"] = "heartbeat" }, _life.Token);
            }
        }
        catch (Exception ex) when (ex is WebSocketException or OperationCanceledException or InvalidOperationException) { }
        Finish();
    }

    private void Finish()
    {
        if (_closed.Task.IsCompleted) return;
        var code = (int?)_ws.CloseStatus ?? 0;
        _closed.TrySetResult((code, _ws.CloseStatusDescription ?? ""));
        _log($"companion socket closed {code} {_ws.CloseStatusDescription}");
        _life.Cancel();
        foreach (var (id, tcs) in _pending) if (_pending.TryRemove(id, out _)) tcs.TrySetException(new CompanionSocketException("The socket closed."));
        _ws.Abort();
    }

    /// <summary>A call; the server's refusal throws NexusApiException exactly like HTTPS, a broken line CompanionSocketException.</summary>
    public async Task<JsonElement> RequestAsync(string type, JsonObject? fields, CancellationToken ct)
    {
        if (_closed.Task.IsCompleted) throw new CompanionSocketException("The socket is closed.");
        var id = Interlocked.Increment(ref _req);
        var tcs = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        _pending[id] = tcs;
        var message = fields ?? new JsonObject();
        message["v"] = Protocol;
        message["type"] = type;
        message["req"] = id;
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct, _life.Token);
        timeout.CancelAfter(CallTimeout);
        try
        {
            await SendAsync(message, timeout.Token);
            using (timeout.Token.Register(() => tcs.TrySetException(new CompanionSocketException("No answer over the socket."))))
            {
                var reply = await tcs.Task;
                if (reply.GetProperty("ok").GetBoolean()) return reply.TryGetProperty("data", out var data) ? data : default;
                var e = reply.GetProperty("error");
                throw new NexusApiException(e.GetProperty("status").GetInt32(), e.GetProperty("code").GetString() ?? "ERROR", e.GetProperty("message").GetString() ?? "Refused.");
            }
        }
        catch (Exception ex) when (ex is WebSocketException or OperationCanceledException or InvalidOperationException)
        {
            ct.ThrowIfCancellationRequested();
            throw new CompanionSocketException("The socket broke during the call.");
        }
        finally { _pending.TryRemove(id, out _); }
    }

    public void Abort()
    {
        _ws.Abort();
        Finish();
    }

    public async ValueTask DisposeAsync()
    {
        try
        {
            if (_ws.State == WebSocketState.Open)
            {
                await SendAsync(new JsonObject { ["v"] = Protocol, ["type"] = "bye" }, CancellationToken.None);
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(2));
                await _ws.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "bye", cts.Token);
            }
        }
        catch (Exception ex) when (ex is WebSocketException or OperationCanceledException or InvalidOperationException) { }
        Finish();
        _ws.Dispose();
        _life.Dispose();
    }
}

/// <summary>The server refused or closed the socket while it opened; Code/Reason say why (0 when unknown).</summary>
public sealed class CompanionSocketRejected(int code, string reason, string message) : Exception(message)
{
    public int Code { get; } = code;
    public string Reason { get; } = reason;
}

public enum CompanionLinkState { Disabled, Disconnected, Reconnecting, PollingFallback, Connected }

/// <summary>
/// The PC's link to the server. Every call goes over the WebSocket when it is ready, otherwise over HTTPS polling; if
/// the socket breaks mid-call the same call is repeated over HTTPS, which is safe because the server's transitions are
/// conditional and attempt-fenced. Both carry the same calls to the same queue, so neither can run a command twice.
/// Polling stops only while the socket is ready; every reconnect gets a fresh ticket, with backoff and jitter.
/// </summary>
public sealed class CompanionConnection : ICompanionApi, IDisposable
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private readonly CompanionClient _http;
    private readonly string _deviceRowId;
    private readonly CompanionMachineKey _key;
    private readonly Func<bool> _controlAllowed;
    private readonly Action<string> _log;
    private readonly CancellationTokenSource _stop = new();
    private readonly SemaphoreSlim _work = new(0, 1);
    private volatile CompanionSocket? _socket;
    private volatile bool _pollingOnly;

    /// <summary>false: stay on HTTPS polling (also set after the server answers with another protocol version).</summary>
    public bool PreferSocket
    {
        get => !_pollingOnly;
        set { _pollingOnly = !value; if (!value) Reconnect(); }
    }

    public CompanionLinkState State { get; private set; } = CompanionLinkState.Disconnected;
    public event Action<CompanionLinkState>? StateChanged;
    /// <summary>D6: the server ended a control session; relayed from the live socket.</summary>
    public event Action<string, string>? InputSessionEnded;
    /// <summary>D6: a control session needs the live socket, so that a dropped link is noticed on both sides.</summary>
    public bool Live => State == CompanionLinkState.Connected;
    /// <summary>D6: tells the server this PC ended a control session, over HTTPS (works whether the socket is up or not).</summary>
    public Task EndInputSessionAsync(string sessionId, string reason, string? error, CancellationToken ct) => _http.EndInputSessionAsync(sessionId, reason, error, ct);
    /// <summary>The socket was closed because the credential is revoked or expired: enroll again.</summary>
    public event Action<string>? CredentialRejected;

    public CompanionConnection(CompanionClient http, string deviceRowId, CompanionMachineKey key, Func<bool> controlAllowed, Action<string>? log = null)
    {
        _http = http;
        _deviceRowId = deviceRowId;
        _key = key;
        _controlAllowed = controlAllowed;
        _log = log ?? (_ => { });
    }

    private void Set(CompanionLinkState s)
    {
        if (State == s) return;
        State = s;
        StateChanged?.Invoke(s);
    }

    public void Start() => _ = Task.Run(SuperviseAsync);

    /// <summary>After sleep or a network change: drop the socket now; the supervisor reconnects with a fresh ticket.</summary>
    public void Reconnect() => _socket?.Abort();

    private static readonly HashSet<string> EnrollAgain = ["COMPANION_REVOKED", "DEVICE_TOKEN_EXPIRED", "INVALID_DEVICE_TOKEN", "COMPANION_KEY_MISSING"];

    private async Task SuperviseAsync()
    {
        var backoff = TimeSpan.FromSeconds(1);
        while (!_stop.IsCancellationRequested)
        {
            var wait = backoff;
            try
            {
                if (!_controlAllowed()) { Set(CompanionLinkState.Disabled); await Task.Delay(TimeSpan.FromSeconds(2), _stop.Token); continue; }
                if (_pollingOnly) { if (State is not CompanionLinkState.Disconnected) Set(CompanionLinkState.PollingFallback); await Task.Delay(TimeSpan.FromSeconds(2), _stop.Token); continue; }
                Set(CompanionLinkState.Reconnecting);
                var ticket = await _http.WsTicketAsync(_stop.Token);
                if (ticket.Protocol != CompanionSocket.Protocol) { _pollingOnly = true; continue; }
                var socket = await CompanionSocket.ConnectAsync(_http.BaseAddress, ticket.Ticket, _deviceRowId, _key, _log, _stop.Token);
                socket.CommandsAvailable += Signal;
                socket.InputSessionEnded += (id, why) => InputSessionEnded?.Invoke(id, why);
                _socket = socket;
                Set(CompanionLinkState.Connected);
                Signal(); // reconcile and pull whatever waited while it was down
                backoff = TimeSpan.FromSeconds(1);
                var (code, reason) = await socket.Closed;
                _socket = null;
                await socket.DisposeAsync();
                wait = OnClosed(code, reason, ref backoff);
            }
            catch (OperationCanceledException) when (_stop.IsCancellationRequested) { break; }
            catch (NexusApiException ex) when (CompanionAgent.MeansEnrollAgain(ex)) { CredentialRejected?.Invoke(ex.Message); break; }
            catch (NexusApiException ex) when (ex.Status == 503) { wait = TimeSpan.FromMinutes(1); } // paused or switched off on the server
            catch (CompanionSocketRejected ex) { wait = OnClosed(ex.Code, ex.Reason, ref backoff); }
            catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or CompanionSocketException or WebSocketException or ArgumentException) { }
            if (_stop.IsCancellationRequested) break;
            if (State is CompanionLinkState.Connected or CompanionLinkState.Reconnecting) Set(CompanionLinkState.PollingFallback);
            try { await Task.Delay(Jitter(wait), _stop.Token); } catch (OperationCanceledException) { break; }
            if (wait == backoff) backoff = TimeSpan.FromSeconds(Math.Min(backoff.TotalSeconds * 2, 60));
        }
        _socket?.Abort();
    }

    /// <summary>What a close means: enroll again, wait long, stay on polling, or reconnect with backoff.</summary>
    private TimeSpan OnClosed(int code, string reason, ref TimeSpan backoff)
    {
        if (code == 4003 && EnrollAgain.Contains(reason)) { CredentialRejected?.Invoke("The server closed the connection: " + reason); _stop.Cancel(); }
        if (code == 4003 || code == 4000 || code == 4029) return TimeSpan.FromMinutes(1); // paused, replaced by another connection, or full: do not fight
        if (code == 4400) _pollingOnly = true; // this server speaks another protocol version
        return backoff;
    }

    public static TimeSpan Jitter(TimeSpan t) => TimeSpan.FromMilliseconds(t.TotalMilliseconds * (0.7 + Random.Shared.NextDouble() * 0.6));

    private void Signal()
    {
        try { _work.Release(); } catch (SemaphoreFullException) { }
    }

    /// <summary>Between agent ticks: polling every 3 s, or with a ready socket, until the server says there is work (30 s at most).</summary>
    public async Task WaitForWorkAsync(CancellationToken ct)
    {
        if (_socket is null) { await Task.Delay(TimeSpan.FromSeconds(3), ct); return; }
        await _work.WaitAsync(TimeSpan.FromSeconds(30), ct);
    }

    private async Task<T> Via<T>(Func<CompanionSocket, Task<T>> overSocket, Func<Task<T>> overHttps)
    {
        if (_socket is { } s)
        {
            try { return await overSocket(s); }
            catch (CompanionSocketException) { s.Abort(); } // repeat over HTTPS: the server's transitions make that safe
        }
        try
        {
            var r = await overHttps();
            if (_socket is null && State == CompanionLinkState.Disconnected) Set(CompanionLinkState.PollingFallback);
            return r;
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
        {
            if (_socket is null && State != CompanionLinkState.Disabled) Set(CompanionLinkState.Disconnected);
            throw;
        }
    }

    private static JsonObject F(params (string Name, JsonNode? Value)[] fields)
    {
        var o = new JsonObject();
        foreach (var (n, v) in fields) if (v is not null) o[n] = v;
        return o;
    }

    private static JsonObject OutcomeFields(CommandOutcome? o, JsonObject into)
    {
        into["ok"] = o?.Ok ?? false;
        if (o?.Result is not null) into["result"] = JsonSerializer.SerializeToNode(o.Result, Json);
        if (o?.Error is not null) into["error"] = o.Error;
        return into;
    }

    public Task<IReadOnlyList<CompanionCommand>> PollAsync(CancellationToken ct) => Via(
        async s => (IReadOnlyList<CompanionCommand>)(await s.RequestAsync("poll", null, ct)).GetProperty("commands").Deserialize<List<CompanionCommand>>(Json)!,
        () => _http.PollAsync(ct));

    public Task AckAsync(string id, int attempt, CancellationToken ct) => Via(
        s => s.RequestAsync("ack", F(("commandId", id), ("attempt", attempt)), ct), async () => { await _http.AckAsync(id, attempt, ct); return default(JsonElement); });

    public Task StartAsync(string id, int attempt, CancellationToken ct) => Via(
        s => s.RequestAsync("start", F(("commandId", id), ("attempt", attempt)), ct), async () => { await _http.StartAsync(id, attempt, ct); return default(JsonElement); });

    public Task ResultAsync(string id, CommandOutcome o, CancellationToken ct) => Via(
        s => s.RequestAsync("result", OutcomeFields(o, F(("commandId", id))), ct), async () => { await _http.ResultAsync(id, o, ct); return default(JsonElement); });

    public Task DeclineAsync(string id, int attempt, string reason, CancellationToken ct) => Via(
        s => s.RequestAsync("decline", F(("commandId", id), ("attempt", attempt), ("reason", reason)), ct), async () => { await _http.DeclineAsync(id, attempt, reason, ct); return default(JsonElement); });

    public Task<string> ReconcileAsync(string id, int attempt, string journal, CommandOutcome? o, CancellationToken ct) => Via(
        async s => (await s.RequestAsync("reconcile", OutcomeFields(o, F(("commandId", id), ("attempt", attempt), ("journal", journal))), ct)).GetProperty("state").GetString()!,
        () => _http.ReconcileAsync(id, attempt, journal, o, ct));

    public Task<int> EmergencyStopAsync(CancellationToken ct) => Via(
        async s => (await s.RequestAsync("emergency_stop", null, ct)).GetProperty("cancelled").GetInt32(), () => _http.EmergencyStopAsync(ct));

    // a screenshot is far over the socket's message size: always HTTPS
    public Task UploadScreenshotAsync(string id, int attempt, byte[] jpeg, int? screen, CancellationToken ct) => _http.UploadScreenshotAsync(id, attempt, jpeg, screen, ct);

    // credential housekeeping stays on HTTPS
    public Task<CompanionStatus> StatusAsync(CancellationToken ct) => _http.StatusAsync(ct);
    public Task<CompanionRotated> RotateAsync(CancellationToken ct) => _http.RotateAsync(ct);

    public void Dispose()
    {
        _stop.Cancel();
        _socket?.Abort();
        Set(CompanionLinkState.Disabled);
    }
}
