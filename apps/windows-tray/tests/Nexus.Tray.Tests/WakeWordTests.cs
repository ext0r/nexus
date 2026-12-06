using System.IO;
using System.Text.Json;
using Nexus.Tray.Services;
using Xunit;

namespace Nexus.Tray.Tests;

/// <summary>
/// The C# port of openWakeWord against the official Python package: golden-openwakeword.json holds the
/// per-80 ms scores openwakeword 0.6 (onnx) gave for the same clips, each padded with 2 s of silence before
/// and 1 s after. A wrong port scores ~0 without any error, so this comparison is the real proof.
/// Skipped when the models are not installed on this machine.
/// </summary>
public class WakeWordTests
{
    private static readonly string Clips = Path.Combine(AppContext.BaseDirectory, "WakeClips");
    private const int WarmupFrames = 20; // the first frames depend on random start-up noise in both versions

    private static short[] Padded(string clip)
    {
        var bytes = File.ReadAllBytes(Path.Combine(Clips, clip));
        var data = FindData(bytes);
        var samples = new short[32000 + data.Count / 2 + 16000];
        Buffer.BlockCopy(bytes, data.Offset, samples, 32000 * 2, data.Count);
        return samples;
    }

    private static ArraySegment<byte> FindData(byte[] wav)
    {
        for (var i = 12; i + 8 <= wav.Length;)
        {
            var id = System.Text.Encoding.ASCII.GetString(wav, i, 4);
            var size = BitConverter.ToInt32(wav, i + 4);
            if (id == "data") return new ArraySegment<byte>(wav, i + 8, Math.Min(size, wav.Length - i - 8) & ~1);
            i += 8 + size + (size & 1);
        }
        throw new InvalidDataException("no data chunk");
    }

    private static List<float> Score(WakeWordDetector detector, short[] samples)
    {
        var scores = new List<float>();
        for (var i = 0; i + WakeWordDetector.ChunkSamples <= samples.Length; i += WakeWordDetector.ChunkSamples)
            scores.Add(detector.Process(samples.AsSpan(i, WakeWordDetector.ChunkSamples)));
        return scores;
    }

    [Fact]
    public void Matches_the_python_reference_and_fires_only_on_jarvis()
    {
        if (!WakeWordDetector.ModelsInstalled()) return;
        var golden = JsonSerializer.Deserialize<Dictionary<string, List<float>>>(File.ReadAllText(Path.Combine(Clips, "golden-openwakeword.json")))!;
        using var detector = new WakeWordDetector();

        foreach (var (clip, expected) in golden)
        {
            detector.Reset();
            var actual = Score(detector, Padded(clip));
            Assert.Equal(expected.Count, actual.Count);
            for (var f = WarmupFrames; f < expected.Count; f++)
                Assert.True(Math.Abs(expected[f] - actual[f]) < 0.02, $"{clip} frame {f}: python {expected[f]:F4}, C# {actual[f]:F4}");

            var fired = actual.Skip(WarmupFrames).Max() >= 0.5f;
            Assert.Equal(clip.StartsWith("pos_"), fired);
        }
    }
}
