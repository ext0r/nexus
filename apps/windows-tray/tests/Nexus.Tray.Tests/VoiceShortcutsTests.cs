using System.IO;
using NAudio.Wave;
using Nexus.Tray.Services;
using Xunit;

namespace Nexus.Tray.Tests;

public class VoiceShortcutsTests
{
    [Theory]
    [InlineData("Jarvis, clip that.", VoiceShortcuts.Kind.Clip)]
    [InlineData("clip that", VoiceShortcuts.Kind.Clip)]
    [InlineData("Clip it, please", VoiceShortcuts.Kind.Clip)]
    [InlineData("Hey Jarvis clip that", VoiceShortcuts.Kind.Clip)]
    [InlineData("You up, Jarvis?", VoiceShortcuts.Kind.YouUp)]
    [InlineData("you up", VoiceShortcuts.Kind.YouUp)]
    [InlineData("Are you awake?", VoiceShortcuts.Kind.YouUp)]
    [InlineData("Wake up, daddy's home.", VoiceShortcuts.Kind.DaddysHome)]
    [InlineData("wake up daddys home", VoiceShortcuts.Kind.DaddysHome)]
    [InlineData("Wake up, Jarvis, daddy's home!", VoiceShortcuts.Kind.DaddysHome)]
    [InlineData("What's the weather?", VoiceShortcuts.Kind.None)]
    [InlineData("Clip that video and send it to Sam", VoiceShortcuts.Kind.None)]
    [InlineData("Are you up for a game later with my friends", VoiceShortcuts.Kind.None)]
    [InlineData("Remind me to wake up early, daddy's home late", VoiceShortcuts.Kind.None)]
    public void Matches_only_the_whole_phrase(string heard, VoiceShortcuts.Kind expected) =>
        Assert.Equal(expected, VoiceShortcuts.Match(heard));

    [Fact]
    public void Nvidia_clip_presses_alt_backslash_only_while_the_overlay_runs()
    {
        var keys = new List<string>();
        void Rec(byte vk, bool up) => keys.Add((up ? "-" : "+") + vk.ToString("X2"));
        Assert.True(AppLauncher.NvidiaClip(() => true, Rec).Ok);
        Assert.Equal(new[] { "+12", "+DC", "-DC", "-12" }, keys);
        keys.Clear();
        var off = AppLauncher.NvidiaClip(() => false, Rec);
        Assert.False(off.Ok);
        Assert.Empty(keys);
    }
}

public class ClapDetectorTests
{
    private const int Block = 1280; // 80 ms at 16 kHz, as the mic delivers it

    private static short[] Quiet(int seed) { var r = new Random(seed); return Enumerable.Range(0, Block).Select(_ => (short)r.Next(-150, 150)).ToArray(); }

    /// <summary>a clap: a sharp burst of about 15 ms that decays fast, inside one block</summary>
    private static short[] Clap(int seed)
    {
        var r = new Random(seed);
        var s = Quiet(seed);
        for (var i = 0; i < 240; i++) s[200 + i] = (short)(r.Next(-1, 2) * 26000 * Math.Exp(-i / 50.0) + r.Next(-300, 300));
        return s;
    }

    private static short[] Voice(int i) => Enumerable.Range(0, Block).Select(n => (short)(Math.Sin((i * Block + n) * 0.09) * 14000)).ToArray();

    private static int Feed(ClapDetector d, IEnumerable<short[]> blocks) => blocks.Count(d.Add);

    private static IEnumerable<short[]> Silence(int blocks, int seed = 1) => Enumerable.Range(0, blocks).Select(i => Quiet(seed + i));

    [Fact]
    public void Two_claps_half_a_second_apart_are_a_double_clap()
    {
        var d = new ClapDetector();
        var blocks = Silence(20).Append(Clap(1)).Concat(Silence(5, 50)).Append(Clap(2)).Concat(Silence(5, 90));
        Assert.Equal(1, Feed(d, blocks));
    }

    [Fact]
    public void One_clap_claps_too_far_apart_or_too_soon_after_a_double_do_not_count()
    {
        Assert.Equal(0, Feed(new ClapDetector(), Silence(20).Append(Clap(1)).Concat(Silence(30))));
        Assert.Equal(0, Feed(new ClapDetector(), Silence(20).Append(Clap(1)).Concat(Silence(20, 7)).Append(Clap(2)).Concat(Silence(5))));
        // a third and fourth clap right after a double are not a second double
        var d = new ClapDetector();
        Assert.Equal(1, Feed(d, Silence(20).Append(Clap(1)).Concat(Silence(5)).Append(Clap(2)).Concat(Silence(5)).Append(Clap(3)).Concat(Silence(5)).Append(Clap(4)).Concat(Silence(5))));
    }

    [Fact]
    public void Loud_sustained_sound_is_not_clapping()
    {
        Assert.Equal(0, Feed(new ClapDetector(), Silence(20).Concat(Enumerable.Range(0, 40).Select(Voice)).Concat(Silence(10))));
    }

    [Fact]
    public void Recorded_speech_never_counts_as_a_double_clap()
    {
        var dir = Path.Combine(AppContext.BaseDirectory, "WakeClips");
        foreach (var file in Directory.GetFiles(dir, "*.wav"))
        {
            using var reader = new WaveFileReader(file);
            Assert.Equal(16000, reader.WaveFormat.SampleRate);
            var bytes = new byte[reader.Length];
            var read = reader.Read(bytes, 0, bytes.Length);
            var samples = new short[read / 2];
            Buffer.BlockCopy(bytes, 0, samples, 0, samples.Length * 2);
            var d = new ClapDetector();
            var blocks = Enumerable.Range(0, samples.Length / Block).Select(i => samples[(i * Block)..((i + 1) * Block)]);
            Assert.True(Feed(d, Silence(10).Concat(blocks)) == 0, Path.GetFileName(file));
        }
    }
}
