using System.IO;
using Nexus.Tray.Services;
using Xunit;

namespace Nexus.Tray.Tests;

public class AppLauncherTests
{
    [Fact]
    public void Finds_shortcuts_by_name_and_never_picks_an_uninstaller()
    {
        var root = Path.Combine(Path.GetTempPath(), "nexus-startmenu-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path.Combine(root, "Programs", "Discord Inc"));
        foreach (var f in new[] { "Spotify.lnk", "Programs/Discord Inc/Uninstall Discord.lnk", "Programs/Discord Inc/Discord.lnk", "Brave.lnk" })
            File.WriteAllText(Path.Combine(root, f), "");
        try
        {
            Assert.EndsWith("Spotify.lnk", AppLauncher.FindShortcut("spotify", [root]));
            Assert.EndsWith(Path.Combine("Discord Inc", "Discord.lnk"), AppLauncher.FindShortcut("Discord", [root]));
            Assert.EndsWith("Brave.lnk", AppLauncher.FindShortcut("bra", [root]));
            Assert.Null(AppLauncher.FindShortcut("Photoshop", [root]));
        }
        finally { Directory.Delete(root, recursive: true); }
    }

    [Fact]
    public void Skips_a_shortcut_whose_program_was_uninstalled()
    {
        var root = Path.Combine(Path.GetTempPath(), "nexus-lnk-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path.Combine(root, "Brave Apps"));
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell")!)!;
        void Link(string path, string target) { var l = shell.CreateShortcut(path); l.TargetPath = target; l.Save(); }
        try
        {
            Link(Path.Combine(root, "Spotify.lnk"), Path.Combine(root, "gone", "Spotify.exe"));      // uninstalled app
            Link(Path.Combine(root, "Brave Apps", "Spotify.lnk"), Environment.ProcessPath!);         // working web app
            Assert.EndsWith(Path.Combine("Brave Apps", "Spotify.lnk"), AppLauncher.FindShortcut("Spotify", [root]));
        }
        finally { Directory.Delete(root, recursive: true); }
    }

    [Theory]
    [InlineData("http://example.com")]
    [InlineData("file:///C:/Windows/System32/cmd.exe")]
    [InlineData("javascript:alert(1)")]
    [InlineData("not a url")]
    public void Opens_only_https_links(string url) => Assert.False(AppLauncher.OpenUrl(url, "chrome").Ok);

    [Fact]
    public void Refuses_unknown_media_keys() => Assert.False(AppLauncher.PressMedia("format_disk").Ok);
}
