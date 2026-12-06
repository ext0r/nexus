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

public class JarvisSpeechTrimTests
{
    [Fact]
    public void Short_answers_are_spoken_whole()
    {
        Assert.Equal("All quiet, sir.", MainWindow.TrimForSpeech("All quiet, sir."));
    }

    [Fact]
    public void Long_answers_stop_at_a_sentence_and_fit_the_server_cap()
    {
        var text = string.Concat(Enumerable.Repeat("Your package from Amazon is on its way and should arrive today. ", 20));
        var spoken = MainWindow.TrimForSpeech(text);
        Assert.True(spoken.Length <= 700);
        Assert.EndsWith("today. The rest is on screen, sir.", spoken);
    }
}
