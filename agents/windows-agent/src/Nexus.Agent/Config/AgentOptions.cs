namespace Nexus.Agent.Config;

public sealed class AgentOptions
{
    public string ServerUrl { get; set; } = "https://nexus.3-141-103-132.sslip.io";
    public int HeartbeatIntervalSeconds { get; set; } = 15;
    public int SampleIntervalSeconds { get; set; } = 10;
    public int BatchUploadIntervalSeconds { get; set; } = 30;
    public int SnapshotIntervalSeconds { get; set; } = 15;
    public int InventoryIntervalMinutes { get; set; } = 360;
    public int MaxBufferedSamples { get; set; } = 50_000;
    public string DataDirectory { get; set; } = ResolveDefaultDataDirectory();

    public static string ResolveDefaultDataDirectory()
    {
        var baseDir = OperatingSystem.IsWindows() && Environment.UserInteractive
            ? Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)
            : Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
        if (string.IsNullOrWhiteSpace(baseDir))
        {
            baseDir = AppContext.BaseDirectory;
        }
        return Path.Combine(baseDir, "NexusAgent");
    }
}
