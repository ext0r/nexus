using Nexus.Tray.Services;
using Xunit;

namespace Nexus.Tray.Tests;

public class QuestionRecorderTests
{
    private static short[] Chunk(double amplitude, int seed)
    {
        var rng = new Random(seed);
        var s = new short[1280];
        for (var i = 0; i < s.Length; i++) s[i] = (short)(Math.Sin(i * 0.3) * amplitude + rng.Next(-60, 60));
        return s;
    }

    [Fact]
    public async Task Stops_after_a_second_of_quiet_following_speech()
    {
        var rec = new VoiceInput.QuestionRecorder();
        var fed = 0;
        for (; fed < 6; fed++) rec.Add(Chunk(0, fed));            // room noise
        for (; fed < 26; fed++) rec.Add(Chunk(6000, fed));        // 1.6 s of speech
        for (; fed < 60 && !rec.Done.IsCompleted; fed++) rec.Add(Chunk(0, fed));
        var wav = await rec.Done;

        Assert.NotNull(wav);
        Assert.Equal("RIFF", System.Text.Encoding.ASCII.GetString(wav!, 0, 4));
        Assert.InRange(fed, 38, 42); // ~1 s (12-13 chunks) of quiet after speech ended at chunk 26
    }

    [Fact]
    public async Task A_short_noise_burst_is_not_a_question()
    {
        var rec = new VoiceInput.QuestionRecorder();
        var fed = 0;
        for (; fed < 6; fed++) rec.Add(Chunk(0, fed));
        for (; fed < 9; fed++) rec.Add(Chunk(6000, fed));         // 0.24 s bang
        for (; fed < 60 && !rec.Done.IsCompleted; fed++) rec.Add(Chunk(0, fed));
        Assert.Null(await rec.Done);
    }

    [Fact]
    public async Task Gives_up_when_nobody_speaks()
    {
        var rec = new VoiceInput.QuestionRecorder();
        for (var i = 0; i < 100 && !rec.Done.IsCompleted; i++) rec.Add(Chunk(0, i));
        Assert.Null(await rec.Done);
    }
}
