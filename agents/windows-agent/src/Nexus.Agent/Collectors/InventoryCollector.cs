using System.Management;
using System.ServiceProcess;
using Microsoft.Win32;
using Nexus.Agent.Models;

namespace Nexus.Agent.Collectors;

public sealed class InventoryCollector
{
    public PcInventoryRequest Collect()
    {
        var inventory = new PcStaticInventory(
            CollectInstalledApps(),
            CollectStartupApps(),
            CollectServices(),
            CollectSecurityStatus()
        );
        return new PcInventoryRequest(inventory);
    }

    private static IReadOnlyList<InstalledAppInfo> CollectInstalledApps()
    {
        var apps = new Dictionary<string, InstalledAppInfo>(StringComparer.OrdinalIgnoreCase);
        var roots = new[]
        {
            (RegistryHive.LocalMachine, RegistryView.Registry64, @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
            (RegistryHive.LocalMachine, RegistryView.Registry32, @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
            (RegistryHive.CurrentUser, RegistryView.Default, @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall")
        };

        foreach (var (hive, view, subKeyPath) in roots)
        {
            try
            {
                using var baseKey = RegistryKey.OpenBaseKey(hive, view);
                using var uninstall = baseKey.OpenSubKey(subKeyPath);
                if (uninstall is null) continue;

                foreach (var name in uninstall.GetSubKeyNames())
                {
                    using var appKey = uninstall.OpenSubKey(name);
                    var displayName = appKey?.GetValue("DisplayName")?.ToString()?.Trim();
                    if (string.IsNullOrWhiteSpace(displayName)) continue;

                    var version = appKey?.GetValue("DisplayVersion")?.ToString()?.Trim();
                    var publisher = appKey?.GetValue("Publisher")?.ToString()?.Trim();
                    apps.TryAdd(displayName, new InstalledAppInfo(displayName, version, publisher));
                }
            }
            catch
            {
                // Skip inaccessible registry hives.
            }
        }

        return apps.Values.OrderBy(a => a.Name, StringComparer.OrdinalIgnoreCase).Take(400).ToList();
    }

    private static IReadOnlyList<StartupAppInfo> CollectStartupApps()
    {
        var list = new List<StartupAppInfo>();
        var keys = new[]
        {
            (RegistryHive.CurrentUser, @"SOFTWARE\Microsoft\Windows\CurrentVersion\Run", "HKCU\\Run"),
            (RegistryHive.LocalMachine, @"SOFTWARE\Microsoft\Windows\CurrentVersion\Run", "HKLM\\Run")
        };

        foreach (var (hive, path, label) in keys)
        {
            try
            {
                using var baseKey = RegistryKey.OpenBaseKey(hive, RegistryView.Default);
                using var runKey = baseKey.OpenSubKey(path);
                if (runKey is null) continue;

                foreach (var valueName in runKey.GetValueNames())
                {
                    var cmd = runKey.GetValue(valueName)?.ToString();
                    if (!string.IsNullOrWhiteSpace(cmd))
                    {
                        list.Add(new StartupAppInfo(valueName, cmd, label));
                    }
                }
            }
            catch
            {
                // Skip restricted startup keys.
            }
        }
        return list;
    }

    private static IReadOnlyList<WindowsServiceInfo> CollectServices()
    {
        var list = new List<WindowsServiceInfo>();
        try
        {
            foreach (var svc in ServiceController.GetServices().OrderBy(s => s.ServiceName).Take(300))
            {
                try
                {
                    list.Add(new WindowsServiceInfo(
                        svc.ServiceName,
                        svc.DisplayName,
                        svc.Status.ToString(),
                        svc.StartType.ToString()
                    ));
                }
                finally
                {
                    svc.Dispose();
                }
            }
        }
        catch
        {
            // Service enumeration fallback.
        }
        return list;
    }

    private static WindowsSecurityStatus CollectSecurityStatus()
    {
        bool? defender = null;
        try
        {
            using var searcher = new ManagementObjectSearcher(
                @"root\SecurityCenter2",
                "SELECT displayName, productState FROM AntiVirusProduct"
            );
            foreach (var obj in searcher.Get())
            {
                var name = obj["displayName"]?.ToString() ?? "";
                if (name.Contains("Defender", StringComparison.OrdinalIgnoreCase) &&
                    int.TryParse(obj["productState"]?.ToString(), out var state))
                {
                    defender = (state & 0x1000) != 0;
                }
            }
        }
        catch
        {
            defender = null;
        }

        return new WindowsSecurityStatus(defender, null, defender);
    }
}
