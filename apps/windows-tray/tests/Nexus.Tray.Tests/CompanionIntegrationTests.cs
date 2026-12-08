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
/// It reads disk space for real; the change it tries (open Notepad) runs with control off, so nothing opens.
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

    [IntegrationFact]
    public async Task EnrollRunRefuseAndRevoke()
    {
        var totpUri = Environment.GetEnvironmentVariable("NEXUS_IT_TOTP_URI") ?? throw new InvalidOperationException("Set NEXUS_IT_TOTP_URI.");
        var owner = new NexusApiClient(Url);
        var tokens = Assert.IsType<SignedIn>(await owner.SignInAsync(Environment.GetEnvironmentVariable("NEXUS_IT_USER")!, Environment.GetEnvironmentVariable("NEXUS_IT_PASSWORD")!)).Tokens;
        using var raw = new HttpClient { BaseAddress = Url };
        raw.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", tokens.AccessToken);

        // 1. enrolment needs 2FA on and a fresh code (a code is accepted once, so enrol in the next 30 s window)
        var enrollTooEarly = await Assert.ThrowsAsync<NexusApiException>(() => owner.EnrollCompanionAsync(Totp(totpUri, Step), "it-pc-0001", "IT PC"));
        Assert.Equal("TOTP_REQUIRED", enrollTooEarly.Code);
        var used = Step;
        (await raw.PostAsJsonAsync("api/v1/auth/2fa/enable", new { code = Totp(totpUri, used) })).EnsureSuccessStatusCode();
        while (Step == used) await Task.Delay(1000);
        var enrolled = await owner.EnrollCompanionAsync(Totp(totpUri, Step), "it-pc-0001", "IT PC");
        var token = enrolled.GetProperty("token").GetString()!;
        var rowId = enrolled.GetProperty("deviceId").GetString()!;
        Assert.InRange((enrolled.GetProperty("expiresAt").GetDateTimeOffset() - DateTimeOffset.UtcNow).TotalDays, 29.9, 30.1);

        // 2. bound to the machine; and the owner's session is not a companion credential
        using var companion = new CompanionClient(Url, token, "it-pc-0001");
        Assert.Equal("IT PC", (await companion.StatusAsync(default)).Name);
        using var elsewhere = new CompanionClient(Url, token, "another-pc");
        Assert.Equal(401, (await Assert.ThrowsAsync<NexusApiException>(() => elsewhere.StatusAsync(default))).Status);
        using var ownerAsCompanion = new CompanionClient(Url, tokens.AccessToken, "it-pc-0001");
        Assert.Equal(403, (await Assert.ThrowsAsync<NexusApiException>(() => ownerAsCompanion.StatusAsync(default))).Status);
        var companionOnOwnerRoute = new HttpClient { BaseAddress = Url };
        companionOnOwnerRoute.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        companionOnOwnerRoute.DefaultRequestHeaders.Add("X-Nexus-Device-Id", "it-pc-0001");
        Assert.Equal(403, (int)(await companionOnOwnerRoute.GetAsync("api/v1/jarvis/jobs")).StatusCode);

        var journalPath = Path.Combine(Directory.CreateTempSubdirectory("nexus-it-journal-").FullName, "journal.jsonl");
        var control = true;
        var agent = new CompanionAgent(companion, new CommandJournal(journalPath), new LocalExecutor(), () => control, (t, b) => output.WriteLine($"notify: {t} {b}"));

        // 3. a read runs on this PC through the real queue
        var read = await owner.CreateJobAsync("Use the pc_disk_usage tool once to read this PC's disk space, then report the free space of each drive. Do nothing else.", null);
        var done = await WaitAsync(owner, read.Job.Id, d => JobWatch.IsFinished(d.Job.State), () => agent.RunOnceAsync(default));
        foreach (var s in done.Steps) output.WriteLine($"read step {s.ToolId} {s.Status} reason={s.Reason ?? "(none)"}");
        Assert.Equal("COMPLETED", done.Job.State);
        Assert.Contains(done.Steps, s => s.ToolId == "pc_disk_usage" && s.Status == "succeeded");

        // 4. a change: the card names the PC; approved, but control is off here, so the PC declines and nothing opens
        var change = await owner.CreateJobAsync("Use the pc_open_app tool to open notepad. Do nothing else.", null);
        var waiting = await WaitAsync(owner, change.Job.Id, d => d.Job.State == "AWAITING_APPROVAL" || JobWatch.IsFinished(d.Job.State));
        var step = Assert.Single(waiting.Steps, s => s.Status == "awaiting_approval");
        output.WriteLine($"approval card: reason={step.Reason ?? "(none)"} reversible={step.Tool?.Reversible} input={step.Input}");
        Assert.Equal("IT PC", step.Input.GetProperty("deviceName").GetString());
        Assert.Equal("pc:control", step.Tool?.Scope);
        await owner.DecideStepAsync(change.Job.Id, step.Id, true, step.InputDigest);
        control = false;
        var refused = await WaitAsync(owner, change.Job.Id, d => JobWatch.IsFinished(d.Job.State), () => agent.RunOnceAsync(default));
        var after = Assert.Single(refused.Steps, s => s.ToolId == "pc_open_app");
        Assert.Equal("failed", after.Status);
        Assert.Contains("declined", after.Error);

        // 5. revoked in the Security Center: the next call is refused, while the owner stays signed in
        await owner.RevokeDeviceAsync(rowId);
        Assert.Equal(401, (await Assert.ThrowsAsync<NexusApiException>(() => companion.StatusAsync(default))).Status);
        Assert.NotNull(await owner.GetJobsAsync());
    }
}
