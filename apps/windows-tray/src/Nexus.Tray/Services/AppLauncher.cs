using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;

namespace Nexus.Tray.Services;

/// <summary>
/// Opens apps, presses media keys and opens https links when the owner asks Jarvis to.
/// No shell and no arbitrary programs: apps are found among Start-menu shortcuts and installed Store apps.
/// </summary>
internal static class AppLauncher
{
    // ---------- apps ----------

    public static (bool Ok, string Message) Open(string name)
    {
        name = name.Trim();
        if (name.Length == 0) return (false, "No app name given.");
        var shortcut = FindShortcut(name);
        if (shortcut is not null)
        {
            Process.Start(new ProcessStartInfo(shortcut) { UseShellExecute = true });
            return (true, $"Opened {Path.GetFileNameWithoutExtension(shortcut)}.");
        }
        var storeApp = FindStoreApp(name);
        if (storeApp is not null)
        {
            Process.Start(new ProcessStartInfo("explorer.exe", $"shell:AppsFolder\\{storeApp.Value.AppId}") { UseShellExecute = true });
            return (true, $"Opened {storeApp.Value.Name}.");
        }
        return (false, $"I couldn't find an app called {name} in the Start menu.");
    }

    internal static string? FindShortcut(string name, IEnumerable<string>? roots = null)
    {
        roots ??= [
            Environment.GetFolderPath(Environment.SpecialFolder.StartMenu),
            Environment.GetFolderPath(Environment.SpecialFolder.CommonStartMenu),
            Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
            Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory)
        ];
        var links = roots
            .Where(Directory.Exists)
            .SelectMany(r => SafeFiles(r, "*.lnk").Concat(SafeFiles(r, "*.url")))
            .ToList();
        static string Key(string path) => Path.GetFileNameWithoutExtension(path).Trim();
        // exact name first, then "starts with", then "contains"; uninstallers and dead shortcuts never count
        // (an uninstalled Spotify.exe left its shortcut behind, hiding the working Brave "Spotify" app)
        var usable = links.Where(l => !Key(l).Contains("uninstall", StringComparison.OrdinalIgnoreCase) && TargetExists(l)).ToList();
        return usable.FirstOrDefault(l => Key(l).Equals(name, StringComparison.OrdinalIgnoreCase))
            ?? usable.FirstOrDefault(l => Key(l).StartsWith(name, StringComparison.OrdinalIgnoreCase))
            ?? usable.FirstOrDefault(l => Key(l).Contains(name, StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>False only when a .lnk points at a file that is gone; unreadable or non-file targets count as usable.</summary>
    internal static bool TargetExists(string link)
    {
        if (!link.EndsWith(".lnk", StringComparison.OrdinalIgnoreCase)) return true;
        try
        {
            var type = Type.GetTypeFromProgID("WScript.Shell");
            if (type is null) return true;
            dynamic shell = Activator.CreateInstance(type)!;
            string target = shell.CreateShortcut(link).TargetPath;
            return string.IsNullOrWhiteSpace(target) || !Path.IsPathRooted(target) || File.Exists(target) || Directory.Exists(target);
        }
        catch (Exception ex) when (ex is COMException or InvalidCastException or Microsoft.CSharp.RuntimeBinder.RuntimeBinderException)
        {
            return true;
        }
    }

    private static IEnumerable<string> SafeFiles(string root, string pattern)
    {
        try { return Directory.EnumerateFiles(root, pattern, new EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true }).ToList(); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { return []; }
    }

    /// <summary>Store apps (Spotify from the Microsoft Store, for example) have no .lnk: ask Windows' app list.</summary>
    private static (string Name, string AppId)? FindStoreApp(string name)
    {
        var apps = StartApps();
        var hit = apps.FirstOrDefault(a => a.Name.Equals(name, StringComparison.OrdinalIgnoreCase));
        if (hit.Name is null) hit = apps.FirstOrDefault(a => a.Name.StartsWith(name, StringComparison.OrdinalIgnoreCase));
        if (hit.Name is null) hit = apps.FirstOrDefault(a => a.Name.Contains(name, StringComparison.OrdinalIgnoreCase));
        return hit.Name is null ? null : hit;
    }

    /// <summary>Taskbar app IDs of every Start-menu app with this name (a web app's windows carry its ID).</summary>
    public static IReadOnlyList<string> AppIds(string name) =>
        StartApps().Where(a => a.Name.Equals(name, StringComparison.OrdinalIgnoreCase)).Select(a => a.AppId).ToList();

    private static List<(string Name, string AppId)> StartApps()
    {
        try
        {
            var psi = new ProcessStartInfo("powershell.exe", "-NoProfile -NonInteractive -Command \"Get-StartApps | ForEach-Object { $_.Name + [char]9 + $_.AppID }\"")
            {
                RedirectStandardOutput = true,
                UseShellExecute = false,
                CreateNoWindow = true
            };
            using var ps = Process.Start(psi)!;
            var lines = ps.StandardOutput.ReadToEnd().Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
            ps.WaitForExit(10_000);
            return lines.Select(l => l.Split('\t')).Where(p => p.Length == 2).Select(p => (Name: p[0], AppId: p[1])).ToList();
        }
        catch (Exception ex) when (ex is System.ComponentModel.Win32Exception or InvalidOperationException) { return []; }
    }

    // ---------- media keys ----------

    private static readonly Dictionary<string, (byte Key, int Presses, string Done)> MediaKeys = new()
    {
        ["play_pause"] = (0xB3, 1, "Play/pause pressed."),
        ["next"] = (0xB0, 1, "Skipped to the next track."),
        ["previous"] = (0xB1, 1, "Back to the previous track."),
        ["volume_up"] = (0xAF, 5, "Volume up 10%."),     // each press is 2%
        ["volume_down"] = (0xAE, 5, "Volume down 10%."),
        ["mute"] = (0xAD, 1, "Mute toggled.")
    };

    [DllImport("user32.dll")]
    private static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);

    public static (bool Ok, string Message) PressMedia(string action)
    {
        if (action.StartsWith("discord_", StringComparison.Ordinal))
            return DiscordHotkey(action, () => Process.GetProcessesByName("Discord").Length > 0, (vk, up) => keybd_event(vk, 0, up ? 0x0002u : 0u, UIntPtr.Zero));
        if (!MediaKeys.TryGetValue(action, out var key)) return (false, "Unknown media action.");
        const uint KeyUp = 0x0002;
        for (var i = 0; i < key.Presses; i++)
        {
            keybd_event(key.Key, 0, 0, UIntPtr.Zero);
            keybd_event(key.Key, 0, KeyUp, UIntPtr.Zero);
        }
        return (true, key.Done);
    }

    /// <summary>
    /// The owner's Discord keybinds: Alt+; toggles deafen, Alt+' toggles mute (US layout keys VK_OEM_1 and VK_OEM_7). Sent
    /// only while Discord runs, since the window in front also sees the keys. They toggle; Discord does not report the state.
    /// </summary>
    internal static (bool Ok, string Message) DiscordHotkey(string action, Func<bool> discordRunning, Action<byte, bool> key)
    {
        const byte Semicolon = 0xBA, Quote = 0xDE, Alt = 0x12;
        byte k = action switch { "discord_deafen" => Semicolon, "discord_mute" => Quote, _ => 0 };
        if (k == 0) return (false, "Unknown media action.");
        if (!discordRunning()) return (false, "Discord isn't running on this PC.");
        key(Alt, false); key(k, false);
        key(k, true); key(Alt, true);
        return (true, k == Semicolon ? "Pressed your Discord deafen keybind (Alt+;)." : "Pressed your Discord mute keybind (Alt+').");
    }

    /// <summary>NVIDIA app Instant Replay: saves the last minutes as a clip. Its default hotkey is Alt+F10.</summary>
    public static (bool Ok, string Message) ClipNvidia() =>
        NvidiaClip(() => Process.GetProcessesByName("NVIDIA Overlay").Length > 0, (vk, up) => keybd_event(vk, 0, up ? 0x0002u : 0u, UIntPtr.Zero));

    internal static (bool Ok, string Message) NvidiaClip(Func<bool> overlayRunning, Action<byte, bool> key)
    {
        const byte Alt = 0x12, F10 = 0x79;
        // shortcut: the NVIDIA app's default Alt+F10; read the owner's own hotkey if they ever change it
        if (!overlayRunning()) return (false, "The NVIDIA overlay isn't running, so there's nothing to clip.");
        key(Alt, false); key(F10, false);
        key(F10, true); key(Alt, true);
        return (true, "Saved an Instant Replay clip (Alt+F10).");
    }

    // ---------- links ----------

    private static readonly Dictionary<string, string> Browsers = new(StringComparer.OrdinalIgnoreCase)
    {
        ["chrome"] = "chrome.exe",
        ["brave"] = "brave.exe",
        ["edge"] = "msedge.exe",
        ["firefox"] = "firefox.exe"
    };

    public static (bool Ok, string Message) OpenUrl(string url, string? browser)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || uri.Scheme != Uri.UriSchemeHttps)
            return (false, "Only https links can be opened.");
        if (browser is not null && Browsers.TryGetValue(browser, out var exe))
        {
            try
            {
                // App Paths lets the shell find the browser without a full path; the link is one argument, never a command line
                var psi = new ProcessStartInfo(exe) { UseShellExecute = true };
                psi.ArgumentList.Add(uri.ToString());
                Process.Start(psi);
                return (true, $"Opened {uri.Host} in {browser}.");
            }
            catch (System.ComponentModel.Win32Exception)
            {
                // that browser isn't installed: fall back to the default one
            }
        }
        Process.Start(new ProcessStartInfo(uri.ToString()) { UseShellExecute = true });
        return (true, $"Opened {uri.Host}.");
    }
}
