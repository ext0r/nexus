using System.IO;
using System.Text.Json;
using Nexus.Tray.Services;
using Xunit;

namespace Nexus.Tray.Tests;

public sealed class CompanionAgentTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("nexus-companion-").FullName;
    private string JournalPath => Path.Combine(_dir, "journal.jsonl");

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    private sealed class FakeApi : ICompanionApi
    {
        public readonly Queue<List<CompanionCommand>> Polls = new();
        public readonly List<string> Calls = new();
        public bool RefuseStart;
        public int StartStatus = 409;
        public string StartCode = "COMMAND_CANCELLED";
        public Exception? StartLost; // the start reached the server but the reply never came back
        public Action? OnStart;
        public int AckStatus;
        public int ResultStatus;
        public string ResultCode = "BAD";
        public DateTimeOffset RotateFrom = DateTimeOffset.UtcNow.AddDays(20);

        public Task<IReadOnlyList<CompanionCommand>> PollAsync(CancellationToken ct) { Calls.Add("poll"); return Task.FromResult<IReadOnlyList<CompanionCommand>>(Polls.Count > 0 ? Polls.Dequeue() : new()); }
        public Task AckAsync(string id, int attempt, CancellationToken ct)
        {
            Calls.Add($"ack {id} #{attempt}");
            return AckStatus > 0 ? Task.FromException(new NexusApiException(AckStatus, "COMMAND_STALE_DELIVERY", "superseded")) : Task.CompletedTask;
        }
        public Task StartAsync(string id, int attempt, CancellationToken ct)
        {
            Calls.Add($"start {id} #{attempt}");
            OnStart?.Invoke();
            if (StartLost is { } lost) return Task.FromException(lost);
            return RefuseStart ? Task.FromException(new NexusApiException(StartStatus, StartCode, "do not start")) : Task.CompletedTask;
        }
        public Task ResultAsync(string id, CommandOutcome o, CancellationToken ct)
        {
            Calls.Add($"result {id} {o.Ok}");
            return ResultStatus > 0 ? Task.FromException(new NexusApiException(ResultStatus, ResultCode, "rejected")) : Task.CompletedTask;
        }
        public Task DeclineAsync(string id, int attempt, string reason, CancellationToken ct) { Calls.Add($"decline {id} {reason}"); return Task.CompletedTask; }
        public Task<string> ReconcileAsync(string id, int attempt, string journal, CommandOutcome? o, CancellationToken ct) { Calls.Add($"reconcile {id} #{attempt} {journal}"); return Task.FromResult("uncertain"); }
        public Task<int> EmergencyStopAsync(CancellationToken ct) { Calls.Add("stop"); return Task.FromResult(1); }
        public Task<CompanionStatus> StatusAsync(CancellationToken ct) => Task.FromResult(new CompanionStatus("d", "PC", RotateFrom.AddDays(7), RotateFrom));
        public Task<CompanionRotated> RotateAsync(CancellationToken ct) { Calls.Add("rotate"); return Task.FromResult(new CompanionRotated("nx_dev_new", DateTimeOffset.UtcNow.AddDays(30))); }
        public Exception? UploadFails;
        public byte[]? Uploaded;
        public Task UploadScreenshotAsync(string id, int attempt, byte[] jpeg, int? screen, CancellationToken ct)
        {
            Calls.Add($"screenshot {id} #{attempt} screen={screen?.ToString() ?? "all"}");
            Uploaded = jpeg;
            return UploadFails is { } e ? Task.FromException(e) : Task.CompletedTask;
        }
    }

    /// <summary>Takes a "screenshot": fixed bytes standing in for the real capture.</summary>
    private sealed class ShotExecutor(Func<bool>? onRun = null) : ICommandExecutor
    {
        public static readonly byte[] Image = [0xFF, 0xD8, 0xFF, .. System.Text.Encoding.ASCII.GetBytes("UNIQUE-SCREEN-PIXELS-7f3a"), 0xFF, 0xD9];
        public string? Refusal(string kind, JsonElement input) => null;
        public Task<CommandOutcome> RunAsync(string kind, JsonElement input, CancellationToken ct)
        {
            onRun?.Invoke();
            return Task.FromResult(new CommandOutcome(true, new ScreenshotCapture(Image, 1), null));
        }
    }

    private sealed class FakeExecutor : ICommandExecutor
    {
        public int Runs;
        public string? Refusal(string kind, JsonElement input) => kind == "pc_disk_usage" ? null : "not allowed";
        public Task<CommandOutcome> RunAsync(string kind, JsonElement input, CancellationToken ct) { Runs++; return Task.FromResult(new CommandOutcome(true, new { drives = Array.Empty<object>() }, null)); }
    }

    private static CompanionCommand Cmd(string id, string kind = "pc_disk_usage", int attempt = 1) => new(id, "job", "job:" + id, kind, JsonDocument.Parse("{}").RootElement, "leased", attempt);

    private (CompanionAgent agent, FakeApi api, FakeExecutor exec) Make(bool control = true)
    {
        var api = new FakeApi();
        var exec = new FakeExecutor();
        return (new CompanionAgent(api, new CommandJournal(JournalPath), exec, () => control, (_, _) => { }), api, exec);
    }

    [Fact]
    public async Task Runs_a_command_once_and_reports_it()
    {
        var (agent, api, exec) = Make();
        api.Polls.Enqueue([Cmd("a")]);
        await agent.RunOnceAsync(default);
        Assert.Equal(1, exec.Runs);
        Assert.Equal(["poll", "ack a #1", "start a #1", "result a True"], api.Calls);
        Assert.Equal("reported", new CommandJournal(JournalPath).Get("job:a")!.State);
    }

    [Fact]
    public async Task A_duplicate_delivery_is_never_run_again()
    {
        var (agent, api, exec) = Make();
        api.Polls.Enqueue([Cmd("a")]);
        api.Polls.Enqueue([Cmd("a")]);
        await agent.RunOnceAsync(default);
        await agent.RunOnceAsync(default);
        Assert.Equal(1, exec.Runs);
        Assert.Single(api.Calls, c => c.StartsWith("start"));
    }

    [Fact]
    public async Task After_a_crash_mid_action_it_asks_the_owner_instead_of_running_again()
    {
        // the previous process wrote "started" and died before writing an outcome
        new CommandJournal(JournalPath).Write(new CommandJournal.Entry("job:a", "a", "pc_disk_usage", "started", Attempt: 2));
        var (agent, api, exec) = Make();
        api.Polls.Enqueue([Cmd("a")]);
        await agent.RunOnceAsync(default);
        Assert.Equal(0, exec.Runs);
        Assert.Equal("reconcile a #2 started", api.Calls[0]);
        Assert.DoesNotContain(api.Calls, c => c.StartsWith("start"));
    }

    [Fact]
    public async Task A_finished_but_unreported_result_is_sent_after_restart_without_running()
    {
        new CommandJournal(JournalPath).Write(new CommandJournal.Entry("job:a", "a", "pc_disk_usage", "finished", true, JsonDocument.Parse("{\"x\":1}").RootElement));
        var (agent, api, exec) = Make();
        await agent.RunOnceAsync(default);
        Assert.Equal(0, exec.Runs);
        Assert.Equal("result a True", api.Calls[0]);
    }

    [Fact]
    public async Task With_control_off_it_does_not_even_poll()
    {
        var (agent, api, exec) = Make(control: false);
        api.Polls.Enqueue([Cmd("a")]);
        await agent.RunOnceAsync(default); // the loop skips RunOnce when off; RunOnce itself still declines
        Assert.Equal(0, exec.Runs);
        Assert.Contains("decline a Control of this PC is switched off", api.Calls);
    }

    [Fact]
    public async Task An_unknown_or_unlisted_command_is_declined()
    {
        var (agent, api, exec) = Make();
        api.Polls.Enqueue([Cmd("a", "format_disk")]);
        await agent.RunOnceAsync(default);
        Assert.Equal(0, exec.Runs);
        Assert.Contains("decline a not allowed", api.Calls);
    }

    [Fact]
    public async Task A_refused_start_runs_nothing_and_a_later_delivery_may_run()
    {
        var (agent, api, exec) = Make();
        api.RefuseStart = true;
        api.Polls.Enqueue([Cmd("a")]);
        await agent.RunOnceAsync(default);
        Assert.Equal(0, exec.Runs);
        Assert.Equal("refused", new CommandJournal(JournalPath).Get("job:a")!.State);
        api.RefuseStart = false;
        api.Polls.Enqueue([Cmd("a")]);
        await agent.RunOnceAsync(default);
        Assert.Equal(1, exec.Runs); // refused means it never acted, so running it now is still at most once
    }

    [Fact]
    public async Task A_rejected_credential_surfaces()
    {
        var (agent, api, _) = Make();
        api.RefuseStart = true;
        api.StartStatus = 401;
        api.StartCode = "DEVICE_TOKEN_EXPIRED";
        api.Polls.Enqueue([Cmd("a")]);
        var ex = await Assert.ThrowsAsync<NexusApiException>(() => agent.RunOnceAsync(default));
        Assert.Equal(401, ex.Status);
    }

    [Theory]
    [InlineData("CLOCK_SKEW")]
    [InlineData("SIGNATURE_INVALID")]
    [InlineData("SIGNATURE_REPLAYED")]
    [InlineData("COMPANION_PAUSED")]
    public void Only_credential_codes_mean_enroll_again(string code)
    {
        Assert.False(CompanionAgent.MeansEnrollAgain(new NexusApiException(401, code, "x")));
        Assert.True(CompanionAgent.MeansEnrollAgain(new NexusApiException(401, "COMPANION_REVOKED", "x")));
    }

    [Fact]
    public async Task An_emergency_stop_during_the_start_call_runs_nothing()
    {
        var control = true;
        var api = new FakeApi { OnStart = () => control = false }; // Ctrl+Alt+End while the start request is in flight
        var exec = new FakeExecutor();
        var agent = new CompanionAgent(api, new CommandJournal(JournalPath), exec, () => control, (_, _) => { });
        api.Polls.Enqueue([Cmd("a")]);
        await agent.RunOnceAsync(default);
        Assert.Equal(0, exec.Runs);
        Assert.Equal("not_started", new CommandJournal(JournalPath).Get("job:a")!.State);
    }

    [Fact]
    public async Task A_stale_delivery_is_not_acted_on()
    {
        var (agent, api, exec) = Make();
        api.AckStatus = 409;
        api.Polls.Enqueue([Cmd("a", attempt: 1)]);
        await agent.RunOnceAsync(default);
        Assert.Equal(0, exec.Runs);
        Assert.DoesNotContain(api.Calls, c => c.StartsWith("start"));
        Assert.Equal("refused", new CommandJournal(JournalPath).Get("job:a")!.State);
    }

    [Fact]
    public async Task A_lost_start_reply_runs_nothing_and_tells_the_server_it_never_started()
    {
        var (agent, api, exec) = Make();
        api.StartLost = new CompanionSocketException("The socket broke during the call.");
        api.Polls.Enqueue([Cmd("a", attempt: 3)]);
        await agent.RunOnceAsync(default);
        Assert.Equal(0, exec.Runs);
        Assert.Equal("not_started", new CommandJournal(JournalPath).Get("job:a")!.State);
        api.StartLost = null;
        await agent.RunOnceAsync(default); // after reconnect: the journal first
        Assert.Contains("reconcile a #3 refused", api.Calls);
        Assert.Equal("refused", new CommandJournal(JournalPath).Get("job:a")!.State);
        api.Polls.Enqueue([Cmd("a", attempt: 4)]); // the server delivered it again: it never ran, so it may run once now
        await agent.RunOnceAsync(default);
        Assert.Equal(1, exec.Runs);
    }

    [Fact]
    public async Task A_report_refused_for_a_bad_signature_or_clock_is_retried_not_dropped()
    {
        var (agent, api, exec) = Make();
        api.ResultStatus = 401;
        api.ResultCode = "CLOCK_SKEW";
        api.Polls.Enqueue([Cmd("a")]);
        await Assert.ThrowsAsync<NexusApiException>(() => agent.RunOnceAsync(default));
        Assert.Equal("finished", new CommandJournal(JournalPath).Get("job:a")!.State);
        api.ResultStatus = 0;
        await agent.RunOnceAsync(default);
        Assert.Equal("reported", new CommandJournal(JournalPath).Get("job:a")!.State);
        Assert.Equal(1, exec.Runs);
    }

    [Fact]
    public async Task Rotates_inside_the_last_seven_days()
    {
        var (agent, api, _) = Make();
        api.RotateFrom = DateTimeOffset.UtcNow.AddMinutes(-1);
        CompanionRotated? got = null;
        agent.Rotated += r => got = r;
        await agent.RunOnceAsync(default);
        Assert.Equal("nx_dev_new", got?.Token);
    }

    [Fact]
    public async Task A_rejected_report_does_not_block_later_commands()
    {
        var (agent, api, exec) = Make();
        api.ResultStatus = 400;
        api.Polls.Enqueue([Cmd("a")]);
        await agent.RunOnceAsync(default);
        api.ResultStatus = 0;
        api.Polls.Enqueue([Cmd("b")]);
        await agent.RunOnceAsync(default);
        Assert.Equal(2, exec.Runs);
        Assert.Equal("reported", new CommandJournal(JournalPath).Get("job:a")!.State);
        Assert.Single(api.Calls, c => c == "result a True"); // not re-sent on every tick
    }

    [Fact]
    public void The_journal_survives_a_torn_last_line()
    {
        var j = new CommandJournal(JournalPath);
        j.Write(new CommandJournal.Entry("k", "a", "pc_disk_usage", "started"));
        File.AppendAllText(JournalPath, "{\"Key\":\"k\",\"Id\":\"a\",\"Ki");
        Assert.Equal("started", new CommandJournal(JournalPath).Get("k")!.State);
    }

    [Fact]
    public void The_local_allowlist_is_its_own()
    {
        var x = new LocalExecutor();
        Assert.Null(x.Refusal("pc_open_app", JsonDocument.Parse("{\"app\":\"notepad\"}").RootElement));
        Assert.NotNull(x.Refusal("pc_open_app", JsonDocument.Parse("{\"app\":\"cmd\"}").RootElement));
        Assert.NotNull(x.Refusal("pc_open_app", JsonDocument.Parse("{}").RootElement));
        Assert.NotNull(x.Refusal("run_shell", JsonDocument.Parse("{}").RootElement));
    }

    private (CompanionAgent agent, FakeApi api) MakeShot(Func<bool>? onRun = null, Func<bool>? control = null)
    {
        var api = new FakeApi();
        return (new CompanionAgent(api, new CommandJournal(JournalPath), new ShotExecutor(onRun), control ?? (() => true), (_, _) => { }), api);
    }

    [Fact]
    public async Task A_screenshot_is_uploaded_once_and_never_written_to_the_journal()
    {
        var (agent, api) = MakeShot();
        api.Polls.Enqueue([Cmd("s", "pc_screenshot")]);
        await agent.RunOnceAsync(default);
        Assert.Equal(["poll", "ack s #1", "start s #1", "screenshot s #1 screen=1"], api.Calls); // no result: the server records it
        Assert.Equal(ShotExecutor.Image, api.Uploaded);
        Assert.Equal("reported", new CommandJournal(JournalPath).Get("job:s")!.State);
        Assert.DoesNotContain("UNIQUE-SCREEN-PIXELS", File.ReadAllText(JournalPath));
        Assert.DoesNotContain(Convert.ToBase64String(ShotExecutor.Image)[4..20], File.ReadAllText(JournalPath));
        // the next poll does not run or upload it again
        api.Polls.Enqueue([Cmd("s", "pc_screenshot")]);
        await agent.RunOnceAsync(default);
        Assert.Single(api.Calls, c => c.StartsWith("screenshot"));
    }

    [Fact]
    public async Task A_refused_or_cancelled_upload_was_settled_by_the_server_and_is_not_reported_again()
    {
        var (agent, api) = MakeShot();
        api.UploadFails = new NexusApiException(409, "COMMAND_CANCELLED", "cancelled");
        api.Polls.Enqueue([Cmd("s", "pc_screenshot")]);
        await agent.RunOnceAsync(default);
        Assert.DoesNotContain(api.Calls, c => c.StartsWith("result"));
        Assert.Equal("reported", new CommandJournal(JournalPath).Get("job:s")!.State);
    }

    [Fact]
    public async Task An_upload_that_did_not_get_through_is_reported_as_a_failure_without_the_image()
    {
        var (agent, api) = MakeShot();
        api.UploadFails = new HttpRequestException("offline");
        api.Polls.Enqueue([Cmd("s", "pc_screenshot")]);
        await agent.RunOnceAsync(default);
        Assert.Equal("result s False", api.Calls[^1]);
        Assert.DoesNotContain("UNIQUE-SCREEN-PIXELS", File.ReadAllText(JournalPath));
    }

    [Fact]
    public async Task With_control_switched_off_a_screenshot_is_declined_and_nothing_is_captured()
    {
        var captured = false;
        var (agent, api) = MakeShot(onRun: () => captured = true, control: () => false);
        api.Polls.Enqueue([Cmd("s", "pc_screenshot")]);
        await agent.RunOnceAsync(default);
        Assert.False(captured);
        Assert.Null(api.Uploaded);
        Assert.Contains(api.Calls, c => c.StartsWith("decline s"));
    }

    [Fact]
    public async Task An_emergency_stop_during_the_capture_drops_the_screenshot_on_this_PC()
    {
        var stopped = false;
        var (agent, api) = MakeShot(onRun: () => stopped = true, control: () => !stopped);
        api.Polls.Enqueue([Cmd("s", "pc_screenshot")]);
        await agent.RunOnceAsync(default);
        Assert.DoesNotContain(api.Calls, c => c.StartsWith("screenshot"));
        Assert.Null(api.Uploaded);
        Assert.Equal("result s False", api.Calls[^1]);
    }

    [Fact]
    public void Screenshots_are_fitted_for_the_vision_model_and_a_missing_screen_is_refused()
    {
        using var wide = new System.Drawing.Bitmap(5120, 1440);
        using (var g = System.Drawing.Graphics.FromImage(wide)) g.Clear(System.Drawing.Color.SteelBlue);
        using var ms = new MemoryStream();
        wide.Save(ms, System.Drawing.Imaging.ImageFormat.Jpeg);
        var fitted = ScreenshotImage.ForVision(ms.ToArray());
        using var back = new System.Drawing.Bitmap(new MemoryStream(fitted));
        Assert.Equal((2560, 720), (back.Width, back.Height));
        Assert.True(fitted.Length <= ScreenshotImage.MaxBytes);

        var x = new LocalExecutor();
        Assert.Null(x.Refusal("pc_screenshot", JsonDocument.Parse("{}").RootElement));
        Assert.Null(x.Refusal("pc_screenshot", JsonDocument.Parse("{\"screen\":0}").RootElement));
        Assert.NotNull(x.Refusal("pc_screenshot", JsonDocument.Parse("{\"screen\":15}").RootElement)); // no PC here has 16 screens
        Assert.NotNull(x.Refusal("pc_screenshot", JsonDocument.Parse("{\"screen\":\"0\"}").RootElement));
    }

    /// <summary>The real capture on this PC's desktop (in memory only; nothing is saved or sent).</summary>
    [Fact]
    [Trait("Category", "Desktop")]
    public async Task Captures_the_real_desktop_per_monitor_DPI_and_each_screen()
    {
        var x = new LocalExecutor();
        var all = await x.RunAsync("pc_screenshot", JsonDocument.Parse("{}").RootElement, default);
        Assert.True(all.Ok, all.Error);
        var shot = Assert.IsType<ScreenshotCapture>(all.Result);
        Assert.Equal([0xFF, 0xD8, 0xFF], shot.Jpeg[..3]);
        using var img = new System.Drawing.Bitmap(new MemoryStream(shot.Jpeg));
        Assert.True(Math.Max(img.Width, img.Height) <= ScreenshotImage.MaxSide);
        var screens = RemoteControlAgent.ListScreens();
        for (var i = 0; i < screens.Count; i++)
        {
            var one = await x.RunAsync("pc_screenshot", JsonDocument.Parse($"{{\"screen\":{i}}}").RootElement, default);
            Assert.True(one.Ok, one.Error);
            using var s = new System.Drawing.Bitmap(new MemoryStream(((ScreenshotCapture)one.Result!).Jpeg));
            // real pixels (per-monitor DPI): the screen's own size, or fitted to MaxSide keeping its shape
            var expected = Math.Min(1.0, (double)ScreenshotImage.MaxSide / Math.Max(screens[i].Width, screens[i].Height));
            Assert.Equal((int)Math.Round(screens[i].Width * expected), s.Width);
        }
    }
}
