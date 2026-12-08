using System.Diagnostics;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Windows.Media.Control;

namespace Nexus.Tray.Services;

/// <summary>
/// D5: the named commands this PC runs for Jarvis beyond disk, open-app and screenshot. Fixed ids, inputs checked here
/// again (the server's check is not trusted on its own), bounded results, nothing stored, never elevated, no simulated
/// keyboard or mouse. Window titles are capped and only returned, never kept.
/// </summary>
public static partial class PcCommands
{
    public const int MaxEntries = 40;
    public const int MaxTitle = 120;
    public const int CloseWaitMs = 8000; // under the agent's 15 s limit

    public static readonly IReadOnlySet<string> Reads = new HashSet<string>
    {
        "pc_list_running_apps", "pc_check_app_running", "pc_get_active_window", "pc_list_open_windows", "pc_get_system_info",
        "pc_get_cpu_usage", "pc_get_memory_usage", "pc_get_network_status", "pc_get_uptime", "pc_get_media_status"
    };
    public static readonly IReadOnlySet<string> Changes = new HashSet<string> { "pc_close_app", "pc_media_play_pause", "pc_media_next", "pc_media_previous" };

    [GeneratedRegex("^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$")]
    private static partial Regex AppNamePattern();

    internal static bool AppName(JsonElement input, out string name)
    {
        name = "";
        if (input.ValueKind != JsonValueKind.Object || !input.TryGetProperty("app", out var a) || a.ValueKind != JsonValueKind.String) return false;
        name = a.GetString()!;
        return AppNamePattern().IsMatch(name);
    }

    internal static bool Pid(JsonElement input, out int pid)
    {
        pid = 0;
        return input.ValueKind == JsonValueKind.Object && input.TryGetProperty("pid", out var p) && p.ValueKind == JsonValueKind.Number && p.TryGetInt32(out pid) && pid > 0;
    }

    /// <summary>Why this PC will not run the command, or null. Runs before anything is started.</summary>
    public static string? Refusal(string kind, JsonElement input) => kind switch
    {
        "pc_check_app_running" => AppName(input, out _) ? null : "That is not an app name this PC accepts",
        "pc_close_app" when !Pid(input, out _) || !AppName(input, out _) => "A close needs a process id and an app name",
        "pc_close_app" when AppName(input, out var n) && RemoteControlAgent.Protected.Contains(n) => $"{n} is part of Windows or Nexus and stays running",
        _ when Reads.Contains(kind) || Changes.Contains(kind) => null,
        _ => $"This PC does not know the command {kind}"
    };

    public static async Task<CommandOutcome> RunAsync(string kind, JsonElement input, CancellationToken ct)
    {
        switch (kind)
        {
            case "pc_list_running_apps":
                var apps = VisibleWindows().GroupBy(w => w.App, StringComparer.OrdinalIgnoreCase)
                    .Select(g => new { name = g.Key, pids = g.Select(w => w.Pid).Distinct().Take(10).ToArray(), windows = g.Count() })
                    .OrderBy(a => a.name, StringComparer.OrdinalIgnoreCase).ToList();
                return Ok(new { apps = apps.Take(MaxEntries), truncated = apps.Count > MaxEntries });
            case "pc_check_app_running":
                AppName(input, out var name);
                var procs = Process.GetProcessesByName(name);
                try { return Ok(new { app = name, running = procs.Length > 0, pids = procs.Select(p => p.Id).Take(20).ToArray() }); }
                finally { foreach (var p in procs) p.Dispose(); }
            case "pc_get_active_window":
                var fg = GetForegroundWindow();
                return Ok(new { window = fg == IntPtr.Zero ? null : Describe(fg) });
            case "pc_list_open_windows":
                var wins = VisibleWindows();
                return Ok(new { windows = wins.Take(MaxEntries).Select(w => new { app = w.App, pid = w.Pid, title = w.Title }), truncated = wins.Count > MaxEntries });
            case "pc_get_system_info":
                var mem = Memory();
                return Ok(new
                {
                    os = Cap(RuntimeInformation.OSDescription, 80),
                    architecture = RuntimeInformation.OSArchitecture.ToString(),
                    cpu = Cap(CpuName(), 80),
                    logicalProcessors = Environment.ProcessorCount,
                    memoryTotalGb = Gb(mem.ullTotalPhys),
                    uptimeHours = Math.Round(Environment.TickCount64 / 3_600_000.0, 1)
                });
            case "pc_get_cpu_usage":
                return Ok(new { percent = await CpuPercentAsync(ct), sampledMs = 1000 });
            case "pc_get_memory_usage":
                var m = Memory();
                return Ok(new { totalGb = Gb(m.ullTotalPhys), usedGb = Gb(m.ullTotalPhys - m.ullAvailPhys), availableGb = Gb(m.ullAvailPhys), percentUsed = (int)m.dwMemoryLoad });
            case "pc_get_network_status":
                // adapter type and speed only: no names, addresses or network names (SSIDs)
                var up = NetworkInterface.GetAllNetworkInterfaces()
                    .Where(n => n.OperationalStatus == OperationalStatus.Up && n.NetworkInterfaceType is not (NetworkInterfaceType.Loopback or NetworkInterfaceType.Tunnel))
                    .Select(n => new { type = n.NetworkInterfaceType.ToString(), speedMbps = n.Speed > 0 ? n.Speed / 1_000_000 : (long?)null }).Take(10).ToList();
                return Ok(new { online = NetworkInterface.GetIsNetworkAvailable(), connectedAdapters = up });
            case "pc_get_uptime":
                var uptime = TimeSpan.FromMilliseconds(Environment.TickCount64);
                return Ok(new { uptimeSeconds = (long)uptime.TotalSeconds, startedAt = DateTimeOffset.UtcNow.Subtract(uptime).ToString("yyyy-MM-ddTHH:mm:ssZ") });
            case "pc_close_app":
                Pid(input, out var pid);
                AppName(input, out var app);
                return await CloseAsync(pid, app, ct);
            case "pc_get_media_status":
                var session = await MediaSessionAsync(ct);
                return Ok(new { playing = session?.GetPlaybackInfo().PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing, session = session is null ? null : await MediaInfoAsync(session, ct) });
            case "pc_media_play_pause" or "pc_media_next" or "pc_media_previous":
                return await MediaAsync(kind, ct);
            default:
                return new CommandOutcome(false, null, $"This PC does not know the command {kind}.");
        }
    }

    private static CommandOutcome Ok(object result) => new(true, result, null);
    private static double Gb(ulong bytes) => Math.Round(bytes / 1e9, 1);
    private static string Cap(string s, int max) => s.Length <= max ? s : s[..(max - 1)] + "…";

    // ---- apps and windows ----

    public sealed record Window(int Pid, string App, string Title);

    /// <summary>
    /// What the owner can see: visible, unowned, not cloaked (a suspended Store app's hidden window), not a tool window, with a
    /// title. Hidden and background windows are left out.
    /// </summary>
    internal static List<Window> VisibleWindows()
    {
        var found = new List<Window>();
        EnumWindows((h, _) =>
        {
            if (found.Count >= 200) return false;
            if (!IsWindowVisible(h) || GetWindow(h, GW_OWNER) != IntPtr.Zero) return true;
            if ((GetWindowLongPtr(h, GWL_EXSTYLE).ToInt64() & WS_EX_TOOLWINDOW) != 0) return true;
            if (DwmGetWindowAttribute(h, DWMWA_CLOAKED, out var cloaked, sizeof(int)) == 0 && cloaked != 0) return true;
            if (Describe(h) is { Title.Length: > 0 } w) found.Add(w);
            return true;
        }, IntPtr.Zero);
        return found;
    }

    private static Window? Describe(IntPtr h)
    {
        GetWindowThreadProcessId(h, out var pid);
        var sb = new StringBuilder(512);
        GetWindowText(h, sb, sb.Capacity);
        string app;
        try { using var p = Process.GetProcessById((int)pid); app = p.ProcessName; }
        catch (ArgumentException) { return null; } // exited meanwhile
        return new Window((int)pid, app, Cap(sb.ToString(), MaxTitle));
    }

    /// <summary>
    /// Asks one app to close like its X button and waits a bounded time. Never forced: no Kill, ever. Refused unless the
    /// process id still belongs to the named app, runs in the owner's session, has a window, and is not Windows or Nexus.
    /// </summary>
    internal static async Task<CommandOutcome> CloseAsync(int pid, string app, CancellationToken ct)
    {
        if (RemoteControlAgent.Protected.Contains(app)) return Fail($"{app} is part of Windows or Nexus and stays running.");
        Process p;
        try { p = Process.GetProcessById(pid); }
        catch (ArgumentException) { return Fail($"No process {pid} is running; nothing was closed."); }
        using (p)
        {
            using var self = Process.GetCurrentProcess();
            // the id was read before the owner approved: it may now belong to another program
            if (!string.Equals(p.ProcessName, app, StringComparison.OrdinalIgnoreCase)) return Fail($"Process {pid} is no longer {app}; nothing was closed.");
            if (p.Id == self.Id || RemoteControlAgent.Protected.Contains(p.ProcessName)) return Fail($"{p.ProcessName} is part of Windows or Nexus and stays running.");
            if (p.SessionId != self.SessionId) return Fail($"{app} runs outside the owner's session; nothing was closed.");
            using var wait = CancellationTokenSource.CreateLinkedTokenSource(ct);
            wait.CancelAfter(CloseWaitMs);
            if (p.MainWindowHandle == IntPtr.Zero)
            {
                // a Store app (Calculator) draws inside a window of ApplicationFrameHost: close that frame, as its X does
                var frame = StoreAppFrame(pid);
                if (frame == IntPtr.Zero) return Fail($"{app} (process {pid}) has no window to close; Jarvis never ends a process without one.");
                PostMessage(frame, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
                try { while (IsWindow(frame) && IsWindowVisible(frame)) await Task.Delay(200, wait.Token); }
                catch (OperationCanceledException) when (!ct.IsCancellationRequested) { return Fail($"{app} (process {pid}) did not close its window within {CloseWaitMs / 1000} seconds. Nothing was forced."); }
                // Windows may keep a closed Store app suspended for a while; its window is what the owner closed
                return Ok(new { closed = true, pid, app, exited = p.HasExited });
            }
            if (!p.CloseMainWindow()) return Fail($"{app} (process {pid}) did not accept the close request. Nothing was forced.");
            try { await p.WaitForExitAsync(wait.Token); }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                return Fail($"{app} (process {pid}) did not close within {CloseWaitMs / 1000} seconds; it may be asking to save. Nothing was forced.");
            }
            return Ok(new { closed = true, pid, app, exited = true });
        }
    }

    private static CommandOutcome Fail(string error) => new(false, null, error);

    /// <summary>The visible ApplicationFrameHost window that hosts a window of this process, or zero.</summary>
    private static IntPtr StoreAppFrame(int pid)
    {
        var frame = IntPtr.Zero;
        EnumWindows((top, _) =>
        {
            if (!IsWindowVisible(top)) return true;
            GetWindowThreadProcessId(top, out var owner);
            try { using var host = Process.GetProcessById((int)owner); if (!host.ProcessName.Equals("ApplicationFrameHost", StringComparison.OrdinalIgnoreCase)) return true; }
            catch (ArgumentException) { return true; }
            var hosts = false;
            EnumChildWindows(top, (child, _) => { GetWindowThreadProcessId(child, out var c); hosts = c == pid; return !hosts; }, IntPtr.Zero);
            if (hosts) frame = top;
            return !hosts;
        }, IntPtr.Zero);
        return frame;
    }

    // ---- system ----

    private static string CpuName()
    {
        // read-only; the processor's marketing name, nothing that identifies the machine
        using var key = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(@"HARDWARE\DESCRIPTION\System\CentralProcessor\0", writable: false);
        return (key?.GetValue("ProcessorNameString") as string)?.Trim() ?? "unknown";
    }

    private static MEMORYSTATUSEX Memory()
    {
        var m = new MEMORYSTATUSEX { dwLength = (uint)Marshal.SizeOf<MEMORYSTATUSEX>() };
        if (!GlobalMemoryStatusEx(ref m)) throw new System.ComponentModel.Win32Exception();
        return m;
    }

    private static async Task<double> CpuPercentAsync(CancellationToken ct)
    {
        GetSystemTimes(out var idle1, out var kernel1, out var user1);
        await Task.Delay(1000, ct);
        GetSystemTimes(out var idle2, out var kernel2, out var user2);
        double idle = idle2 - idle1, total = kernel2 - kernel1 + (user2 - user1); // kernel time includes idle time
        return total <= 0 ? 0 : Math.Round(100 * (total - idle) / total, 1);
    }

    // ---- media: Windows' media session (GSMTC), never simulated key presses ----

    private static async Task<GlobalSystemMediaTransportControlsSession?> MediaSessionAsync(CancellationToken ct) =>
        (await GlobalSystemMediaTransportControlsSessionManager.RequestAsync().AsTask(ct)).GetCurrentSession();

    private static async Task<object> MediaInfoAsync(GlobalSystemMediaTransportControlsSession s, CancellationToken ct)
    {
        string? title = null, artist = null;
        try
        {
            var props = await s.TryGetMediaPropertiesAsync().AsTask(ct);
            title = props?.Title is { Length: > 0 } t ? Cap(t, MaxTitle) : null;
            artist = props?.Artist is { Length: > 0 } a ? Cap(a, 80) : null;
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException) { } // some apps share no details
        return new { app = Cap(s.SourceAppUserModelId, 80), status = s.GetPlaybackInfo().PlaybackStatus.ToString(), title, artist };
    }

    private static async Task<CommandOutcome> MediaAsync(string kind, CancellationToken ct)
    {
        var s = await MediaSessionAsync(ct);
        if (s is null) return Fail("Nothing is playing: there is no media session on this PC.");
        var accepted = kind switch
        {
            "pc_media_play_pause" => await s.TryTogglePlayPauseAsync().AsTask(ct),
            "pc_media_next" => await s.TrySkipNextAsync().AsTask(ct),
            _ => await s.TrySkipPreviousAsync().AsTask(ct)
        };
        if (!accepted) return Fail($"{Cap(s.SourceAppUserModelId, 80)} did not accept that media control.");
        await Task.Delay(500, ct); // the app updates its session shortly after
        return Ok(new { done = true, app = Cap(s.SourceAppUserModelId, 80), status = s.GetPlaybackInfo().PlaybackStatus.ToString() });
    }

    // ---- Win32 ----

    private const int GWL_EXSTYLE = -20;
    private const long WS_EX_TOOLWINDOW = 0x80;
    private const uint GW_OWNER = 4;
    private const int DWMWA_CLOAKED = 14;
    private const uint WM_CLOSE = 0x0010;

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    private struct MEMORYSTATUSEX
    {
        public uint dwLength, dwMemoryLoad;
        public ulong ullTotalPhys, ullAvailPhys, ullTotalPageFile, ullAvailPageFile, ullTotalVirtual, ullAvailVirtual, ullAvailExtendedVirtual;
    }

    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc proc, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, EnumWindowsProc proc, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr hWnd, uint cmd);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] private static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int index);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int max);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hWnd, int attr, out int value, int size);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX m);
    [DllImport("kernel32.dll")] private static extern bool GetSystemTimes(out long idle, out long kernel, out long user);
}
