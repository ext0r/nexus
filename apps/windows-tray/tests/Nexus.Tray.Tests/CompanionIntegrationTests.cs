using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using Nexus.Tray.Models;
using Nexus.Tray.Services;
using Xunit;
using Xunit.Abstractions;

namespace Nexus.Tray.Tests;

/// <summary>
/// The desktop companion against a real, throwaway API with JARVIS_COMPANION_ENABLED=true. It switches 2FA on for the
/// test owner (NEXUS_IT_TOTP_URI, from bootstrap), so run it after the other integration tests: --filter Category=Companion.
/// It reads disk space for real; the changes it tries (open Notepad) are cancelled or run with control off, so nothing
/// opens. D3: the same flow over the WebSocket (plain ws through the SSH tunnel: TLS and Caddy are not in this path).
/// NEXUS_IT_RESTART (ssh arguments restarting the throwaway API and worker) is required for the restart part.
/// </summary>
[Trait("Category", "Companion")]
public class CompanionIntegrationTests(ITestOutputHelper output)
{
    private static readonly Uri Url = new(Environment.GetEnvironmentVariable("NEXUS_IT_URL") ?? "http://127.0.0.1:1");

    private static string Totp(string uri, long step)
    {
        var secret = System.Web.HttpUtility.ParseQueryString(new Uri(uri).Query)["secret"]!;
        var key = Base32(secret);
        var counter = BitConverter.GetBytes(step);
        if (BitConverter.IsLittleEndian) Array.Reverse(counter);
        var hash = HMACSHA1.HashData(key, counter);
        var o = hash[^1] & 0x0F;
        var code = ((hash[o] & 0x7F) << 24 | hash[o + 1] << 16 | hash[o + 2] << 8 | hash[o + 3]) % 1_000_000;
        return code.ToString("D6");
    }

    private static byte[] Base32(string s)
    {
        const string alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
        var bits = string.Concat(s.TrimEnd('=').ToUpperInvariant().Select(c => Convert.ToString(alphabet.IndexOf(c), 2).PadLeft(5, '0')));
        return Enumerable.Range(0, bits.Length / 8).Select(i => Convert.ToByte(bits.Substring(i * 8, 8), 2)).ToArray();
    }

    private static long Step => DateTimeOffset.UtcNow.ToUnixTimeSeconds() / 30;

    private static async Task<JarvisJobDetail> WaitAsync(NexusApiClient c, string id, Func<JarvisJobDetail, bool> done, Func<Task>? tick = null)
    {
        var until = DateTime.UtcNow.AddSeconds(150);
        while (true)
        {
            if (tick is not null) await tick();
            var d = await c.GetJobAsync(id);
            if (done(d)) return d;
            if (DateTime.UtcNow > until) throw new TimeoutException($"Job {id} still {d.Job.State}.");
            await Task.Delay(1500);
        }
    }

    /// <summary>Counts HTTPS calls by route, to tell socket delivery from polling.</summary>
    private sealed class Counting() : DelegatingHandler(new HttpClientHandler())
    {
        public readonly ConcurrentDictionary<string, int> Hits = new();
        public int Of(string route) => Hits.GetValueOrDefault(route);
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var path = request.RequestUri!.AbsolutePath;
            var route = path.EndsWith("/commands/poll") ? "poll" : path.EndsWith("/ws-ticket") ? "ticket" : path.Contains("/commands/") ? "command" : "other";
            Hits.AddOrUpdate(route, 1, (_, n) => n + 1);
            return base.SendAsync(request, ct);
        }
    }

    private sealed class CountingExecutor : ICommandExecutor
    {
        private readonly LocalExecutor _inner = new();
        public int Runs;
        public string? Refusal(string kind, JsonElement input) => _inner.Refusal(kind, input);
        public Task<CommandOutcome> RunAsync(string kind, JsonElement input, CancellationToken ct) { Interlocked.Increment(ref Runs); return _inner.RunAsync(kind, input, ct); }
    }

    private static async Task Until(Func<bool> condition, string what, int seconds = 40)
    {
        var until = DateTime.UtcNow.AddSeconds(seconds);
        while (!condition())
        {
            if (DateTime.UtcNow > until) throw new TimeoutException("Still waiting for: " + what);
            await Task.Delay(200);
        }
    }

    private const string ReadDisk = "Use the pc_disk_usage tool once to read this PC's disk space, then report the free space of each drive. Do nothing else.";

    [IntegrationFact]
    public async Task EnrollRunRefuseAndRevoke()
    {
        var totpUri = Environment.GetEnvironmentVariable("NEXUS_IT_TOTP_URI") ?? throw new InvalidOperationException("Set NEXUS_IT_TOTP_URI.");
        var restart = Environment.GetEnvironmentVariable("NEXUS_IT_RESTART");
        Assert.False(string.IsNullOrEmpty(restart), "Set NEXUS_IT_RESTART to run this test.");
        var owner = new NexusApiClient(Url);
        var tokens = Assert.IsType<SignedIn>(await owner.SignInAsync(Environment.GetEnvironmentVariable("NEXUS_IT_USER")!, Environment.GetEnvironmentVariable("NEXUS_IT_PASSWORD")!)).Tokens;
        using var raw = new HttpClient { BaseAddress = Url };
        raw.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", tokens.AccessToken);
        var dir = Directory.CreateTempSubdirectory("nexus-it-companion-").FullName;
        using var key = CompanionMachineKey.Create(Path.Combine(dir, "key.bin"));

        // 1. enrolment needs 2FA on and a fresh code (a code is accepted once, so enrol in the next 30 s window)
        var enrollTooEarly = await Assert.ThrowsAsync<NexusApiException>(() => owner.EnrollCompanionAsync(Totp(totpUri, Step), "it-pc-0001", "IT PC", key.PublicKeySpki));
        Assert.Equal("TOTP_REQUIRED", enrollTooEarly.Code);
        var used = Step;
        (await raw.PostAsJsonAsync("api/v1/auth/2fa/enable", new { code = Totp(totpUri, used) })).EnsureSuccessStatusCode();
        while (Step == used) await Task.Delay(1000);
        var enrolled = await owner.EnrollCompanionAsync(Totp(totpUri, Step), "it-pc-0001", "IT PC", key.PublicKeySpki);
        var token = enrolled.GetProperty("token").GetString()!;
        var rowId = enrolled.GetProperty("deviceId").GetString()!;
        Assert.InRange((enrolled.GetProperty("expiresAt").GetDateTimeOffset() - DateTimeOffset.UtcNow).TotalDays, 29.9, 30.1);

        // 2. bound to the machine and its key; and the owner's session is not a companion credential
        var counting = new Counting();
        using var companion = new CompanionClient(Url, token, "it-pc-0001", key, counting);
        Assert.Equal("IT PC", (await companion.StatusAsync(default)).Name);
        using var elsewhere = new CompanionClient(Url, token, "another-pc", key);
        Assert.Equal("DEVICE_MISMATCH", (await Assert.ThrowsAsync<NexusApiException>(() => elsewhere.StatusAsync(default))).Code);
        using var thiefKey = CompanionMachineKey.Create(Path.Combine(dir, "thief.bin"));
        using var thief = new CompanionClient(Url, token, "it-pc-0001", thiefKey); // the token and machine id stolen, not the key
        Assert.Equal("SIGNATURE_INVALID", (await Assert.ThrowsAsync<NexusApiException>(() => thief.StatusAsync(default))).Code);
        using var ownerAsCompanion = new CompanionClient(Url, tokens.AccessToken, "it-pc-0001", key);
        Assert.Equal(403, (await Assert.ThrowsAsync<NexusApiException>(() => ownerAsCompanion.StatusAsync(default))).Status);
        var companionOnOwnerRoute = new HttpClient { BaseAddress = Url };
        companionOnOwnerRoute.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        companionOnOwnerRoute.DefaultRequestHeaders.Add("X-Nexus-Device-Id", "it-pc-0001");
        // unsigned, it is refused before the scope check (401); signed, the server suite shows 403 on every owner route
        Assert.Equal(401, (int)(await companionOnOwnerRoute.GetAsync("api/v1/jarvis/jobs")).StatusCode);

        // D5: what the PC reports about itself is off until the owner switches pc:read on
        var offRead = await owner.CreateJobAsync(ReadDisk, null);
        var denied = await WaitAsync(owner, offRead.Job.Id, d => JobWatch.IsFinished(d.Job.State));
        Assert.Contains(denied.Steps, st => st.ToolId == "pc_disk_usage" && st.Status == "denied");
        (await raw.PutAsJsonAsync("api/v1/jarvis/permissions/pc:read", new { level = 1 })).EnsureSuccessStatusCode();

        // 3. the live link: socket ready, then a read is delivered and reported over it, with no HTTPS polling
        var log = new ConcurrentQueue<string>();
        var states = new ConcurrentQueue<CompanionLinkState>();
        var control = true;
        string? rejected = null;
        var link = new CompanionConnection(companion, rowId, key, () => control, log.Enqueue);
        link.StateChanged += states.Enqueue;
        link.CredentialRejected += why => rejected = why;
        link.Start();
        await Until(() => link.State == CompanionLinkState.Connected, "socket connected");
        var exec = new CountingExecutor();
        var journalPath = Path.Combine(dir, "journal.jsonl");
        var agent = new CompanionAgent(link, new CommandJournal(journalPath), exec, () => control, (t, b) => output.WriteLine($"notify: {t} {b}"), link.WaitForWorkAsync);
        agent.Start();
        var pollsBefore = counting.Of("poll");
        var read = await owner.CreateJobAsync(ReadDisk, null);
        var done = await WaitAsync(owner, read.Job.Id, d => JobWatch.IsFinished(d.Job.State));
        foreach (var st in done.Steps) output.WriteLine($"read step {st.ToolId} {st.Status} reason={st.Reason ?? "(none)"}");
        Assert.Equal("COMPLETED", done.Job.State);
        Assert.Contains(done.Steps, st => st.ToolId == "pc_disk_usage" && st.Status == "succeeded");
        Assert.Equal(CompanionLinkState.Connected, link.State);
        Assert.Equal(pollsBefore, counting.Of("poll")); // test 9: delivered over the socket, not by polling
        Assert.Equal(0, counting.Of("command"));
        Assert.Equal(1, exec.Runs);

        // 4. emergency stop over the socket: the Job waiting for approval is cancelled; nothing opens
        var change = await owner.CreateJobAsync("Use the pc_open_app tool to open notepad. Do nothing else.", null);
        await WaitAsync(owner, change.Job.Id, d => d.Job.State == "AWAITING_APPROVAL" || JobWatch.IsFinished(d.Job.State));
        Assert.True(await link.EmergencyStopAsync(default) >= 1);
        Assert.Equal("CANCELLED", (await WaitAsync(owner, change.Job.Id, d => JobWatch.IsFinished(d.Job.State))).Job.State);

        // 5. test 17: the socket goes away -> polling takes over and delivers; test 18: it comes back with a fresh ticket
        var tickets = counting.Of("ticket");
        link.PreferSocket = false;
        await Until(() => link.State == CompanionLinkState.PollingFallback, "polling fallback");
        pollsBefore = counting.Of("poll");
        var polled = await owner.CreateJobAsync(ReadDisk, null);
        Assert.Equal("COMPLETED", (await WaitAsync(owner, polled.Job.Id, d => JobWatch.IsFinished(d.Job.State))).Job.State);
        Assert.True(counting.Of("poll") > pollsBefore);
        Assert.True(counting.Of("command") > 0); // ack, start, result went over HTTPS
        link.PreferSocket = true;
        await Until(() => link.State == CompanionLinkState.Connected, "socket back");
        Assert.Equal(tickets + 1, counting.Of("ticket"));
        Assert.Equal(2, exec.Runs);

        // 6. test 19: the API and worker restart while connected; the link recovers and nothing runs twice
        using (var p = Process.Start(new ProcessStartInfo("ssh", restart!) { UseShellExecute = false })!) await p.WaitForExitAsync();
        await Until(() => link.State != CompanionLinkState.Connected, "link noticed the restart", 60);
        await Until(() => link.State == CompanionLinkState.Connected, "socket after restart", 120);
        var afterRestart = await owner.CreateJobAsync(ReadDisk, null);
        Assert.Equal("COMPLETED", (await WaitAsync(owner, afterRestart.Job.Id, d => JobWatch.IsFinished(d.Job.State))).Job.State);
        Assert.Equal(3, exec.Runs);

        // 7. test 23: the owner's switch closes the socket and refuses polling; nothing is delivered
        (await raw.PutAsJsonAsync("api/v1/jarvis/companion/switch", new { disabled = true })).EnsureSuccessStatusCode();
        await Until(() => link.State != CompanionLinkState.Connected, "switch closes the socket");
        Assert.Equal("COMPANION_PAUSED", (await Assert.ThrowsAsync<NexusApiException>(() => companion.PollAsync(default))).Code);
        Assert.Null(rejected); // paused is not "enroll again"
        (await raw.PutAsJsonAsync("api/v1/jarvis/companion/switch", new { disabled = false })).EnsureSuccessStatusCode();
        agent.Dispose();

        // 8. a change approved while control is off here: the PC declines and nothing opens (HTTPS, one tick at a time)
        var change2 = await owner.CreateJobAsync("Use the pc_open_app tool to open notepad. Do nothing else.", null);
        var waiting = await WaitAsync(owner, change2.Job.Id, d => d.Job.State == "AWAITING_APPROVAL" || JobWatch.IsFinished(d.Job.State));
        var step = Assert.Single(waiting.Steps, st => st.Status == "awaiting_approval");
        output.WriteLine($"approval card: reason={step.Reason ?? "(none)"} reversible={step.Tool?.Reversible} input={step.Input}");
        Assert.Equal("IT PC", step.Input.GetProperty("deviceName").GetString());
        Assert.Equal("pc:control", step.Tool?.Scope);
        await owner.DecideStepAsync(change2.Job.Id, step.Id, true, step.InputDigest);
        var manual = new CompanionAgent(companion, new CommandJournal(journalPath), exec, () => false, (t, b) => output.WriteLine($"notify: {t} {b}"));
        var refused = await WaitAsync(owner, change2.Job.Id, d => JobWatch.IsFinished(d.Job.State), () => manual.RunOnceAsync(default));
        var after = Assert.Single(refused.Steps, st => st.ToolId == "pc_open_app");
        Assert.Equal("failed", after.Status);
        Assert.Contains("declined", after.Error);
        Assert.Equal(3, exec.Runs);

        // 8b. D4: a real screenshot of this PC's desktop (approved), uploaded over HTTPS and read by Claude Haiku 5.5.
        // Only the step state and the answer's length are printed: the screen is private.
        var look = await owner.CreateJobAsync("Use the pc_screenshot tool once to look at this PC's screen, then tell me in one sentence which applications are visible. Do nothing else.", null);
        var asks = await WaitAsync(owner, look.Job.Id, d => d.Job.State == "AWAITING_APPROVAL" || JobWatch.IsFinished(d.Job.State));
        var shotStep = Assert.Single(asks.Steps, st => st.Status == "awaiting_approval");
        Assert.Equal("pc_screenshot", shotStep.ToolId);
        Assert.Equal("pc:screen", shotStep.Tool?.Scope);
        await owner.DecideStepAsync(look.Job.Id, shotStep.Id, true, shotStep.InputDigest);
        var viewer = new CompanionAgent(companion, new CommandJournal(journalPath), new LocalExecutor(), () => true, (t, b) => output.WriteLine($"notify: {t}"));
        var seen = await WaitAsync(owner, look.Job.Id, d => JobWatch.IsFinished(d.Job.State), () => viewer.RunOnceAsync(default));
        foreach (var st in seen.Steps) output.WriteLine($"vision step {st.ToolId} {st.Status} error={st.Error ?? "(none)"}");
        Assert.Equal("COMPLETED", seen.Job.State);
        Assert.Contains(seen.Steps, st => st.ToolId == "pc_screenshot" && st.Status == "succeeded");
        Assert.False(string.IsNullOrWhiteSpace(seen.Job.Outcome));
        output.WriteLine($"vision answer: {seen.Job.Outcome!.Length} chars, model {seen.Job.Model}");
        Assert.DoesNotContain("pixels", File.ReadAllText(journalPath), StringComparison.OrdinalIgnoreCase);
        Assert.True(new FileInfo(journalPath).Length < 64_000); // no image in the journal

        // 8c. D5 reads through the real companion (pc:read is on): no approval, results to the model
        var reads = await owner.CreateJobAsync("Use pc_get_memory_usage once and pc_list_running_apps once, then say the memory use in percent and how many apps are open. Do nothing else.", null);
        var readDone = await WaitAsync(owner, reads.Job.Id, d => JobWatch.IsFinished(d.Job.State), () => viewer.RunOnceAsync(default));
        foreach (var st in readDone.Steps) output.WriteLine($"d5 read step {st.ToolId} {st.Status}");
        Assert.Equal("COMPLETED", readDone.Job.State);
        Assert.Contains(readDone.Steps, st => st.ToolId == "pc_get_memory_usage" && st.Status == "succeeded");
        Assert.Contains(readDone.Steps, st => st.ToolId == "pc_list_running_apps" && st.Status == "succeeded");
        output.WriteLine($"d5 read answer: {readDone.Job.Outcome!.Length} chars");

        // 8d. D5 close: the test opens Paint itself, then Jarvis closes exactly that process after the owner approves
        var paintBefore = Process.GetProcessesByName("mspaint").Select(p => { using (p) return p.Id; }).ToHashSet();
        Assert.True((await new LocalExecutor().RunAsync("pc_open_app", JsonDocument.Parse("""{"app":"paint"}""").RootElement, default)).Ok);
        await Task.Delay(2500);
        var paintPid = Process.GetProcessesByName("mspaint").Select(p => { using (p) return p.Id; }).Single(id => !paintBefore.Contains(id));
        var closeOff = await owner.CreateJobAsync($"Use pc_close_app once with pid {paintPid} and app mspaint. Do nothing else.", null);
        Assert.Contains((await WaitAsync(owner, closeOff.Job.Id, d => JobWatch.IsFinished(d.Job.State))).Steps, st => st.ToolId == "pc_close_app" && st.Status == "denied");
        (await raw.PutAsJsonAsync("api/v1/jarvis/permissions/pc:apps:manage", new { level = 4 })).EnsureSuccessStatusCode();
        var close = await owner.CreateJobAsync($"Use pc_close_app once with pid {paintPid} and app mspaint. Do nothing else.", null);
        var closeAsks = await WaitAsync(owner, close.Job.Id, d => d.Job.State == "AWAITING_APPROVAL" || JobWatch.IsFinished(d.Job.State));
        var closeStep = Assert.Single(closeAsks.Steps, st => st.Status == "awaiting_approval"); // level 4, and still asks
        Assert.Equal("pc:apps:manage", closeStep.Tool?.Scope);
        await owner.DecideStepAsync(close.Job.Id, closeStep.Id, true, closeStep.InputDigest);
        var closed = await WaitAsync(owner, close.Job.Id, d => JobWatch.IsFinished(d.Job.State), () => viewer.RunOnceAsync(default));
        foreach (var st in closed.Steps) output.WriteLine($"d5 close step {st.ToolId} {st.Status} verified={st.Verified} error={st.Error ?? "(none)"}");
        Assert.Equal("COMPLETED", closed.Job.State);
        Assert.Contains(closed.Steps, st => st.ToolId == "pc_close_app" && st.Status == "succeeded" && st.Verified == true);
        Assert.DoesNotContain(Process.GetProcessesByName("mspaint"), p => { using (p) return p.Id == paintPid; });
        // the same command again (a duplicate delivery or a re-poll) runs nothing
        await viewer.RunOnceAsync(default);

        // 9. test 22: revoked in the Security Center while the socket is up: closed at once; the owner stays signed in
        await Until(() => link.State == CompanionLinkState.Connected, "socket before revoke", 90);
        await owner.RevokeDeviceAsync(rowId);
        await Until(() => rejected is not null, "revocation closes the socket", 15);
        output.WriteLine("rejected: " + rejected);
        Assert.Equal(401, (await Assert.ThrowsAsync<NexusApiException>(() => companion.StatusAsync(default))).Status);
        Assert.NotNull(await owner.GetJobsAsync());
        link.Dispose();

        // test 8 (PC side): the link's log has states and close codes only
        foreach (var line in log) output.WriteLine("log: " + line);
        Assert.NotEmpty(log);
        Assert.DoesNotContain(log, l => l.Contains(token) || l.Contains("nx_dev_") || l.Contains("ticket", StringComparison.OrdinalIgnoreCase));
        output.WriteLine("states: " + string.Join(" > ", states));
        Directory.Delete(dir, recursive: true);
    }
}
