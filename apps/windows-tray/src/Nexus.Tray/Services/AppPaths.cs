using System.IO;

namespace Nexus.Tray.Services;

/// <summary>
/// Where the app keeps its files: %LOCALAPPDATA%\Nexus, or NEXUS_DATA_DIR when set. The override lets a test copy run
/// beside the installed app without touching its session, companion credential or settings.
/// </summary>
public static class AppPaths
{
    public static string Data { get; } =
        Environment.GetEnvironmentVariable("NEXUS_DATA_DIR") is { Length: > 0 } dir
            ? Path.GetFullPath(dir)
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Nexus");

    public static bool Overridden => Environment.GetEnvironmentVariable("NEXUS_DATA_DIR") is { Length: > 0 };
}
