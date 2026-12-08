using System.Diagnostics;
using System.IO;
using System.Text.Json;
using Nexus.Tray.Services;
using Xunit;
using Xunit.Abstractions;

namespace Nexus.Tray.Tests;

/// <summary>
/// D5 commands on this PC. Facts without a trait are local checks. The "Desktop" ones act on the real desktop of
/// whoever runs them: they open Notepad, Calculator and Paint, and close only processes they started themselves.
/// Media controls are never pressed here (they would change the owner's real playback): only the status is read.
/// </summary>
public class PcCommandsTests(ITestOutputHelper output)
{
    private static JsonElement J(string json) => JsonDocument.Parse(json).RootElement;
    private static readonly LocalExecutor X = new();

    [Fact]
    public void Malicious_or_malformed_arguments_are_refused_on_this_PC_too()
    {
        Assert.Null(X.Refusal("pc_close_app", J("""{"pid":4242,"app":"mspaint"}""")));
        Assert.Null(X.Refusal("pc_check_app_running", J("""{"app":"Spotify"}""")));
        foreach (var bad in new[]
        {
            """{"pid":4242,"app":"C:\\Windows\\System32\\cmd.exe"}""", """{"pid":4242,"app":"mspaint.exe /f"}""", """{"pid":4242,"app":"a&&b"}""",
            """{"pid":4242,"app":"../evil"}""", """{"pid":4242,"app":""}""", """{"pid":0,"app":"mspaint"}""", """{"pid":-5,"app":"mspaint"}""",
            """{"pid":"4242","app":"mspaint"}""", """{"pid":4242}""", """{"app":"mspaint"}""", """{"pid":99999999999,"app":"mspaint"}""", "[]", "null"
        }) Assert.NotNull(X.Refusal("pc_close_app", J(bad)));
        foreach (var bad in new[] { """{"app":"cmd /c dir"}""", """{"app":"*"}""", """{"app":1}""", "{}" }) Assert.NotNull(X.Refusal("pc_check_app_running", J(bad)));
        Assert.NotNull(X.Refusal("pc_run_shell", J("{}")));
        Assert.NotNull(X.Refusal("pc_kill_process", J("""{"pid":4}""")));
    }

    [Theory]
    [InlineData("lsass")]
    [InlineData("csrss")]
    [InlineData("winlogon")]
    [InlineData("explorer")]
    [InlineData("MsMpEng")]
    [InlineData("Nexus.Tray")]
    [InlineData("svchost")]
    public async Task System_security_and_Nexus_processes_are_never_closed(string name)
    {
        Assert.NotNull(X.Refusal("pc_close_app", J($$"""{"pid":4242,"app":"{{name}}"}""")));
        var direct = await PcCommands.CloseAsync(4242, name, default); // even if the refusal were skipped
        Assert.False(direct.Ok);
        Assert.Contains("stays running", direct.Error);
    }

    [Fact]
    public async Task A_process_is_closed_only_if_its_id_still_belongs_to_the_named_app_and_it_has_a_window()
    {
        using var self = Process.GetCurrentProcess();
        // this test host under another name: the id is not that app any more
        var renamed = await PcCommands.CloseAsync(self.Id, "mspaint", default);
        Assert.False(renamed.Ok);
        Assert.Contains("no longer mspaint", renamed.Error);
        // Nexus never closes itself (here: the process running these tests)
        var itself = await PcCommands.CloseAsync(self.Id, self.ProcessName, default);
        Assert.False(itself.Ok);
        Assert.Contains("stays running", itself.Error);
        // a process without a window is never ended (this one is started here, hidden, and stopped by the test)
        using var hidden = Process.Start(new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "PING.EXE"), "-n 30 127.0.0.1") { CreateNoWindow = true, UseShellExecute = false, RedirectStandardOutput = true })!;
        try
        {
            var windowless = await PcCommands.CloseAsync(hidden.Id, hidden.ProcessName, default);
            Assert.False(windowless.Ok);
            Assert.Contains("no window", windowless.Error);
            Assert.False(hidden.HasExited);
        }
        finally { hidden.Kill(); }
        var gone = await PcCommands.CloseAsync(int.MaxValue - 7, "mspaint", default);
        Assert.False(gone.Ok);
        Assert.Contains("nothing was closed", gone.Error);
    }

    [Fact]
    public void The_largest_possible_window_list_fits_one_socket_message()
    {
        var title = new string('W', PcCommands.MaxTitle);
        var worst = new { windows = Enumerable.Range(0, PcCommands.MaxEntries).Select(i => new { app = new string('a', 64), pid = int.MaxValue, title }), truncated = true };
        var bytes = JsonSerializer.SerializeToUtf8Bytes(new { ok = true, result = worst });
        output.WriteLine($"worst case: {bytes.Length} bytes");
        Assert.True(bytes.Length < 12 * 1024); // the socket takes 16 KiB per message, with the envelope
    }

    // ---------- real desktop ----------

    private async Task<JsonElement> Read(string kind, string input = "{}")
    {
        var o = await X.RunAsync(kind, J(input), default);
        Assert.True(o.Ok, o.Error);
        var json = JsonSerializer.SerializeToElement(o.Result);
        Assert.True(JsonSerializer.SerializeToUtf8Bytes(o.Result).Length < 12 * 1024);
        return json;
    }

    [Fact]
    [Trait("Category", "Desktop")]
    public async Task Reads_the_real_PC_apps_windows_and_system()
    {
        var apps = await Read("pc_list_running_apps");
        Assert.True(apps.GetProperty("apps").GetArrayLength() > 0);
        output.WriteLine($"apps with a window: {apps.GetProperty("apps").GetArrayLength()}"); // names stay private: not printed
        var windows = await Read("pc_list_open_windows");
        foreach (var w in windows.GetProperty("windows").EnumerateArray()) Assert.InRange(w.GetProperty("title").GetString()!.Length, 1, PcCommands.MaxTitle);
        var active = await Read("pc_get_active_window");
        output.WriteLine($"active window present: {active.GetProperty("window").ValueKind == JsonValueKind.Object}");
        var explorer = await Read("pc_check_app_running", """{"app":"explorer"}""");
        Assert.True(explorer.GetProperty("running").GetBoolean());
        Assert.False((await Read("pc_check_app_running", """{"app":"NoSuchApp123"}""")).GetProperty("running").GetBoolean());

        var cpu = (await Read("pc_get_cpu_usage")).GetProperty("percent").GetDouble();
        Assert.InRange(cpu, 0, 100);
        var mem = await Read("pc_get_memory_usage");
        Assert.True(mem.GetProperty("totalGb").GetDouble() > 0);
        Assert.InRange(mem.GetProperty("percentUsed").GetInt32(), 1, 100);
        var net = await Read("pc_get_network_status");
        Assert.Equal(JsonValueKind.True, net.GetProperty("online").ValueKind);
        var up = await Read("pc_get_uptime");
        Assert.True(up.GetProperty("uptimeSeconds").GetInt64() > 0);
        var sys = await Read("pc_get_system_info");
        Assert.Equal(Environment.ProcessorCount, sys.GetProperty("logicalProcessors").GetInt32());
        // nothing that names the machine or the owner
        var all = string.Join(" ", new[] { sys, net, mem, up }.Select(e => e.GetRawText()));
        Assert.DoesNotContain(Environment.MachineName, all, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain(Environment.UserName, all, StringComparison.OrdinalIgnoreCase);
        output.WriteLine($"cpu {cpu}%, memory {mem.GetProperty("percentUsed")}%, os {sys.GetProperty("os")}, online {net.GetProperty("online")}");
    }

    [Fact]
    [Trait("Category", "Desktop")]
    public async Task Media_status_is_read_truthfully()
    {
        var status = await Read("pc_get_media_status");
        output.WriteLine($"media session present: {status.GetProperty("session").ValueKind == JsonValueKind.Object}, playing: {status.GetProperty("playing")}");
    }

    /// <summary>Opens each allowlisted app for real, then closes only the processes this test started, gracefully.</summary>
    [Theory]
    [Trait("Category", "Desktop")]
    [InlineData("notepad")]
    [InlineData("calculator")]
    [InlineData("paint")]
    public async Task Opens_an_allowlisted_app_and_closes_only_what_it_started(string app)
    {
        var processName = LocalExecutor.Apps[app].Process;
        var before = Process.GetProcessesByName(processName).Select(p => { using (p) return p.Id; }).ToHashSet();
        var opened = await X.RunAsync("pc_open_app", J($$"""{"app":"{{app}}"}"""), default);
        Assert.True(opened.Ok, opened.Error);
        var r = JsonSerializer.SerializeToElement(opened.Result);
        output.WriteLine($"{app}: open result {r.GetRawText()}, already running before: {before.Count > 0}");

        // its window takes a moment; then close what this test started, never the owner's own instances
        await Task.Delay(2500);
        var started = Process.GetProcessesByName(processName).Select(p => { using (p) return p.Id; }).Where(id => !before.Contains(id)).ToList();
        if (before.Count == 0) Assert.True(r.GetProperty("running").GetBoolean(), $"{app} did not start");
        foreach (var pid in started)
        {
            var closed = await X.RunAsync("pc_close_app", J($$"""{"pid":{{pid}},"app":"{{processName}}"}"""), default);
            output.WriteLine($"{app}: close {pid}: ok={closed.Ok} {closed.Error}");
            Assert.True(closed.Ok, closed.Error);
            // a classic app exits; a Store app (Calculator) loses its window and may stay suspended for a while
            var c = JsonSerializer.SerializeToElement(closed.Result);
            if (c.GetProperty("exited").GetBoolean()) Assert.True(Process.GetProcessesByName(processName).All(p => { using (p) return p.Id != pid; }));
            else Assert.DoesNotContain(PcCommands.VisibleWindows(), w => w.Pid == pid);
        }
    }
}
