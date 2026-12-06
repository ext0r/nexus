using System.IO;
using Xunit;

namespace Nexus.Tray.Tests;

public class JarvisVoiceTests
{
    [Fact]
    public async Task Renders_speech_in_the_jarvis_voice_when_installed()
    {
        if (!await MainWindow.JarvisVoiceReadyAsync()) return; // voice not installed on this machine: nothing to check

        var wav = await MainWindow.JarvisClipAsync("Good evening, sir.");

        Assert.NotNull(wav);
        try
        {
            var bytes = File.ReadAllBytes(wav!);
            Assert.Equal("RIFF", System.Text.Encoding.ASCII.GetString(bytes, 0, 4));
            Assert.True(bytes.Length > 22050, "expected at least half a second of 22 kHz 16-bit audio");
        }
        finally
        {
            File.Delete(wav!);
        }
    }

    [Fact]
    public void Spoken_text_drops_markdown_and_links()
    {
        var spoken = MainWindow.SpeakableText("**Package** [UPS](https://ups.com/x) is out for delivery: https://track.example/1");
        Assert.Equal("Package UPS is out for delivery: a link", spoken);
    }
}
