using System.Diagnostics;
using System.Management;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using LibreHardwareMonitor.Hardware;
using Nexus.Agent.Models;

namespace Nexus.Agent.Collectors;

public sealed class HardwareSensorCollector : IDisposable
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
    private struct MemoryStatusEx
    {
        public uint dwLength;
        public uint dwMemoryLoad;
        public ulong ullTotalPhys;
        public ulong ullAvailPhys;
        public ulong ullTotalPageFile;
        public ulong ullAvailPageFile;
        public ulong ullTotalVirtual;
        public ulong ullAvailVirtual;
        public ulong ullAvailExtendedVirtual;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GlobalMemoryStatusEx(ref MemoryStatusEx lpBuffer);

    private readonly NvmlCollector _nvml = new();
    private readonly Computer? _lhmComputer;
    private readonly PerformanceCounter? _cpuCounter;
    private readonly PerformanceCounter? _diskReadCounter;
    private readonly PerformanceCounter? _diskWriteCounter;
    private long _prevNetSent;
    private long _prevNetRecv;
    private DateTimeOffset _prevNetTime = DateTimeOffset.UtcNow;

    private readonly string _cpuModel;
    private readonly string _motherboard;
    private readonly int _ramTotalMb;

    public HardwareSensorCollector()
    {
        try
        {
            _lhmComputer = new Computer
            {
                IsCpuEnabled = true,
                IsMotherboardEnabled = true
            };
            _lhmComputer.Open();
        }
        catch
        {
            _lhmComputer = null;
        }

        try
        {
            _cpuCounter = new PerformanceCounter("Processor", "% Processor Time", "_Total", true);
            _cpuCounter.NextValue();
            _diskReadCounter = new PerformanceCounter("PhysicalDisk", "Disk Read Bytes/sec", "_Total", true);
            _diskReadCounter.NextValue();
            _diskWriteCounter = new PerformanceCounter("PhysicalDisk", "Disk Write Bytes/sec", "_Total", true);
            _diskWriteCounter.NextValue();
        }
        catch
        {
            // Fallback gracefully if performance counters are restricted.
        }

        (_prevNetSent, _prevNetRecv) = ReadTotalNetworkBytes();
        _cpuModel = QueryWmiString("SELECT Name FROM Win32_Processor", "Name") ?? "Unknown CPU";
        _motherboard = BuildMotherboardName();
        _ramTotalMb = ReadMemoryUsageMb().TotalMb;
    }

    public PcHeartbeatRequest CollectHostInfo()
    {
        var gpu = _nvml.TrySample();
        var gpuModel = gpu?.GpuName
            ?? QueryWmiString("SELECT Name FROM Win32_VideoController", "Name")
            ?? "Unknown GPU";

        var uptime = TimeSpan.FromMilliseconds(Environment.TickCount64);
        var bootTime = DateTimeOffset.UtcNow.Subtract(uptime);

        return new PcHeartbeatRequest(
            Environment.MachineName,
            Environment.OSVersion.VersionString,
            _cpuModel,
            gpuModel,
            _ramTotalMb,
            _motherboard,
            bootTime.ToString("O")
        );
    }

    public PcMetricPoint CollectMetricPoint()
    {
        var now = DateTimeOffset.UtcNow;
        var cpuPct = ReadCpuPercent();
        var cpuTemp = ReadCpuTempC();
        var gpu = _nvml.TrySample();
        var (ramUsedMb, ramTotalMb) = ReadMemoryUsageMb();
        var diskUsedPct = ReadSystemDriveUsedPct();
        var diskReadKbps = SafeCounterValue(_diskReadCounter) / 1024.0;
        var diskWriteKbps = SafeCounterValue(_diskWriteCounter) / 1024.0;
        var (netUpKbps, netDownKbps) = ReadNetworkKbps(now);
        var uptimeSec = Math.Max(0, Environment.TickCount64 / 1000L);

        return new PcMetricPoint(
            now.ToString("O"),
            Math.Round(cpuPct, 2),
            cpuTemp.HasValue ? Math.Round(cpuTemp.Value, 1) : null,
            gpu is not null ? Math.Round(gpu.GpuUtilizationPct, 1) : null,
            gpu is not null ? Math.Round(gpu.TemperatureC, 1) : null,
            gpu?.VramUsedMb,
            gpu?.VramTotalMb,
            ramUsedMb,
            ramTotalMb,
            Math.Round(diskUsedPct, 2),
            Math.Round(diskReadKbps, 2),
            Math.Round(diskWriteKbps, 2),
            Math.Round(netUpKbps, 2),
            Math.Round(netDownKbps, 2),
            uptimeSec
        );
    }

    private double ReadCpuPercent()
    {
        var val = SafeCounterValue(_cpuCounter);
        return Math.Clamp(val, 0.0, 100.0);
    }

    private double? ReadCpuTempC()
    {
        if (_lhmComputer is null) return null;

        try
        {
            foreach (var hw in _lhmComputer.Hardware)
            {
                if (hw.HardwareType != HardwareType.Cpu) continue;
                hw.Update();

                var preferred = hw.Sensors
                    .Where(s => s.SensorType == SensorType.Temperature && s.Value.HasValue)
                    .OrderByDescending(s =>
                        s.Name.Contains("Package", StringComparison.OrdinalIgnoreCase) ? 3 :
                        s.Name.Contains("Core Max", StringComparison.OrdinalIgnoreCase) ? 2 : 1)
                    .FirstOrDefault();

                if (preferred?.Value is not null)
                {
                    return preferred.Value.Value;
                }
            }
        }
        catch
        {
            return null;
        }
        return null;
    }

    private (int UsedMb, int TotalMb) ReadMemoryUsageMb()
    {
        var status = new MemoryStatusEx { dwLength = (uint)Marshal.SizeOf<MemoryStatusEx>() };
        if (!GlobalMemoryStatusEx(ref status))
        {
            return (0, 1);
        }

        var totalMb = (int)Math.Max(1, status.ullTotalPhys / (1024UL * 1024UL));
        var availMb = (int)(status.ullAvailPhys / (1024UL * 1024UL));
        return (Math.Max(0, totalMb - availMb), totalMb);
    }

    private static double ReadSystemDriveUsedPct()
    {
        var drives = DriveInfo.GetDrives().Where(d => d.IsReady && d.DriveType == DriveType.Fixed).ToList();
        if (drives.Count == 0) return 0;

        var total = drives.Sum(d => d.TotalSize);
        var free = drives.Sum(d => d.AvailableFreeSpace);
        if (total <= 0) return 0;
        return ((double)(total - free) / total) * 100.0;
    }

    private (double UpKbps, double DownKbps) ReadNetworkKbps(DateTimeOffset now)
    {
        var (sent, recv) = ReadTotalNetworkBytes();
        var elapsedSec = Math.Max(0.25, (now - _prevNetTime).TotalSeconds);
        var upDelta = Math.Max(0, sent - _prevNetSent);
        var downDelta = Math.Max(0, recv - _prevNetRecv);
        _prevNetSent = sent;
        _prevNetRecv = recv;
        _prevNetTime = now;

        return ((upDelta / 1024.0) / elapsedSec, (downDelta / 1024.0) / elapsedSec);
    }

    private static (long Sent, long Received) ReadTotalNetworkBytes()
    {
        long sent = 0;
        long received = 0;
        foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (nic.OperationalStatus != OperationalStatus.Up ||
                nic.NetworkInterfaceType == NetworkInterfaceType.Loopback)
            {
                continue;
            }
            var stats = nic.GetIPStatistics();
            sent += stats.BytesSent;
            received += stats.BytesReceived;
        }
        return (sent, received);
    }

    private static double SafeCounterValue(PerformanceCounter? counter)
    {
        if (counter is null) return 0;
        try
        {
            return counter.NextValue();
        }
        catch
        {
            return 0;
        }
    }

    private static string BuildMotherboardName()
    {
        var mfg = QueryWmiString("SELECT Manufacturer FROM Win32_BaseBoard", "Manufacturer");
        var product = QueryWmiString("SELECT Product FROM Win32_BaseBoard", "Product");
        var combined = string.Join(" ", new[] { mfg, product }.Where(s => !string.IsNullOrWhiteSpace(s)));
        return string.IsNullOrWhiteSpace(combined) ? "Unknown Motherboard" : combined;
    }

    private static string? QueryWmiString(string query, string property)
    {
        try
        {
            using var searcher = new ManagementObjectSearcher(query);
            foreach (var obj in searcher.Get())
            {
                var value = obj[property]?.ToString()?.Trim();
                if (!string.IsNullOrWhiteSpace(value))
                {
                    return value;
                }
            }
        }
        catch
        {
            return null;
        }
        return null;
    }

    public void Dispose()
    {
        _nvml.Dispose();
        _cpuCounter?.Dispose();
        _diskReadCounter?.Dispose();
        _diskWriteCounter?.Dispose();
        try { _lhmComputer?.Close(); } catch { }
    }
}
