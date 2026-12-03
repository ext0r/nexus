using System.Text.Json.Serialization;

namespace Nexus.Agent.Models;

public sealed record PcMetricPoint(
    string RecordedAt,
    double CpuPct,
    double? CpuTempC,
    double? GpuPct,
    double? GpuTempC,
    int? GpuVramUsedMb,
    int? GpuVramTotalMb,
    int RamUsedMb,
    int RamTotalMb,
    double DiskUsedPct,
    double DiskReadKbps,
    double DiskWriteKbps,
    double NetUpKbps,
    double NetDownKbps,
    long UptimeSec
);

public sealed record PcProcessInfo(
    int Pid,
    string ProcessName,
    string? ExePath,
    double CpuPct,
    double RamMb,
    double? GpuPct,
    double? DiskKbps,
    double? NetKbps,
    string? StartedAt
);

public sealed record PcNetworkConnectionInfo(
    string Protocol,
    string LocalAddress,
    int LocalPort,
    string RemoteAddress,
    int RemotePort,
    string State,
    int? Pid,
    string? ProcessName
);

public sealed record PcDiskHealthInfo(
    string Name,
    string Mount,
    double TotalGb,
    double UsedGb,
    double FreeGb,
    string HealthStatus,
    double? TemperatureC
);

public sealed record InstalledAppInfo(string Name, string? Version, string? Publisher);

public sealed record StartupAppInfo(string Name, string Command, string Location);

public sealed record WindowsServiceInfo(string Name, string DisplayName, string Status, string StartType);

public sealed record WindowsSecurityStatus(
    bool? DefenderEnabled,
    bool? FirewallEnabled,
    bool? RealTimeProtection
);

public sealed record PcStaticInventory(
    IReadOnlyList<InstalledAppInfo> InstalledApps,
    IReadOnlyList<StartupAppInfo> StartupApps,
    IReadOnlyList<WindowsServiceInfo> Services,
    WindowsSecurityStatus SecurityStatus
);

public sealed record PcHeartbeatRequest(
    string Hostname,
    string OsVersion,
    string CpuModel,
    string GpuModel,
    int RamTotalMb,
    string Motherboard,
    string BootTimeAt
);

public sealed record PcMetricsBatchRequest(IReadOnlyList<PcMetricPoint> Samples);

public sealed record PcLiveSnapshotRequest(
    string RecordedAt,
    IReadOnlyList<PcProcessInfo> Processes,
    IReadOnlyList<PcNetworkConnectionInfo> NetworkConnections,
    IReadOnlyList<PcDiskHealthInfo> DisksHealth
);

public sealed record PcInventoryRequest(PcStaticInventory Inventory);

public sealed record PairCompleteRequest(
    string PairingCode,
    string? DeviceName,
    string? DeviceFingerprint
);

public sealed record PairCompleteResponse(
    [property: JsonPropertyName("deviceToken")] string DeviceToken
);

public sealed record ProbeSummary(
    PcHeartbeatRequest Host,
    PcMetricPoint Metrics,
    int ProcessCount,
    int ConnectionCount,
    IReadOnlyList<PcDiskHealthInfo> Disks,
    IReadOnlyList<PcProcessInfo> TopProcesses
);
