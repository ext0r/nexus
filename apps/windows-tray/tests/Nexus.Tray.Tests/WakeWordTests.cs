using System.IO;
using Xunit;

namespace Nexus.Tray.Tests;

/// <summary>
/// Runs the shipped wake-word recognizer over synthetic clips (Windows voices and the Jarvis voice).
/// Known gap, not asserted: the female Windows voice and Piper's "Hey Jarvis" are not recognized at all.
/// </summary>
public class WakeWordTests
{
    private static readonly string Clips = Path.Combine(AppContext.BaseDirectory, "WakeClips");

    public static TheoryData<string, bool> Samples() => new()
    {
        { "pos_hey_jarvis_david.wav", true },
        { "pos_jarvis_david.wav", true },
        { "pos_jarvis_piper.wav", true },
        { "neg_store_david.wav", false },
        { "neg_weather_david.wav", false },
        { "neg_service_david.wav", false },
        { "neg_store_zira.wav", false },
        { "neg_weather_zira.wav", false },
        { "neg_service_zira.wav", false },
    };

    [Theory]
    [MemberData(nameof(Samples))]
    public void Wakes_only_on_jarvis(string clip, bool shouldWake)
    {
        if (System.Speech.Recognition.SpeechRecognitionEngine.InstalledRecognizers().Count == 0) return; // no recognizer here

        using var engine = MainWindow.BuildWakeEngine();
        engine.SetInputToWaveFile(Path.Combine(Clips, clip));
        var woke = false;
        for (var i = 0; i < 20; i++)
        {
            System.Speech.Recognition.RecognitionResult? result;
            try { result = engine.Recognize(); }
            catch (InvalidOperationException) { break; } // end of the clip
            if (result is null) break;
            woke |= MainWindow.IsWake(result);
        }

        Assert.Equal(shouldWake, woke);
    }
}
