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
        public int ResultStatus;
        public DateTimeOffset RotateFrom = DateTimeOffset.UtcNow.AddDays(20);

        public Task<IReadOnlyList<CompanionCommand>> PollAsync(CancellationToken ct) { Calls.Add("poll"); return Task.FromResult<IReadOnlyList<CompanionCommand>>(Polls.Count > 0 ? Polls.Dequeue() : new()); }
        public Task AckAsync(string id, CancellationToken ct) { Calls.Add("ack " + id); return Task.CompletedTask; }
        public Task StartAsync(string id, CancellationToken ct)
        {
            Calls.Add("start " + id);
            return RefuseStart ? Task.FromException(new NexusApiException(StartStatus, "COMMAND_CANCELLED", "do not start")) : Task.CompletedTask;
        }
        public Task ResultAsync(string id, CommandOutcome o, CancellationToken ct)
        {
            Calls.Add($"result {id} {o.Ok}");
            return ResultStatus > 0 ? Task.FromException(new NexusApiException(ResultStatus, "BAD", "rejected")) : Task.CompletedTask;
        }
        public Task DeclineAsync(string id, string reason, CancellationToken ct) { Calls.Add($"decline {id} {reason}"); return Task.CompletedTask; }
        public Task<string> ReconcileAsync(string id, string journal, CommandOutcome? o, CancellationToken ct) { Calls.Add($"reconcile {id} {journal}"); return Task.FromResult("uncertain"); }
        public Task<CompanionStatus> StatusAsync(CancellationToken ct) => Task.FromResult(new CompanionStatus("d", "PC", RotateFrom.AddDays(7), RotateFrom));
        public Task<CompanionRotated> RotateAsync(CancellationToken ct) { Calls.Add("rotate"); return Task.FromResult(new CompanionRotated("nx_dev_new", DateTimeOffset.UtcNow.AddDays(30))); }
    }

    private sealed class FakeExecutor : ICommandExecutor
    {
        public int Runs;
        public string? Refusal(string kind, JsonElement input) => kind == "pc_disk_usage" ? null : "not allowed";
        public Task<CommandOutcome> RunAsync(string kind, JsonElement input, CancellationToken ct) { Runs++; return Task.FromResult(new CommandOutcome(true, new { drives = Array.Empty<object>() }, null)); }
    }

    private static CompanionCommand Cmd(string id, string kind = "pc_disk_usage") => new(id, "job:" + id, kind, JsonDocument.Parse("{}").RootElement, "leased");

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
        Assert.Equal(["poll", "ack a", "start a", "result a True"], api.Calls);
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
        new CommandJournal(JournalPath).Write(new CommandJournal.Entry("job:a", "a", "pc_disk_usage", "started"));
        var (agent, api, exec) = Make();
        api.Polls.Enqueue([Cmd("a")]);
        await agent.RunOnceAsync(default);
        Assert.Equal(0, exec.Runs);
        Assert.Equal("reconcile a started", api.Calls[0]);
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
        api.Polls.Enqueue([Cmd("a")]);
        var ex = await Assert.ThrowsAsync<NexusApiException>(() => agent.RunOnceAsync(default));
        Assert.Equal(401, ex.Status);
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
}
