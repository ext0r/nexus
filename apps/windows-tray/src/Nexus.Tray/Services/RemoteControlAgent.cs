using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using Nexus.Tray.Models;
using Drawing = System.Drawing;
using Forms = System.Windows.Forms;

namespace Nexus.Tray.Services;

/// <summary>
/// Runs the commands the owner sends to this machine from Nexus (screenshot, close an app, power).
/// The server only queues what the owner pressed or confirmed; this side refuses system processes on its own.
/// </summary>
public sealed class RemoteControlAgent : IDisposable
{
    // closing these would crash or log out Windows, or stop Nexus itself
    internal static readonly HashSet<string> Protected = new(StringComparer.OrdinalIgnoreCase)
    {
        "system", "idle", "csrss", "wininit", "winlogon", "lsass", "services", "smss", "svchost", "dwm",
        "fontdrvhost", "registry", "memcompression", "Nexus.Tray", "Nexus.Agent",
        // closing apps needs no Confirm, so the parts of Windows a user relies on are off limits too
        "explorer", "sihost", "ctfmon", "conhost", "audiodg", "spoolsv", "taskhostw", "RuntimeBroker", "lsaiso",
        "MsMpEng", "SecurityHealthService", "SearchHost", "StartMenuExperienceHost", "ShellExperienceHost", "WUDFHost"
    };

    private readonly NexusApiClient _api;
    private readonly Action<string, string> _notify;
    private readonly CancellationTokenSource _stop = new();

    public static string DeviceId { get; } = LoadDeviceId();

    public RemoteControlAgent(NexusApiClient api, Action<string, string> notify)
    {
        _api = api;
        _notify = notify;
        _ = Task.Run(LoopAsync);
    }

    private async Task LoopAsync()
    {
        while (!_stop.IsCancellationRequested)
        {
            try
            {
                var poll = await _api.PollControlAsync(DeviceId, Environment.MachineName, ListScreens(), _stop.Token);
                foreach (var cmd in poll.Commands) await RunAsync(cmd);
            }
            catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or JsonException)
            {
                // offline or server restarting: try again on the next tick
            }
            try { await Task.Delay(TimeSpan.FromSeconds(1), _stop.Token); } catch (TaskCanceledException) { return; } // 1 s: commands feel instant
        }
    }

    private async Task RunAsync(ControlCommandWire cmd)
    {
        bool ok;
        string message;
        string? image = null;
        Action? after = null;
        try
        {
            switch (cmd.Kind)
            {
                case "screenshot":
                    var screen = cmd.Screen is { ValueKind: JsonValueKind.Number } n ? n.GetInt32() : (int?)null;
                    image = Convert.ToBase64String(Capture(screen));
                    (ok, message) = (true, "Screenshot taken.");
                    _notify("Nexus took a screenshot", "Requested from your Nexus account.");
                    break;
                case "kill_app":
                    (ok, message) = CloseApp(cmd.Name ?? "");
                    if (ok) _notify("Nexus closed an app", message);
                    break;
                case "shutdown":
                case "restart":
                    var flag = cmd.Kind == "shutdown" ? "/s" : "/r";
                    Shutdown(flag, "/t", "60", "/c", $"Nexus: {cmd.Kind} requested from your account. Run 'shutdown /a' or use Nexus to cancel.");
                    (ok, message) = (true, $"{(cmd.Kind == "shutdown" ? "Shutting down" : "Restarting")} in 60 seconds.");
                    break;
                case "cancel_shutdown":
                    Shutdown("/a");
                    (ok, message) = (true, "Pending shutdown or restart cancelled.");
                    break;
                case "lock":
                    (ok, message) = (LockWorkStation(), "Locked.");
                    break;
                case "sleep":
                    // report first: the machine stops answering once it sleeps
                    (ok, message) = (true, "Going to sleep.");
                    after = () => SetSuspendState(false, false, false);
                    break;
                case "open_app":
                    (ok, message) = AppLauncher.Open(cmd.Name ?? "");
                    break;
                case "media":
                    (ok, message) = AppLauncher.PressMedia(cmd.Action ?? "");
                    break;
                case "open_url":
                    (ok, message) = AppLauncher.OpenUrl(cmd.Url ?? "", cmd.Browser);
                    break;
                default:
                    (ok, message) = (false, "This version of the Nexus app does not know that command.");
                    break;
            }
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            (ok, message) = (false, ex.Message);
        }

        try { await _api.ReportControlAsync(cmd.Id, DeviceId, ok, message, image, _stop.Token); }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { }
        if (after is not null) { await Task.Delay(1500); after(); }
    }

    internal static (bool Ok, string Message) CloseApp(string name)
    {
        name = name.Trim();
        if (name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) name = name[..^4]; // not GetFileNameWithoutExtension: "Nexus.Tray" has a dot
        if (name.Length == 0) return (false, "No app name given.");
        if (Protected.Contains(name)) return (false, $"{name} is part of Windows or Nexus and stays running.");
        var procs = Process.GetProcessesByName(name);
        // no process by that name: a web app inside a browser (Brave "Spotify") or a differently named window
        if (procs.Length == 0) return WindowCloser.Close(name, AppLauncher.AppIds(name));
        int closed = 0, denied = 0;
        foreach (var p in procs)
        {
            using (p)
            {
                try { p.Kill(entireProcessTree: true); closed++; }
                catch (Exception ex) when (ex is System.ComponentModel.Win32Exception or InvalidOperationException) { denied++; }
            }
        }
        return closed > 0
            ? (true, $"Closed {name} ({closed} process{(closed == 1 ? "" : "es")}){(denied > 0 ? $", {denied} needed admin rights" : "")}.")
            : (false, $"Could not close {name}: it runs as administrator.");
    }

    private static void Shutdown(params string[] args)
    {
        var psi = new ProcessStartInfo("shutdown.exe") { CreateNoWindow = true, UseShellExecute = false };
        foreach (var a in args) psi.ArgumentList.Add(a);
        using var p = Process.Start(psi)!;
        p.WaitForExit(5000);
    }

    // ---------- screens, in real pixels on mixed-DPI setups ----------

    public static IReadOnlyList<ScreenInfo> ListScreens() => PerMonitorDpi(() =>
        Forms.Screen.AllScreens
            .Select((s, i) => new ScreenInfo(i, s.DeviceName.TrimStart('\\', '.'), s.Bounds.Width, s.Bounds.Height, s.Primary))
            .ToList());

    /// <summary>One screen by index, or every screen together when null.</summary>
    public static byte[] Capture(int? screen) => PerMonitorDpi(() =>
    {
        var screens = Forms.Screen.AllScreens;
        var area = screen is int i && i >= 0 && i < screens.Length ? screens[i].Bounds : Forms.SystemInformation.VirtualScreen;
        using var bmp = new Drawing.Bitmap(area.Width, area.Height);
        using (var g = Drawing.Graphics.FromImage(bmp))
            g.CopyFromScreen(area.Location, Drawing.Point.Empty, area.Size);
        var jpeg = Drawing.Imaging.ImageCodecInfo.GetImageEncoders().First(c => c.FormatID == Drawing.Imaging.ImageFormat.Jpeg.Guid);
        using var quality = new Drawing.Imaging.EncoderParameters(1);
        quality.Param[0] = new Drawing.Imaging.EncoderParameter(Drawing.Imaging.Encoder.Quality, 80L);
        using var ms = new MemoryStream();
        bmp.Save(ms, jpeg, quality);
        return ms.ToArray();
    });

    // only this thread switches to per-monitor DPI, so the WPF window keeps its own scaling
    private static T PerMonitorDpi<T>(Func<T> work)
    {
        var previous = SetThreadDpiAwarenessContext(new IntPtr(-4));
        try { return work(); }
        finally { if (previous != IntPtr.Zero) SetThreadDpiAwarenessContext(previous); }
    }

    private static string LoadDeviceId()
    {
        var path = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Nexus", "device-id.txt");
        try
        {
            var existing = File.Exists(path) ? File.ReadAllText(path).Trim() : "";
            if (Guid.TryParse(existing, out _)) return existing;
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            var id = Guid.NewGuid().ToString();
            File.WriteAllText(path, id);
            return id;
        }
        catch (IOException) { return Guid.NewGuid().ToString(); }
    }

    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool LockWorkStation();
    [DllImport("powrprof.dll", SetLastError = true)] private static extern bool SetSuspendState(bool hibernate, bool force, bool disableWake);

    public void Dispose()
    {
        _stop.Cancel(); // not disposed: the loop may still be reading the token
    }
}
