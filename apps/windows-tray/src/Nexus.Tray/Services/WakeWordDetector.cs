using System.IO;
using System.Security.Cryptography;
using Microsoft.ML.OnnxRuntime;
using Microsoft.ML.OnnxRuntime.Tensors;

namespace Nexus.Tray.Services;

/// <summary>
/// openWakeWord's "hey jarvis" model, run on this PC (github.com/dscripka/openWakeWord v0.5.1; the pre-trained
/// models are CC BY-NC-SA 4.0, fine for personal use, kept out of the repo). A line-for-line port of
/// openwakeword/utils.py AudioFeatures._streaming_features and model.py predict for one model:
/// 16 kHz int16 audio in 1280-sample (80 ms) chunks -> melspectrogram (x/10 + 2) -> 96-value embeddings
/// over 76-frame windows -> the last 16 embeddings -> a 0..1 score. Nothing leaves the PC.
/// </summary>
public sealed class WakeWordDetector : IDisposable
{
    public const int ChunkSamples = 1280;
    public static readonly string ModelDir = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Nexus", "voice", "wake");

    // pinned SHA-256 of the v0.5.1 release files
    private static readonly (string File, string Sha)[] Models =
    [
        ("melspectrogram.onnx", "ba2b0e0f8b7b875369a2c89cb13360ff53bac436f2895cced9f479fa65eb176f"),
        ("embedding_model.onnx", "70d164290c1d095d1d4ee149bc5e00543250a7316b59f31d056cff7bd3075c1f"),
        ("hey_jarvis_v0.1.onnx", "94a13cfe60075b132f6a472e7e462e8123ee70861bc3fb58434a73712ee0d2cb")
    ];

    private const int MelBins = 32, WindowFrames = 76, EmbeddingSize = 96, FeatureFrames = 16;
    private const int MelMaxLen = 10 * 97, FeatureMaxLen = 120, ContextSamples = 160 * 3;

    private readonly InferenceSession _mel, _embedding, _wake;
    private readonly List<short> _raw = [];
    private readonly List<float[]> _melBuffer = [];
    private readonly List<float[]> _features = [];
    private int _predictions;

    public static bool ModelsInstalled(string? dir = null)
    {
        dir ??= ModelDir;
        try
        {
            foreach (var (file, sha) in Models)
            {
                var path = Path.Combine(dir, file);
                if (!File.Exists(path)) return false;
                using var f = File.OpenRead(path);
                if (Convert.ToHexStringLower(SHA256.HashData(f)) != sha) return false;
            }
            return true;
        }
        catch (IOException) { return false; }
    }

    public WakeWordDetector(string? dir = null, int noiseSeed = 0)
    {
        dir ??= ModelDir;
        var options = new SessionOptions { IntraOpNumThreads = 1, InterOpNumThreads = 1 };
        _mel = new InferenceSession(Path.Combine(dir, "melspectrogram.onnx"), options);
        _embedding = new InferenceSession(Path.Combine(dir, "embedding_model.onnx"), options);
        _wake = new InferenceSession(Path.Combine(dir, "hey_jarvis_v0.1.onnx"), options);
        Reset(noiseSeed);
    }

    /// <summary>Same start state as AudioFeatures.reset(): ones for the melspectrogram, embeddings of 4 s of noise.</summary>
    public void Reset(int noiseSeed = 0)
    {
        _raw.Clear();
        _melBuffer.Clear();
        for (var i = 0; i < WindowFrames; i++) _melBuffer.Add(Enumerable.Repeat(1f, MelBins).ToArray());
        var rng = new Random(noiseSeed);
        var noise = new short[16000 * 4];
        for (var i = 0; i < noise.Length; i++) noise[i] = (short)rng.Next(-1000, 1000);
        var spec = Melspectrogram(noise);
        _features.Clear();
        for (var i = 0; i + WindowFrames <= spec.Count; i += 8) _features.Add(Embed(spec, i));
        _predictions = 0;
    }

    /// <summary>Feeds one 80 ms chunk (exactly 1280 samples) and returns the "hey jarvis" score for it.</summary>
    public float Process(ReadOnlySpan<short> chunk)
    {
        if (chunk.Length != ChunkSamples) throw new ArgumentException($"Expected {ChunkSamples} samples.", nameof(chunk));
        foreach (var s in chunk) _raw.Add(s);
        if (_raw.Count > 16000 * 10) _raw.RemoveRange(0, _raw.Count - 16000 * 10);

        // melspectrogram of the new chunk plus 480 samples of context
        var take = Math.Min(_raw.Count, ChunkSamples + ContextSamples);
        _melBuffer.AddRange(Melspectrogram(_raw.GetRange(_raw.Count - take, take).ToArray()));
        if (_melBuffer.Count > MelMaxLen) _melBuffer.RemoveRange(0, _melBuffer.Count - MelMaxLen);

        // one new embedding from the last 76 frames
        if (_melBuffer.Count >= WindowFrames) _features.Add(Embed(_melBuffer, _melBuffer.Count - WindowFrames));
        if (_features.Count > FeatureMaxLen) _features.RemoveRange(0, _features.Count - FeatureMaxLen);

        var input = new DenseTensor<float>([1, FeatureFrames, EmbeddingSize]);
        var start = _features.Count - FeatureFrames;
        for (var f = 0; f < FeatureFrames; f++)
            for (var k = 0; k < EmbeddingSize; k++) input[0, f, k] = _features[start + f][k];
        using var result = _wake.Run([NamedOnnxValue.CreateFromTensor(_wake.InputMetadata.Keys.First(), input)]);
        var score = result.First().AsEnumerable<float>().First();

        // model.py zeroes the first 5 predictions while the buffers fill
        return ++_predictions <= 5 ? 0f : score;
    }

    private List<float[]> Melspectrogram(short[] samples)
    {
        var input = new DenseTensor<float>([1, samples.Length]);
        for (var i = 0; i < samples.Length; i++) input[0, i] = samples[i];
        using var result = _mel.Run([NamedOnnxValue.CreateFromTensor("input", input)]);
        var flat = result.First().AsEnumerable<float>().ToArray(); // [1, 1, frames, 32] squeezed
        var frames = new List<float[]>(flat.Length / MelBins);
        for (var f = 0; f + MelBins <= flat.Length; f += MelBins)
        {
            var row = new float[MelBins];
            for (var k = 0; k < MelBins; k++) row[k] = flat[f + k] / 10f + 2f;
            frames.Add(row);
        }
        return frames;
    }

    private float[] Embed(List<float[]> spec, int start)
    {
        var input = new DenseTensor<float>([1, WindowFrames, MelBins, 1]);
        for (var f = 0; f < WindowFrames; f++)
            for (var k = 0; k < MelBins; k++) input[0, f, k, 0] = spec[start + f][k];
        using var result = _embedding.Run([NamedOnnxValue.CreateFromTensor("input_1", input)]);
        return result.First().AsEnumerable<float>().ToArray();
    }

    public void Dispose()
    {
        _mel.Dispose();
        _embedding.Dispose();
        _wake.Dispose();
    }
}
