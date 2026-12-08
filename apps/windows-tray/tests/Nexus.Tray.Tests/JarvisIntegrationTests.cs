using System.Diagnostics;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using Nexus.Tray.Models;
using Nexus.Tray.Services;
using Xunit;

namespace Nexus.Tray.Tests;

/// <summary>Runs only against a real, throwaway Nexus API: NEXUS_IT_URL (loopback), NEXUS_IT_USER, NEXUS_IT_PASSWORD. Never production.</summary>
public sealed class IntegrationFactAttribute : FactAttribute
{
    public IntegrationFactAttribute()
    {
        if (Environment.GetEnvironmentVariable("NEXUS_IT_URL") is null) Skip = "Set NEXUS_IT_URL to a throwaway Nexus API to run.";
    }
}

[Trait("Category", "Integration")]
public class JarvisIntegrationTests
{
    private static readonly Uri Url = new(Environment.GetEnvironmentVariable("NEXUS_IT_URL") ?? "http://127.0.0.1:1");
    private static string User => Environment.GetEnvironmentVariable("NEXUS_IT_USER")!;
    private static string Password => Environment.GetEnvironmentVariable("NEXUS_IT_PASSWORD")!;

    private static async Task<(NexusApiClient Client, AuthTokens Tokens)> SignInAsync()
    {
        var client = new NexusApiClient(Url);
        var step = await client.SignInAsync(User, Password);
        return (client, Assert.IsType<SignedIn>(step).Tokens);
    }

    private static async Task<JarvisJobDetail> WaitAsync(NexusApiClient c, string jobId, Func<JarvisJobDetail, bool> done, int seconds = 150)
    {
        var until = DateTime.UtcNow.AddSeconds(seconds);
        while (true)
        {
            var d = await c.GetJobAsync(jobId);
            if (done(d)) return d;
            if (DateTime.UtcNow > until) throw new TimeoutException($"Job {jobId} still {d.Job.State}.");
            await Task.Delay(1500);
        }
    }

    private static Task<JarvisJobDetail> FinishedAsync(NexusApiClient c, string id) => WaitAsync(c, id, d => JobWatch.IsFinished(d.Job.State));
    private static Task<JarvisJobDetail> NeedsApprovalAsync(NexusApiClient c, string id) => WaitAsync(c, id, d => d.Job.State == "AWAITING_APPROVAL" || JobWatch.IsFinished(d.Job.State));

    private static string AddReminder(string title) =>
        $"Use the add_reminder tool to add a reminder titled \"{title}\" due {DateTime.UtcNow.AddDays(2):yyyy-MM-dd}T09:00:00Z. Do nothing else.";

    [IntegrationFact]
    public async Task SignInAndSessionRestore()
    {
        var (_, tokens) = await SignInAsync();
        var restored = new NexusApiClient(Url);
        restored.UseRefreshToken(tokens.RefreshToken);
        var user = await restored.ResumeAsync();
        Assert.Equal(User, user?.Username);
        Assert.NotNull(await restored.GetJobsAsync()); // the restored session reaches Jarvis
    }

    [IntegrationFact]
    public async Task ChatHistoryLivesOnTheServerAndContinuesOnAnotherDevice()
    {
        var (desktop, _) = await SignInAsync();
        var first = await desktop.JarvisChatAsync("For this test, my code word is ZEBRA-41. Just acknowledge it in a few words.", null);
        var (web, _) = await SignInAsync(); // a second signed-in client stands in for the web console
        var latest = (await web.GetJarvisConversationsAsync(1)).Conversations.Single();
        Assert.Equal(first.Conversation.Id, latest.Id);
        Assert.Contains((await web.GetJarvisConversationAsync(latest.Id)).Messages, m => m.Content.Contains("ZEBRA-41"));
        var second = await web.JarvisChatAsync("What code word did I give you in this conversation? Reply with the word only.", latest.Id);
        Assert.Contains("ZEBRA-41", second.Message.Content);
    }

    [IntegrationFact]
    public async Task MemorySavedOnTheWebIsRecalledInANewDesktopConversation()
    {
        var (desktop, tokens) = await SignInAsync();
        using var web = new HttpClient { BaseAddress = Url };
        web.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", tokens.AccessToken);
        var saved = await web.PostAsJsonAsync("api/v1/jarvis/memory", new { content = "The owner's cat is called Biscuit.", category = "fact" });
        Assert.True(saved.IsSuccessStatusCode, await saved.Content.ReadAsStringAsync());
        var reply = await desktop.JarvisChatAsync("What is my cat called? One word.", null);
        Assert.Contains("Biscuit", reply.Message.Content);
    }

    [IntegrationFact]
    public async Task AJobRunsAndItsProgressIsTheServers()
    {
        var (c, _) = await SignInAsync();
        var job = (await c.CreateJobAsync("Use the list_reminders tool and tell me how many open reminders I have.")).Job;
        Assert.Contains((await c.GetJobsAsync()).Jobs, j => j.Id == job.Id);
        var done = await FinishedAsync(c, job.Id);
        Assert.Equal("COMPLETED", done.Job.State);
        Assert.Contains(done.Steps, s => s.ToolId == "list_reminders" && s.Status == "succeeded");
        Assert.False(string.IsNullOrWhiteSpace(done.Job.Outcome));
    }

    [IntegrationFact]
    public async Task ApproveFromTheDesktop_TheServerDecides_AndRejectStopsTheAction()
    {
        var (c, _) = await SignInAsync();
        var job = (await c.CreateJobAsync(AddReminder("IT approve " + Guid.NewGuid().ToString("N")[..6]))).Job;
        var waiting = await NeedsApprovalAsync(c, job.Id);
        Assert.Equal("AWAITING_APPROVAL", waiting.Job.State);
        var step = waiting.Steps.Single(s => s.Status == "awaiting_approval");
        Assert.Equal("add_reminder", step.ToolId);
        Assert.Equal("Yes: the reminder can be deleted from Tasks.", step.Tool?.Reversible);
        Assert.Equal("reminders:write", step.Tool?.Scope);
        await c.DecideStepAsync(job.Id, step.Id, true, step.InputDigest);
        var again = await Assert.ThrowsAsync<NexusApiException>(() => c.DecideStepAsync(job.Id, step.Id, true, step.InputDigest));
        Assert.Equal(409, again.Status); // a second decision is refused by the server
        var done = await FinishedAsync(c, job.Id);
        Assert.Equal("COMPLETED", done.Job.State);
        Assert.True(done.Steps.Single(s => s.Id == step.Id).Verified);

        var other = (await c.CreateJobAsync(AddReminder("IT reject"))).Job;
        var w2 = await NeedsApprovalAsync(c, other.Id);
        var s2 = w2.Steps.Single(s => s.Status == "awaiting_approval");
        var tampered = await Assert.ThrowsAsync<NexusApiException>(() => c.DecideStepAsync(other.Id, s2.Id, true, new string('0', 64)));
        Assert.Equal(409, tampered.Status); // an approval for different input does not count
        await c.DecideStepAsync(other.Id, s2.Id, false, s2.InputDigest);
        var rejected = await FinishedAsync(c, other.Id);
        Assert.Equal("denied", rejected.Steps.Single(s => s.Id == s2.Id).Status);
    }

    [IntegrationFact]
    public async Task PauseHoldsAnApprovedAction_ResumeRunsIt_CancelAndStopEndJobs()
    {
        var (c, _) = await SignInAsync();
        var job = (await c.CreateJobAsync(AddReminder("IT pause"))).Job;
        var waiting = await NeedsApprovalAsync(c, job.Id);
        var step = waiting.Steps.Single(s => s.Status == "awaiting_approval");
        await c.JobActionAsync(job.Id, "pause");
        await c.DecideStepAsync(job.Id, step.Id, true, step.InputDigest);
        var paused = await WaitAsync(c, job.Id, d => d.Job.State == "PAUSED", 30);
        Assert.Equal("approved", paused.Steps.Single(s => s.Id == step.Id).Status); // approved but not run
        await c.JobActionAsync(job.Id, "resume");
        Assert.Equal("COMPLETED", (await FinishedAsync(c, job.Id)).Job.State);

        var cancelMe = (await c.CreateJobAsync(AddReminder("IT cancel"))).Job;
        await NeedsApprovalAsync(c, cancelMe.Id);
        await c.JobActionAsync(cancelMe.Id, "cancel");
        Assert.Equal("CANCELLED", (await FinishedAsync(c, cancelMe.Id)).Job.State);

        var stopMe = (await c.CreateJobAsync(AddReminder("IT stop"))).Job;
        await NeedsApprovalAsync(c, stopMe.Id);
        await c.StopAllJobsAsync();
        Assert.Equal("CANCELLED", (await FinishedAsync(c, stopMe.Id)).Job.State);
    }

    /// <summary>NEXUS_IT_RESTART: ssh arguments that restart the throwaway API and worker containers.</summary>
    [IntegrationFact]
    public async Task AJobWaitingForApprovalSurvivesAServerRestart_AndTheClientReconnects()
    {
        var restart = Environment.GetEnvironmentVariable("NEXUS_IT_RESTART");
        Assert.False(string.IsNullOrEmpty(restart), "Set NEXUS_IT_RESTART to run this test.");
        var (c, _) = await SignInAsync();
        var job = (await c.CreateJobAsync(AddReminder("IT restart"))).Job;
        var step = (await NeedsApprovalAsync(c, job.Id)).Steps.Single(s => s.Status == "awaiting_approval");

        using (var p = Process.Start(new ProcessStartInfo("ssh", restart!) { UseShellExecute = false })!) await p.WaitForExitAsync();
        var failures = 0;
        JarvisJobDetail? back = null;
        for (var i = 0; i < 60 && back is null; i++)
        {
            try { back = await c.GetJobAsync(job.Id); }
            catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or NexusApiException) { failures++; await Task.Delay(2000); }
        }
        Assert.NotNull(back); // the same client, with the same session, works again
        Assert.Equal("AWAITING_APPROVAL", back!.Job.State);
        await c.DecideStepAsync(job.Id, step.Id, true, step.InputDigest);
        Assert.Equal("COMPLETED", (await FinishedAsync(c, job.Id)).Job.State);
    }

    [IntegrationFact]
    public async Task TheClassicAssistantStillAnswers()
    {
        var (c, _) = await SignInAsync();
        var reply = await c.ChatAsync([new ChatTurn("user", "Reply with the single word: ready")]);
        Assert.False(string.IsNullOrWhiteSpace(reply.Reply));
    }
}
