using System.Diagnostics;
using System.Management;
using System.Net.NetworkInformation;
using Nexus.Agent.Models;

namespace Nexus.Agent.Collectors;

public sealed class ProcessAndNetworkCollector
{
    private readonly Dictionary<int, (TimeSpan CpuTime, DateTimeOffset SampledAt)> _prevCpu = new();
    private readonly int _cpuCount = Math.Max(1, Environment.ProcessorCount);

    public PcLiveSnapshotRequest CollectSnapshot()
    {
        var now = DateTimeOffset.UtcNow;
        var processes = CollectProcesses(now);
        var connections = CollectNetworkConnections();
        var disks = CollectDiskHealth();

        return new PcLiveSnapshotRequest(
            now.ToString("O"),
            processes,
            connections,
            disks
        );
    }

    private IReadOnlyList<PcProcessInfo> CollectProcesses(DateTimeOffset now)
    {
        var list = new List<PcProcessInfo>();
        var currentPids = new HashSet<int>();

        foreach (var proc in Process.GetProcesses())
        {
            try
            {
                currentPids.Add(proc.Id);
                var totalCpu = proc.TotalProcessorTime;
                double cpuPct = 0;

                if (_prevCpu.TryGetValue(proc.Id, out var prev))
                {
                    var elapsedMs = (now - prev.SampledAt).TotalMilliseconds;
                    if (elapsedMs > 50)
                    {
                        var cpuMs = (totalCpu - prev.CpuTime).TotalMilliseconds;
                        cpuPct = Math.Clamp((cpuMs / (elapsedMs * _cpuCount)) * 100.0, 0, 100);
                    }
                }
                _prevCpu[proc.Id] = (totalCpu, now);

                string? exePath = null;
                try { exePath = proc.MainModule?.FileName; } catch { }

                string? startedAt = null;
                try { startedAt = proc.StartTime.ToUniversalTime().ToString("O"); } catch { }

                var ramMb = Math.Round(proc.WorkingSet64 / (1024.0 * 1024.0), 1);
                list.Add(new PcProcessInfo(
                    proc.Id,
                    proc.ProcessName,
                    exePath,
                    Math.Round(cpuPct, 2),
                    ramMb,
                    null,
                    null,
                    null,
                    startedAt
                ));
            }
            catch
            {
                // System/protected processes deny handle inspection in read-only user mode.
            }
            finally
            {
                proc.Dispose();
            }
        }

        foreach (var stalePid in _prevCpu.Keys.Where(id => !currentPids.Contains(id)).ToList())
        {
            _prevCpu.Remove(stalePid);
        }

        return list
            .OrderByDescending(p => p.CpuPct)
            .ThenByDescending(p => p.RamMb)
            .Take(100)
            .ToList();
    }

    private static IReadOnlyList<PcNetworkConnectionInfo> CollectNetworkConnections()
    {
        var results = new List<PcNetworkConnectionInfo>();
        try
        {
            var props = IPGlobalProperties.GetIPGlobalProperties();
            foreach (var tcp in props.GetActiveTcpConnections().Take(200))
            {
                results.Add(new PcNetworkConnectionInfo(
                    "TCP",
                    tcp.LocalEndPoint.Address.ToString(),
                    tcp.LocalEndPoint.Port,
                    tcp.RemoteEndPoint.Address.ToString(),
                    tcp.RemoteEndPoint.Port,
                    tcp.State.ToString(),
                    null,
                    null
                ));
            }
        }
        catch
        {
            // Ignore transient socket enumeration errors.
        }
        return results;
    }

    private static IReadOnlyList<PcDiskHealthInfo> CollectDiskHealth()
    {
        var healthByIndex = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        try
        {
            using var searcher = new ManagementObjectSearcher(
                @"root\Microsoft\Windows\Storage",
                "SELECT FriendlyName, HealthStatus FROM MSFT_PhysicalDisk"
            );
            foreach (var obj in searcher.Get())
            {
                var name = obj["FriendlyName"]?.ToString() ?? "Disk";
                var statusCode = obj["HealthStatus"]?.ToString();
                var label = statusCode switch
                {
                    "0" => "Healthy",
                    "1" => "Warning",
                    "2" => "Unhealthy",
                    _ => "Unknown"
                };
                healthByIndex[name] = label;
            }
        }
        catch
        {
            // Storage WMI namespace may be unavailable without permissions.
        }

        var defaultHealth = healthByIndex.Values.FirstOrDefault() ?? "Healthy";
        var disks = new List<PcDiskHealthInfo>();
        foreach (var drive in DriveInfo.GetDrives().Where(d => d.IsReady && d.DriveType == DriveType.Fixed))
        {
            var totalGb = Math.Round(drive.TotalSize / (1024.0 * 1024.0 * 1024.0), 2);
            var freeGb = Math.Round(drive.AvailableFreeSpace / (1024.0 * 1024.0 * 1024.0), 2);
            var usedGb = Math.Round(Math.Max(0, totalGb - freeGb), 2);
            disks.Add(new PcDiskHealthInfo(
                string.IsNullOrWhiteSpace(drive.VolumeLabel) ? drive.Name : drive.VolumeLabel,
                drive.Name,
                totalGb,
                usedGb,
                freeGb,
                defaultHealth,
                null
            ));
        }
        return disks;
    }
}
