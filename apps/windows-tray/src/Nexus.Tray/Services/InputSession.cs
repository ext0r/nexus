using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;

namespace Nexus.Tray.Services;

/// <summary>Sends input to Windows. The real one calls SendInput; tests record.</summary>
public interface IInputSink
{
    void MoveTo(int screenX, int screenY);
    void Button(MouseButton button, bool down);
    void Wheel(int notches);
    void Key(ushort vk, bool down, bool extended);
    void Char(char c, bool down);
}

public enum MouseButton { Left, Right }

/// <summary>What the session needs to know about the desktop. The real one asks Windows; tests fake it.</summary>
public interface IDesktopState
{
    /// <summary>null when input goes to the normal desktop; "pc_locked" or "secure_desktop" otherwise.</summary>
    string? BlockedDesktop();
    IntPtr Foreground();
    int ProcessOf(IntPtr hwnd);
    /// <summary>A visible top-level window of that process with that title (exact first, then contained).</summary>
    IntPtr FindWindow(int pid, string title);
    bool IsMinimized(IntPtr hwnd);
    /// <summary>the window's client area in screen pixels; null when it is gone</summary>
    (int Left, int Top, int Width, int Height)? ClientArea(IntPtr hwnd);
    /// <summary>true when the process runs elevated or can not be inspected (treated as elevated)</summary>
    bool ElevatedOrUnknown(int pid);
    string? ProcessName(int pid);
    TimeSpan OwnerIdle();
    bool BringToFront(IntPtr hwnd);
}

/// <summary>The visible control-active indicator. Must never take focus or clicks.</summary>
public interface IControlIndicator
{
    void Show(string windowTitle, DateTimeOffset expiresAt);
    void Hide();
}

/// <summary>Watches for the owner's own keyboard and mouse while a session runs. Installed per session, removed after.</summary>
public interface IOwnerInputWatch
{
    void Start(Action ownerInput);
    void Stop();
}

/// <summary>
/// D6: one keyboard/mouse control session at a time, approved on the server for one window. Every action is checked
/// before it is sent and between every key and button event; the session ends on the first stop condition and
/// releases everything it holds. Nothing is recorded: the owner-input watch looks only at whether input was injected.
/// </summary>
public sealed class InputSessionManager : IDisposable
{
    /// <summary>Never controlled: shells, admin tools, security and password tools, the shell itself, and Nexus.</summary>
    public static readonly IReadOnlySet<string> BlockedProcesses = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "cmd", "powershell", "pwsh", "windowsterminal", "wt", "conhost", "openconsole", "wsl", "bash", "regedit", "taskmgr", "mmc",
        "consent", "explorer", "nexus.tray", "nexus", "systemsettings", "credentialuibroker", "logonui", "lsass", "keepass", "keepassxc",
        "1password", "bitwarden", "securityhealthsystray", "windowsdefender", "msiexec", "devenv", "code"
    };

    private static readonly Dictionary<string, (ushort Vk, bool Extended)> Keys = BuildKeys();
    private const ushort VkControl = 0xA2, VkShift = 0xA0;

    private readonly IInputSink _sink;
    private readonly IDesktopState _desktop;
    private readonly IControlIndicator _indicator;
    private readonly IOwnerInputWatch _ownerWatch;
    private readonly Func<bool> _controlAllowed;
    private readonly Func<bool> _stopHotkeyReady;
    private readonly Func<bool> _linkLive;
    private readonly Func<DateTimeOffset> _now;
    private readonly object _gate = new();
    private readonly HashSet<ushort> _heldKeys = [];
    private readonly HashSet<MouseButton> _heldButtons = [];
    private Session? _session;
    private Timer? _watchdog;

    private sealed record Session(string Id, IntPtr Hwnd, int Pid, string Title, bool Keyboard, bool Mouse, DateTimeOffset ExpiresAt)
    {
        public volatile bool Ended;
    }

    /// <summary>A session ended: its id, why, and whether the server already knows (it ended it).</summary>
    public event Action<string, string, bool>? Ended;

    public InputSessionManager(IInputSink sink, IDesktopState desktop, IControlIndicator indicator, IOwnerInputWatch ownerWatch,
        Func<bool> controlAllowed, Func<bool> stopHotkeyReady, Func<bool>? linkLive = null, Func<DateTimeOffset>? now = null)
    {
        _linkLive = linkLive ?? (() => true);
        _sink = sink;
        _desktop = desktop;
        _indicator = indicator;
        _ownerWatch = ownerWatch;
        _controlAllowed = controlAllowed;
        _stopHotkeyReady = stopHotkeyReady;
        _now = now ?? (() => DateTimeOffset.UtcNow);
    }

    public string? ActiveSessionId { get { lock (_gate) return _session is { Ended: false } s ? s.Id : null; } }

    /// <summary>
    /// Off in builds until D6's real-desktop safety run has passed: without NEXUS_ENABLE_INPUT_CONTROL=1 this app has no
    /// session manager at all, and refuses every keyboard and mouse command whatever the server allows.
    /// </summary>
    public static bool EnabledOnThisPc => Environment.GetEnvironmentVariable("NEXUS_ENABLE_INPUT_CONTROL") == "1";

    /// <summary>The kinds this manager runs, checked again on this PC: the server's word is not enough.</summary>
    public static string? Refusal(string kind, JsonElement input)
    {
        if (input.ValueKind != JsonValueKind.Object || !input.TryGetProperty("session", out var s) || s.ValueKind != JsonValueKind.String) return "No control session id";
        if (kind == "pc_control_session")
        {
            if (!Int(input, "minutes", out var m) || m is < 1 or > 5) return "A session lasts 1 to 5 minutes";
            if (!Int(input, "window_pid", out var pid) || pid < 1) return "No window";
            if (!Str(input, "window_title", out var title) || title.Length is 0 or > 120) return "No window title";
            if (!Bool(input, "keyboard") && !Bool(input, "mouse")) return "Neither keyboard nor mouse was approved";
            return null;
        }
        if (kind != "pc_input") return "Unknown input command";
        if (!Str(input, "action", out var action)) return "No action";
        switch (action)
        {
            case "move" or "click" or "double_click" or "right_click" or "scroll":
                if (!Int(input, "x", out var x) || !Int(input, "y", out var y) || x is < 0 or > 10000 || y is < 0 or > 10000) return "Coordinates out of range";
                if (action == "scroll" && (!Int(input, "amount", out var a) || a == 0 || a is < -10 or > 10)) return "Scroll amount out of range";
                return null;
            case "type":
                if (!Str(input, "text", out var text) || text.Length is 0 or > 200) return "Text is empty or too long";
                return text.Any(char.IsControl) ? "Text has control characters" : null;
            case "key":
                if (!Str(input, "key", out var key) || !Keys.ContainsKey(key)) return "That key is not allowed";
                if (key.Length == 1 && !Bool(input, "ctrl")) return "Letters and digits are typed, not pressed";
                if (key == "escape" && Bool(input, "ctrl")) return "Ctrl+Escape is not allowed";
                return null;
            default:
                return "Unknown action";
        }
    }

    /// <summary>Starts an approved session: the window must exist, be safe to control, and come to the front.</summary>
    public async Task<CommandOutcome> StartAsync(JsonElement input, CancellationToken ct)
    {
        var id = input.GetProperty("session").GetString()!;
        var pid = input.GetProperty("window_pid").GetInt32();
        var title = input.GetProperty("window_title").GetString()!;
        var minutes = input.GetProperty("minutes").GetInt32();
        lock (_gate)
        {
            if (_session is { Ended: false }) return Fail("Another control session is already running on this PC.");
        }
        if (!_controlAllowed()) return Fail("Control of this PC is switched off.");
        if (!_stopHotkeyReady()) return Fail("The Ctrl+Alt+End emergency stop is not available, so no control session can start.");
        if (!_linkLive()) return Fail("A control session needs the live connection to the server, so that a dropped link stops it; it is down.");
        if (_desktop.BlockedDesktop() is { } blocked) return Fail(blocked == "pc_locked" ? "The PC is locked." : "A security prompt is on screen.");
        var name = _desktop.ProcessName(pid);
        if (name is null) return Fail("That window's process is not running.");
        if (BlockedProcesses.Contains(name)) return Fail($"{name} is never controlled by Jarvis.");
        if (_desktop.ElevatedOrUnknown(pid)) return Fail("That window runs as administrator (or can not be checked); Jarvis never controls it.");
        var hwnd = _desktop.FindWindow(pid, title);
        if (hwnd == IntPtr.Zero) return Fail("That window was not found.");
        if (_desktop.IsMinimized(hwnd)) return Fail("That window is minimized.");
        // the owner may have just clicked Approve: give them a moment, but never start while they are typing or moving
        for (var waited = 0; _desktop.OwnerIdle() < TimeSpan.FromSeconds(2); waited += 250)
        {
            if (waited >= 5000) return Fail("You were using the PC, so the session did not start.");
            await Task.Delay(250, ct);
        }
        if (!_desktop.BringToFront(hwnd) || _desktop.Foreground() != hwnd) return Fail("Windows did not let Jarvis bring that window to the front.");

        var session = new Session(id, hwnd, pid, title, Bool(input, "keyboard"), Bool(input, "mouse"), _now().AddMinutes(minutes));
        lock (_gate)
        {
            if (_session is { Ended: false }) return Fail("Another control session is already running on this PC.");
            _session = session;
            _heldKeys.Clear();
            _heldButtons.Clear();
        }
        _ownerWatch.Start(() => End(id, "owner_input"));
        _indicator.Show(title, session.ExpiresAt);
        _watchdog = new Timer(_ => Watch(), null, 250, 250);
        return new CommandOutcome(true, new { started = true, sessionId = id, window = new { pid, title }, expiresAt = session.ExpiresAt }, null);
    }

    /// <summary>One action inside the session. Checked first; between every event the session may end, and then stops.</summary>
    public CommandOutcome Act(JsonElement input)
    {
        var id = input.GetProperty("session").GetString()!;
        Session s;
        lock (_gate)
        {
            if (_session is not { } cur || cur.Id != id) return Fail("That control session is not running on this PC.");
            if (cur.Ended) return Fail("The control session has ended.");
            s = cur;
        }
        if (StopReason(s) is { } why)
        {
            End(id, why);
            return Fail($"The control session ended ({why}); nothing was sent.");
        }
        var action = input.GetProperty("action").GetString()!;
        var keyboard = action is "type" or "key";
        if (keyboard ? !s.Keyboard : !s.Mouse) return Fail($"This session does not include {(keyboard ? "keyboard" : "mouse")} control.");
        var sent = 0;
        try
        {
            switch (action)
            {
                case "type":
                    foreach (var c in input.GetProperty("text").GetString()!)
                    {
                        if (!Alive(s)) return Partial(s, sent);
                        _sink.Char(c, true);
                        _sink.Char(c, false);
                        sent++;
                    }
                    break;
                case "key":
                    var (vk, ext) = Keys[input.GetProperty("key").GetString()!];
                    var mods = new List<ushort>();
                    if (Bool(input, "ctrl")) mods.Add(VkControl);
                    if (Bool(input, "shift")) mods.Add(VkShift);
                    foreach (var m in mods) { if (!Alive(s)) return Partial(s, sent); Press(m, false, true); }
                    if (!Alive(s)) return Partial(s, sent);
                    Press(vk, ext, true);
                    Press(vk, ext, false);
                    sent = 1;
                    break;
                default:
                    var area = _desktop.ClientArea(s.Hwnd);
                    if (area is not { } r) { End(id, "window_changed"); return Fail("The session window is gone."); }
                    var x = input.GetProperty("x").GetInt32();
                    var y = input.GetProperty("y").GetInt32();
                    if (x >= r.Width || y >= r.Height) return Fail($"({x}, {y}) is outside the window ({r.Width} x {r.Height}).");
                    _sink.MoveTo(r.Left + x, r.Top + y);
                    sent = 1;
                    if (action == "scroll") { if (Alive(s)) _sink.Wheel(input.GetProperty("amount").GetInt32()); break; }
                    if (action == "move") break;
                    var button = action == "right_click" ? MouseButton.Right : MouseButton.Left;
                    for (var i = 0; i < (action == "double_click" ? 2 : 1); i++)
                    {
                        if (!Alive(s)) return Partial(s, sent);
                        Click(button, true);
                        Click(button, false);
                    }
                    break;
            }
        }
        finally
        {
            ReleaseAll(); // nothing is left held after an action, whatever happened inside it
        }
        return Alive(s) ? new CommandOutcome(true, new { done = true, action }, null) : Partial(s, sent);
    }

    /// <summary>Ends the session (idempotent). Releases every key and button it holds, removes the watch and indicator.</summary>
    public void End(string sessionId, string reason, bool serverKnows = false)
    {
        Session? s;
        lock (_gate)
        {
            s = _session;
            if (s is null || s.Id != sessionId || s.Ended) return;
            s.Ended = true;
        }
        _watchdog?.Dispose();
        _watchdog = null;
        ReleaseAll();
        _ownerWatch.Stop();
        _indicator.Hide();
        Ended?.Invoke(sessionId, reason, serverKnows);
    }

    /// <summary>Ends whatever session runs (emergency stop, switch off, disconnect, lock).</summary>
    public void EndActive(string reason, bool serverKnows = false)
    {
        string? id;
        lock (_gate) id = _session is { Ended: false } s ? s.Id : null;
        if (id is not null) End(id, reason, serverKnows);
    }

    private void Watch()
    {
        Session? s;
        lock (_gate) s = _session;
        if (s is { Ended: false } && StopReason(s) is { } why) End(s.Id, why);
    }

    private string? StopReason(Session s)
    {
        if (_now() >= s.ExpiresAt) return "expired";
        if (!_controlAllowed()) return "control_disabled";
        if (!_linkLive()) return "companion_disconnected";
        if (_desktop.BlockedDesktop() is { } blocked) return blocked;
        var fg = _desktop.Foreground();
        return fg != s.Hwnd && _desktop.ProcessOf(fg) != s.Pid ? "window_changed" : null;
    }

    private bool Alive(Session s) => !s.Ended && !(StopReason(s) is { } why && EndAndFalse(s, why));

    private bool EndAndFalse(Session s, string why)
    {
        End(s.Id, why);
        return true;
    }

    private CommandOutcome Partial(Session s, int sent) =>
        new(false, new { done = false, sent }, $"The control session ended part way ({(sent == 0 ? "nothing" : sent + " key or pointer events")} sent); the rest was not sent.");

    private void Press(ushort vk, bool extended, bool down)
    {
        lock (_gate) { if (down) _heldKeys.Add(vk); else _heldKeys.Remove(vk); }
        _sink.Key(vk, down, extended);
    }

    private void Click(MouseButton b, bool down)
    {
        lock (_gate) { if (down) _heldButtons.Add(b); else _heldButtons.Remove(b); }
        _sink.Button(b, down);
    }

    /// <summary>Lets go of everything this session pressed. Only its own: a key the owner holds is theirs.</summary>
    private void ReleaseAll()
    {
        ushort[] keys;
        MouseButton[] buttons;
        lock (_gate)
        {
            keys = [.. _heldKeys];
            buttons = [.. _heldButtons];
            _heldKeys.Clear();
            _heldButtons.Clear();
        }
        foreach (var k in keys) _sink.Key(k, false, Keys.Values.Any(v => v.Vk == k && v.Extended));
        foreach (var b in buttons) _sink.Button(b, false);
    }

    private static CommandOutcome Fail(string why) => new(false, null, why);
    private static bool Int(JsonElement e, string name, out int v) { v = 0; return e.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.Number && p.TryGetInt32(out v); }
    private static bool Str(JsonElement e, string name, out string v) { v = ""; if (!e.TryGetProperty(name, out var p) || p.ValueKind != JsonValueKind.String) return false; v = p.GetString()!; return true; }
    private static bool Bool(JsonElement e, string name) => e.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.True;

    private static Dictionary<string, (ushort, bool)> BuildKeys()
    {
        var k = new Dictionary<string, (ushort, bool)>
        {
            ["enter"] = (0x0D, false), ["tab"] = (0x09, false), ["escape"] = (0x1B, false), ["backspace"] = (0x08, false), ["space"] = (0x20, false),
            ["delete"] = (0x2E, true), ["up"] = (0x26, true), ["down"] = (0x28, true), ["left"] = (0x25, true), ["right"] = (0x27, true),
            ["home"] = (0x24, true), ["end"] = (0x23, true), ["page_up"] = (0x21, true), ["page_down"] = (0x22, true)
        };
        for (var c = 'a'; c <= 'z'; c++) k[c.ToString()] = ((ushort)char.ToUpperInvariant(c), false);
        for (var c = '0'; c <= '9'; c++) k[c.ToString()] = (c, false);
        return k;
    }

    public void Dispose() => EndActive("error");
}

/// <summary>SendInput, the real input sink.</summary>
public sealed class Win32InputSink : IInputSink
{
    public void MoveTo(int screenX, int screenY)
    {
        int left = GetSystemMetrics(76), top = GetSystemMetrics(77), width = GetSystemMetrics(78), height = GetSystemMetrics(79); // virtual screen
        var nx = (int)Math.Round((screenX - left) * 65535.0 / Math.Max(1, width - 1));
        var ny = (int)Math.Round((screenY - top) * 65535.0 / Math.Max(1, height - 1));
        Send(Mouse(nx, ny, 0, 0x0001 | 0x8000 | 0x4000)); // MOVE | ABSOLUTE | VIRTUALDESK
    }

    public void Button(MouseButton button, bool down) =>
        Send(Mouse(0, 0, 0, button == MouseButton.Left ? (down ? 0x0002u : 0x0004u) : (down ? 0x0008u : 0x0010u)));

    public void Wheel(int notches) => Send(Mouse(0, 0, notches * 120, 0x0800));

    public void Key(ushort vk, bool down, bool extended) =>
        Send(Keyboard(vk, 0, (down ? 0u : 0x0002u) | (extended ? 0x0001u : 0u)));

    public void Char(char c, bool down) => Send(Keyboard(0, c, 0x0004u | (down ? 0u : 0x0002u))); // UNICODE

    private static void Send(INPUT input)
    {
        if (SendInput(1, [input], Marshal.SizeOf<INPUT>()) != 1) throw new InvalidOperationException("Windows refused the input (another program, or a higher-privilege window, blocks it).");
    }

    private static INPUT Mouse(int x, int y, int data, uint flags) => new() { type = 0, u = new InputUnion { mi = new MOUSEINPUT { dx = x, dy = y, mouseData = data, dwFlags = flags } } };
    private static INPUT Keyboard(ushort vk, ushort scan, uint flags) => new() { type = 1, u = new InputUnion { ki = new KEYBDINPUT { wVk = vk, wScan = scan, dwFlags = flags } } };

    [StructLayout(LayoutKind.Sequential)] private struct INPUT { public uint type; public InputUnion u; }
    [StructLayout(LayoutKind.Explicit)] private struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] private struct MOUSEINPUT { public int dx; public int dy; public int mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] private struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint n, INPUT[] inputs, int size);
    [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);
}

/// <summary>The real desktop: input desktop, foreground window, elevation, idle time.</summary>
public sealed class Win32DesktopState : IDesktopState
{
    private volatile bool _locked;

    public Win32DesktopState()
    {
        Microsoft.Win32.SystemEvents.SessionSwitch += (_, e) =>
        {
            if (e.Reason is Microsoft.Win32.SessionSwitchReason.SessionLock or Microsoft.Win32.SessionSwitchReason.ConsoleDisconnect or Microsoft.Win32.SessionSwitchReason.RemoteDisconnect) _locked = true;
            if (e.Reason is Microsoft.Win32.SessionSwitchReason.SessionUnlock or Microsoft.Win32.SessionSwitchReason.ConsoleConnect) _locked = false;
        };
    }

    public string? BlockedDesktop()
    {
        if (_locked) return "pc_locked";
        // the input desktop is "Default" only while the normal desktop takes input; the lock screen and UAC's secure
        // desktop are "Winlogon" (or can not even be opened); UAC on the normal desktop runs consent.exe
        var desk = OpenInputDesktop(0, false, 0x0001);
        if (desk == IntPtr.Zero) return "secure_desktop";
        try
        {
            var name = new StringBuilder(64);
            if (!GetUserObjectInformation(desk, 2, name, name.Capacity * 2, out _) || name.ToString() != "Default") return "secure_desktop";
        }
        finally { CloseDesktop(desk); }
        var consent = Process.GetProcessesByName("consent");
        foreach (var p in consent) p.Dispose();
        return consent.Length > 0 ? "secure_desktop" : null;
    }

    public IntPtr Foreground() => GetForegroundWindow();

    public int ProcessOf(IntPtr hwnd)
    {
        GetWindowThreadProcessId(hwnd, out var pid);
        return (int)pid;
    }

    public IntPtr FindWindow(int pid, string title)
    {
        IntPtr exact = IntPtr.Zero, partial = IntPtr.Zero;
        EnumWindows((h, _) =>
        {
            if (!IsWindowVisible(h) || ProcessOf(h) != pid) return true;
            var sb = new StringBuilder(256);
            GetWindowText(h, sb, sb.Capacity);
            var t = sb.ToString();
            if (t == title) { exact = h; return false; }
            if (partial == IntPtr.Zero && t.Length > 0 && t.Contains(title, StringComparison.OrdinalIgnoreCase)) partial = h;
            return true;
        }, IntPtr.Zero);
        return exact != IntPtr.Zero ? exact : partial;
    }

    public bool IsMinimized(IntPtr hwnd) => IsIconic(hwnd);

    public (int Left, int Top, int Width, int Height)? ClientArea(IntPtr hwnd)
    {
        if (!IsWindow(hwnd) || !GetClientRect(hwnd, out var r)) return null;
        var origin = new POINT();
        if (!ClientToScreen(hwnd, ref origin)) return null;
        return (origin.X, origin.Y, r.Right - r.Left, r.Bottom - r.Top);
    }

    public bool ElevatedOrUnknown(int pid)
    {
        var process = OpenProcess(0x1000, false, pid); // QUERY_LIMITED_INFORMATION
        if (process == IntPtr.Zero) return true;
        try
        {
            if (!OpenProcessToken(process, 0x0008, out var token)) return true; // TOKEN_QUERY
            try { return !GetTokenInformation(token, 20, out var elevated, 4, out _) || elevated != 0; } // TokenElevation
            finally { CloseHandle(token); }
        }
        finally { CloseHandle(process); }
    }

    public string? ProcessName(int pid)
    {
        try { using var p = Process.GetProcessById(pid); return p.ProcessName; }
        catch (ArgumentException) { return null; }
        catch (InvalidOperationException) { return null; }
    }

    public TimeSpan OwnerIdle()
    {
        var info = new LASTINPUTINFO { cbSize = (uint)Marshal.SizeOf<LASTINPUTINFO>() };
        return GetLastInputInfo(ref info) ? TimeSpan.FromMilliseconds(unchecked((uint)Environment.TickCount - info.dwTime)) : TimeSpan.Zero;
    }

    public bool BringToFront(IntPtr hwnd)
    {
        if (GetForegroundWindow() == hwnd) return true;
        if (SetForegroundWindow(hwnd) && GetForegroundWindow() == hwnd) return true;
        // Windows only lets the foreground's own thread hand focus over: join its input queue for this one call
        var fgThread = GetWindowThreadProcessId(GetForegroundWindow(), out _);
        var me = GetCurrentThreadId();
        var attached = fgThread != 0 && fgThread != me && AttachThreadInput(me, fgThread, true);
        try
        {
            BringWindowToTop(hwnd);
            SetForegroundWindow(hwnd);
        }
        finally { if (attached) AttachThreadInput(me, fgThread, false); }
        for (var i = 0; i < 10 && GetForegroundWindow() != hwnd; i++) Thread.Sleep(30);
        return GetForegroundWindow() == hwnd;
    }

    private delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
    [StructLayout(LayoutKind.Sequential)] private struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] private struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] private struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
    [DllImport("user32.dll")] private static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] private static extern bool CloseDesktop(IntPtr desk);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool GetUserObjectInformation(IntPtr obj, int index, StringBuilder info, int length, out int needed);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc proc, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr hwnd, ref POINT point);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool BringWindowToTop(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint attach, uint to, bool on);
    [DllImport("user32.dll")] private static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
    [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("advapi32.dll")] private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll")] private static extern bool GetTokenInformation(IntPtr token, int cls, out int info, int length, out int needed);
}

/// <summary>
/// Low-level keyboard and mouse hooks, only while a session runs, on their own thread. They look at one flag (was it
/// injected?) and nothing else: no key, no position, nothing kept. Physical input ends the session.
/// </summary>
public sealed class LowLevelOwnerInputWatch : IOwnerInputWatch
{
    private Thread? _thread;
    private uint _threadId;
    private HookProc? _keyboard, _mouse; // kept alive while installed

    public void Start(Action ownerInput)
    {
        Stop();
        var fired = 0;
        void Owner() { if (Interlocked.Exchange(ref fired, 1) == 0) ThreadPool.QueueUserWorkItem(_ => ownerInput()); }
        _keyboard = (code, w, l) =>
        {
            if (code >= 0 && IsOwner(Marshal.ReadInt32(l, 8), 0x10)) Owner(); // KBDLLHOOKSTRUCT.flags, LLKHF_INJECTED
            return CallNextHookEx(IntPtr.Zero, code, w, l);
        };
        _mouse = (code, w, l) =>
        {
            if (code >= 0 && IsOwner(Marshal.ReadInt32(l, 12), 0x01)) Owner(); // MSLLHOOKSTRUCT.flags, LLMHF_INJECTED
            return CallNextHookEx(IntPtr.Zero, code, w, l);
        };
        var ready = new ManualResetEventSlim();
        _thread = new Thread(() =>
        {
            _threadId = GetCurrentThreadId();
            var module = GetModuleHandle(null);
            var k = SetWindowsHookEx(13, _keyboard, module, 0);
            var m = SetWindowsHookEx(14, _mouse, module, 0);
            ready.Set();
            while (GetMessage(out var msg, IntPtr.Zero, 0, 0) > 0) { TranslateMessage(ref msg); DispatchMessage(ref msg); }
            if (k != IntPtr.Zero) UnhookWindowsHookEx(k);
            if (m != IntPtr.Zero) UnhookWindowsHookEx(m);
        }) { IsBackground = true, Name = "Nexus owner-input watch" };
        _thread.Start();
        ready.Wait(2000);
    }

    /// <summary>Physical input has no injected flag. Exposed for tests.</summary>
    public static bool IsOwner(int flags, int injectedBit) => (flags & injectedBit) == 0;

    public void Stop()
    {
        if (_thread is null) return;
        PostThreadMessage(_threadId, 0x0012, IntPtr.Zero, IntPtr.Zero); // WM_QUIT: the thread unhooks and ends
        _thread.Join(2000);
        _thread = null;
    }

    private delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);
    [StructLayout(LayoutKind.Sequential)] private struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int x; public int y; }
    [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr SetWindowsHookEx(int id, HookProc proc, IntPtr module, uint thread);
    [DllImport("user32.dll")] private static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] private static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] private static extern int GetMessage(out MSG msg, IntPtr hwnd, uint min, uint max);
    [DllImport("user32.dll")] private static extern bool TranslateMessage(ref MSG msg);
    [DllImport("user32.dll")] private static extern IntPtr DispatchMessage(ref MSG msg);
    [DllImport("user32.dll")] private static extern bool PostThreadMessage(uint thread, uint msg, IntPtr w, IntPtr l);
    [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr GetModuleHandle(string? name);
}
