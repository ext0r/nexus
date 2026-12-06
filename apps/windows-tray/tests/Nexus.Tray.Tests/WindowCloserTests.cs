using Nexus.Tray.Services;
using Xunit;
using Xunit.Abstractions;

namespace Nexus.Tray.Tests;

public class WindowCloserTests(ITestOutputHelper output)
{
    private static WindowCloser.Window W(string title, string appId, string process) => new(IntPtr.Zero, title, appId, 999_999, process);

    [Fact]
    public void Closes_a_web_app_by_its_app_id_and_never_a_whole_browser_by_title()
    {
        var windows = new[]
        {
            W("Song • Artist", "Brave._crx_spotify", "brave"),            // Brave Spotify app window, title shows the track
            W("Spotify playlists - Brave", "Brave", "brave"),             // a normal Brave window with a Spotify tab
            W("Notes", "", "notepad")
        };
        var hits = WindowCloser.Matching("Spotify", windows, ["Brave._crx_spotify"]);
        Assert.Single(hits);
        Assert.Equal("Song • Artist", hits[0].Title);

        Assert.Empty(WindowCloser.Matching("Spotify", windows, []));                 // title fallback skips browsers
        Assert.Single(WindowCloser.Matching("notes", windows, []));
    }

    [Fact]
    public void Lists_live_windows_with_app_ids()
    {
        var windows = WindowCloser.TopLevelWindows();
        foreach (var w in windows) output.WriteLine($"{w.Process} | {w.AppId} | {w.Title}");
        Assert.NotEmpty(windows);
    }
}
