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

    [Fact]
    public void Discord_keybinds_press_alt_semicolon_or_quote_and_release_in_reverse_only_while_discord_runs()
    {
        var keys = new List<string>();
        void Rec(byte vk, bool up) => keys.Add((up ? "-" : "+") + vk.ToString("X2"));

        Assert.True(AppLauncher.DiscordHotkey("discord_deafen", () => true, Rec).Ok);
        Assert.Equal(new[] { "+12", "+BA", "-BA", "-12" }, keys); // Alt+; deafens
        keys.Clear();
        Assert.True(AppLauncher.DiscordHotkey("discord_mute", () => true, Rec).Ok);
        Assert.Equal(new[] { "+12", "+DE", "-DE", "-12" }, keys); // Alt+' mutes
        keys.Clear();

        var off = AppLauncher.DiscordHotkey("discord_deafen", () => false, Rec);
        Assert.False(off.Ok);
        Assert.Contains("isn't running", off.Message);
        Assert.False(AppLauncher.DiscordHotkey("discord_quit", () => true, Rec).Ok);
        Assert.Empty(keys);
    }
}
