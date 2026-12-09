using System.Text.Json;
using Nexus.Tray.Services;
using Xunit;

namespace Nexus.Tray.Tests;

/// <summary>D6 session rules with a recording input sink and a fake desktop: nothing reaches Windows here.</summary>
public class InputSessionTests
{
    internal sealed class Sink : IInputSink
    {
        public readonly List<string> Events = [];
        public readonly HashSet<string> Down = [];
        public Action? OnEach;
        private void Add(string e, string id, bool down) { Events.Add(e); if (down) Down.Add(id); else Down.Remove(id); OnEach?.Invoke(); }
        public void MoveTo(int x, int y) { Events.Add($"move {x},{y}"); OnEach?.Invoke(); }
        public void Button(MouseButton b, bool down) => Add($"{b} {(down ? "down" : "up")}", b.ToString(), down);
        public void Wheel(int n) { Events.Add($"wheel {n}"); OnEach?.Invoke(); }
        public void Key(ushort vk, bool down, bool ext) => Add($"key {vk:X2} {(down ? "down" : "up")}", "vk" + vk, down);
        public void Char(char c, bool down) => Add($"char {c} {(down ? "down" : "up")}", "c" + c, down);
    }

    internal sealed class Desktop : IDesktopState
    {
        public string? Blocked;
        public IntPtr Fg = 42;
        public int Pid = 777;
        public string Name = "notepad";
        public bool Elevated, Minimized, FrontOk = true;
        public TimeSpan Idle = TimeSpan.FromSeconds(10);
        public string? BlockedDesktop() => Blocked;
        public IntPtr Foreground() => Fg;
        public int ProcessOf(IntPtr h) => h == 42 ? Pid : 1;
        public IntPtr FindWindow(int pid, string title) => pid == Pid && title == "Test" ? 42 : IntPtr.Zero;
        public bool IsMinimized(IntPtr h) => Minimized;
        public (int Left, int Top, int Width, int Height)? ClientArea(IntPtr h) => (100, 200, 400, 300);
        public bool ElevatedOrUnknown(int pid) => Elevated;
        public string? ProcessName(int pid) => pid == Pid ? Name : null;
        public TimeSpan OwnerIdle() => Idle;
        public bool BringToFront(IntPtr h) => FrontOk;
    }

    internal sealed class Indicator : IControlIndicator
    {
        public bool Shown;
        public void Show(string t, DateTimeOffset e) => Shown = true;
        public void Hide() => Shown = false;
    }

    internal sealed class Watch : IOwnerInputWatch
    {
        public Action? Fire;
        public bool On;
        public void Start(Action a) { Fire = a; On = true; }
        public void Stop() => On = false;
    }

    private sealed class Rig
    {
        public readonly Sink Sink = new();
        public readonly Desktop Desktop = new();
        public readonly Indicator Indicator = new();
        public readonly Watch Watch = new();
        public bool Control = true, Hotkey = true, Live = true;
        public DateTimeOffset Now = DateTimeOffset.UtcNow;
        public readonly List<(string Id, string Reason, bool ServerKnows)> Ends = [];
        public readonly InputSessionManager M;
        public Rig()
        {
            M = new InputSessionManager(Sink, Desktop, Indicator, Watch, () => Control, () => Hotkey, () => Live, () => Now);
            M.Ended += (id, r, s) => Ends.Add((id, r, s));
        }
        public async Task<CommandOutcome> Start(object? extra = null) =>
            await M.StartAsync(Json(new { session = "s1", minutes = 5, keyboard = true, mouse = true, window_pid = 777, window_title = "Test" }, extra), CancellationToken.None);
        public CommandOutcome Act(object o) => M.Act(Json(o, new { session = "s1" }));
    }

    private static JsonElement Json(object o, object? extra = null)
    {
        var d = JsonSerializer.SerializeToNode(o)!.AsObject();
        if (extra is not null) foreach (var (k, v) in JsonSerializer.SerializeToNode(extra)!.AsObject()) d[k] = v?.DeepClone();
        return JsonSerializer.SerializeToElement(d);
    }

    [Fact]
    public void ValidatesOnThisPcToo()
    {
        static string? R(string kind, object o) => InputSessionManager.Refusal(kind, Json(o, new { session = "s1" }));
        Assert.Null(R("pc_control_session", new { minutes = 5, keyboard = true, mouse = false, window_pid = 1, window_title = "x" }));
        Assert.NotNull(R("pc_control_session", new { minutes = 6, keyboard = true, window_pid = 1, window_title = "x" }));
        Assert.NotNull(R("pc_control_session", new { minutes = 5, keyboard = false, mouse = false, window_pid = 1, window_title = "x" }));
        Assert.Null(R("pc_input", new { action = "type", text = "hello" }));
        Assert.NotNull(R("pc_input", new { action = "type", text = "a\u0007" }));
        Assert.NotNull(R("pc_input", new { action = "type", text = new string('a', 201) }));
        Assert.NotNull(R("pc_input", new { action = "key", key = "win" }));
        Assert.NotNull(R("pc_input", new { action = "key", key = "f4" }));
        Assert.NotNull(R("pc_input", new { action = "key", key = "a" }));
        Assert.Null(R("pc_input", new { action = "key", key = "a", ctrl = true }));
        Assert.NotNull(R("pc_input", new { action = "key", key = "escape", ctrl = true }));
        Assert.NotNull(R("pc_input", new { action = "click", x = -1, y = 0 }));
        Assert.NotNull(R("pc_input", new { action = "scroll", x = 1, y = 1, amount = 0 }));
        Assert.NotNull(R("pc_input", new { action = "run", command = "calc" }));
        Assert.NotNull(InputSessionManager.Refusal("pc_input", Json(new { action = "type", text = "x" }))); // no session id
    }

    [Fact]
    public async Task RefusesToStartWhenItIsNotSafe()
    {
        async Task<string?> Why(Action<Rig> setup) { var r = new Rig(); setup(r); var o = await r.Start(); Assert.False(r.Indicator.Shown); return o.Ok ? null : o.Error; }
        Assert.Contains("Ctrl+Alt+End", await Why(r => r.Hotkey = false));
        Assert.Contains("live connection", await Why(r => r.Live = false));
        Assert.Contains("switched off", await Why(r => r.Control = false));
        Assert.Contains("locked", await Why(r => r.Desktop.Blocked = "pc_locked"));
        Assert.Contains("security prompt", await Why(r => r.Desktop.Blocked = "secure_desktop"));
        Assert.Contains("never controlled", await Why(r => r.Desktop.Name = "powershell"));
        Assert.Contains("never controlled", await Why(r => r.Desktop.Name = "explorer"));
        Assert.Contains("administrator", await Why(r => r.Desktop.Elevated = true));
        Assert.Contains("minimized", await Why(r => r.Desktop.Minimized = true));
        Assert.Contains("front", await Why(r => r.Desktop.FrontOk = false));
        Assert.Contains("using the PC", await Why(r => r.Desktop.Idle = TimeSpan.Zero));
    }

    [Fact]
    public async Task TypesClicksAndPressesKeysThenHoldsNothing()
    {
        var r = new Rig();
        Assert.True((await r.Start()).Ok);
        Assert.True(r.Indicator.Shown);
        Assert.True(r.Watch.On);
        Assert.True(r.Act(new { action = "type", text = "hi" }).Ok);
        Assert.True(r.Act(new { action = "click", x = 10, y = 20 }).Ok);
        Assert.True(r.Act(new { action = "key", key = "a", ctrl = true, shift = true }).Ok);
        Assert.Equal(["char h down", "char h up", "char i down", "char i up", "move 110,220", "Left down", "Left up", "key A2 down", "key A0 down", "key 41 down", "key 41 up", "key A2 up", "key A0 up"], r.Sink.Events);
        Assert.Empty(r.Sink.Down);
        Assert.False(r.Act(new { action = "click", x = 400, y = 1 }).Ok); // outside the client area
        Assert.Contains("already running", (await r.Start(new { session = "s2" })).Error);
    }

    [Fact]
    public async Task OwnerInputEndsItAndReleasesWhatWasHeld()
    {
        var r = new Rig();
        await r.Start();
        // the owner grabs the mouse while ctrl is held for a shortcut
        r.Sink.OnEach = () => { if (r.Sink.Events.Count == 1) r.Watch.Fire!(); };
        var o = r.Act(new { action = "key", key = "c", ctrl = true });
        Assert.False(o.Ok);
        Assert.Contains("part way", o.Error);
        Assert.Empty(r.Sink.Down); // ctrl released
        Assert.Equal([("s1", "owner_input", false)], r.Ends);
        Assert.False(r.Indicator.Shown);
        Assert.False(r.Watch.On);
        Assert.False(r.Act(new { action = "type", text = "x" }).Ok);
        r.M.End("s1", "hotkey"); // a second end changes nothing
        Assert.Single(r.Ends);
    }

    [Theory]
    [InlineData("secure_desktop")]
    [InlineData("pc_locked")]
    [InlineData("window_changed")]
    [InlineData("expired")]
    [InlineData("control_disabled")]
    [InlineData("companion_disconnected")]
    public async Task EachStopConditionEndsItMidAction(string reason)
    {
        var r = new Rig();
        await r.Start();
        r.Sink.OnEach = () =>
        {
            if (r.Sink.Events.Count != 3) return;
            switch (reason)
            {
                case "secure_desktop" or "pc_locked": r.Desktop.Blocked = reason; break;
                case "window_changed": r.Desktop.Fg = 99; break;
                case "expired": r.Now = r.Now.AddMinutes(6); break;
                case "control_disabled": r.Control = false; break;
                case "companion_disconnected": r.Live = false; break;
            }
        };
        var o = r.Act(new { action = "type", text = "abcdef" });
        Assert.False(o.Ok);
        Assert.Equal(2, r.Sink.Events.Count(e => e.EndsWith(" up"))); // stopped after the 2nd character
        Assert.Empty(r.Sink.Down);
        Assert.Equal(reason, r.Ends.Single().Reason);
    }

    [Fact]
    public async Task TheServersEndIsNotReportedBack()
    {
        var r = new Rig();
        await r.Start();
        r.M.End("s1", "emergency_stop", serverKnows: true);
        Assert.Equal([("s1", "emergency_stop", true)], r.Ends);
        r.M.EndActive("hotkey"); // nothing left to end
        Assert.Single(r.Ends);
        Assert.False(r.Act(new { action = "type", text = "x" }).Ok);
    }

    [Fact]
    public void OffInThisBuildUnlessExplicitlyEnabled()
    {
        // the release build ships D6 switched off until its real-desktop safety run has passed
        Assert.Null(Environment.GetEnvironmentVariable("NEXUS_ENABLE_INPUT_CONTROL"));
        Assert.False(InputSessionManager.EnabledOnThisPc);
        var executor = new LocalExecutor(); // what StartCompanion builds when it is off
        var start = Json(new { session = "s1", minutes = 5, keyboard = true, window_pid = 1, window_title = "x" });
        Assert.Contains("not available", executor.Refusal("pc_control_session", start));
        Assert.Contains("not available", executor.Refusal("pc_input", Json(new { session = "s1", action = "type", text = "hi" })));
    }

    [Fact]
    public void OnlyPhysicalInputCountsAsTheOwner()
    {
        Assert.True(LowLevelOwnerInputWatch.IsOwner(0x00, 0x10));
        Assert.False(LowLevelOwnerInputWatch.IsOwner(0x10, 0x10)); // LLKHF_INJECTED
        Assert.False(LowLevelOwnerInputWatch.IsOwner(0x01, 0x01)); // LLMHF_INJECTED
        Assert.True(LowLevelOwnerInputWatch.IsOwner(0x80, 0x01));
    }
}
