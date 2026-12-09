using Microsoft.Win32;

namespace Nexus.Tray.Services;

/// <summary>"Start with Windows": a per-user Run entry that launches Nexus hidden in the tray.</summary>
public static class Startup
{
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string Name = "Nexus";

    public static bool IsEnabled
    {
        get
        {
            using var key = Registry.CurrentUser.OpenSubKey(RunKey);
            return key?.GetValue(Name) is string;
        }
    }

    public static void Set(bool enabled)
    {
        if (AppPaths.Overridden) return; // a test copy (NEXUS_DATA_DIR) never repoints the installed app's autostart
        using var key = Registry.CurrentUser.CreateSubKey(RunKey);
        if (enabled) key.SetValue(Name, $"\"{Environment.ProcessPath}\" --tray");
        else key.DeleteValue(Name, throwOnMissingValue: false);
    }
}
