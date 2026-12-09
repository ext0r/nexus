using System.IO;
using NAudio.Wave;

namespace Nexus.Tray.Services;

/// <summary>
/// One 16 kHz mono microphone stream for Jarvis. Idle: each 80 ms goes to the local wake-word model.
/// Recording: the question is kept until about a second of silence (10 s at most) and returned as WAV.
/// Paused: audio is dropped (while Jarvis thinks or speaks, so his own voice can't wake him).
/// Only a recorded question ever leaves the PC, and only after a wake, a double clap or a mic press.
/// </summary>
public sealed class VoiceInput : IDisposable
{
    public const float WakeThreshold = 0.5f;
    private const int Rate = 16000;
    private static readonly TimeSpan WakeCooldown = TimeSpan.FromSeconds(2);

    private readonly WakeWordDetector? _detector;
    private readonly object _gate = new();
    private readonly List<short> _pending = [];
    private WaveIn? _mic;
    private QuestionRecorder? _recorder;
    private DateTime _lastWake = DateTime.MinValue;
    private long _lastAudioTicks;

    /// <summary>When the mic last delivered audio; a stream that goes quiet is reopened by the owner.</summary>
    public DateTime LastAudioUtc => new(Interlocked.Read(ref _lastAudioTicks), DateTimeKind.Utc);
    public bool Running => _mic is not null;

    /// <summary>Raised on a background thread when "hey jarvis" / "jarvis" is heard.</summary>
    public event Action? Woke;

    /// <summary>Raised on a background thread on two claps in a row (while idle, like the wake word).</summary>
    public event Action? Clapped;
    private readonly ClapDetector _claps = new();

    public bool Paused { get; set; }
    public bool WakeAvailable => _detector is not null;

    public VoiceInput(WakeWordDetector? detector) => _detector = detector;

    /// <summary>What the voice pipeline did, for diagnosing "Jarvis didn't hear me": %LOCALAPPDATA%/Nexus/voice.log.</summary>
    public static readonly string LogPath = Path.Combine(Services.AppPaths.Data, "voice.log");

    private static readonly object LogGate = new();

    internal static void Log(string line)
    {
        lock (LogGate)
        try
        {
            var info = new FileInfo(LogPath);
            if (info.Exists && info.Length > 512_000) File.Delete(LogPath); // keep it small
            File.AppendAllText(LogPath, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss.fff} {line}{Environment.NewLine}");
        }
        catch (IOException) { }
    }

    public void Start()
    {
        if (_mic is not null) return;
        var mic = new WaveIn { WaveFormat = new WaveFormat(Rate, 16, 1), BufferMilliseconds = 80, NumberOfBuffers = 4 };
        mic.DataAvailable += OnAudio;
        mic.RecordingStopped += (_, e) =>
        {
            // the recording thread ended on its own (device unplugged, driver error): reopen on the next check
            if (!ReferenceEquals(_mic, mic)) return;
            Log("mic stopped" + (e.Exception is null ? "" : ": " + e.Exception.Message));
            _mic = null;
            mic.Dispose();
            QuestionRecorder? recorder;
            lock (_gate) recorder = _recorder;
            recorder?.Finish(cancelled: true);
        };
        _mic = mic;
        Interlocked.Exchange(ref _lastAudioTicks, DateTime.UtcNow.Ticks);
        mic.StartRecording();
        Log("mic open, wake word " + (_detector is null ? "not installed" : "listening"));
    }

    public void Stop()
    {
        var mic = _mic;
        _mic = null;
        mic?.StopRecording();
        mic?.Dispose();
    }

    /// <summary>Records one spoken question from the shared stream. Null when nobody spoke.</summary>
    public Task<byte[]?> RecordQuestionAsync(CancellationToken ct, int noSpeechSeconds = 6)
    {
        Start();
        var recorder = new QuestionRecorder(noSpeechSeconds);
        lock (_gate) _recorder = recorder;
        Log("recording the question");
        ct.Register(() => recorder.Finish(cancelled: true));
        // wall-clock limit too: if the mic delivers nothing, the recorder still ends
        var limit = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        limit.Token.Register(() => recorder.Finish(cancelled: true));
        _ = recorder.Done.ContinueWith(t => { limit.Dispose(); Log(t.Result is null ? "question: nothing heard" : $"question: {t.Result.Length / 32000.0:F1} s recorded"); }, TaskScheduler.Default);
        return recorder.Done.ContinueWith(t =>
        {
            lock (_gate) if (ReferenceEquals(_recorder, recorder)) _recorder = null;
            return t.Result;
        }, TaskScheduler.Default);
    }

    private void OnAudio(object? sender, WaveInEventArgs e)
    {
        // never let an exception reach NAudio: it would end the recording thread silently
        try { HandleAudio(e); }
        catch (Exception ex) { Log("audio handler error: " + ex.GetType().Name + ": " + ex.Message); }
    }

    private void HandleAudio(WaveInEventArgs e)
    {
        Interlocked.Exchange(ref _lastAudioTicks, DateTime.UtcNow.Ticks);
        var samples = new short[e.BytesRecorded / 2];
        Buffer.BlockCopy(e.Buffer, 0, samples, 0, samples.Length * 2);

        QuestionRecorder? recorder;
        lock (_gate) recorder = _recorder;
        if (recorder is not null) { recorder.Add(samples); return; }
        if (Paused) { _pending.Clear(); return; }
        if (_claps.Add(samples)) { Log("double clap"); _pending.Clear(); Clapped?.Invoke(); return; }
        if (_detector is null) { _pending.Clear(); return; }

        _pending.AddRange(samples);
        while (_pending.Count >= WakeWordDetector.ChunkSamples)
        {
            var chunk = _pending.GetRange(0, WakeWordDetector.ChunkSamples).ToArray();
            _pending.RemoveRange(0, WakeWordDetector.ChunkSamples);
            float score;
            try { score = _detector.Process(chunk); }
            catch (Exception ex) when (ex is Microsoft.ML.OnnxRuntime.OnnxRuntimeException or ArgumentException) { continue; }
            if (score >= 0.2f) Log($"wake score {score:F2}");
            if (score >= WakeThreshold && DateTime.UtcNow - _lastWake > WakeCooldown)
            {
                Log("woke");
                _lastWake = DateTime.UtcNow;
                _pending.Clear();
                _detector.Reset(); // the tail of "jarvis" must not fire twice
                Woke?.Invoke();
                return;
            }
        }
    }

    public void Dispose()
    {
        Stop();
        _detector?.Dispose();
    }

    /// <summary>Keeps audio until the speaker has been quiet for ~1 s after speaking.</summary>
    internal sealed class QuestionRecorder(int noSpeechSeconds = 6)
    {
        private const int MaxSeconds = 10;
        private const double SilenceSeconds = 1.0;
        private readonly List<short> _audio = [];
        private readonly TaskCompletionSource<byte[]?> _done = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private const double MinSpeechSeconds = 0.3; // claps, a door or a cough are shorter; "clip that" is not
        private double _noiseFloor = -1, _quietFor, _elapsed, _voiced;
        private bool _heardSpeech;

        public Task<byte[]?> Done => _done.Task;

        public void Add(short[] samples)
        {
            if (_done.Task.IsCompleted) return;
            _audio.AddRange(samples);
            var seconds = samples.Length / (double)Rate;
            _elapsed += seconds;

            var rms = Math.Sqrt(samples.Select(s => (double)s * s).DefaultIfEmpty(0).Average());
            // the room's background level: follows quiet moments down at once, drifts up slowly
            _noiseFloor = _noiseFloor < 0 || rms < _noiseFloor ? rms : _noiseFloor * 1.01;
            var speaking = rms > Math.Max(500, _noiseFloor * 3);

            if (speaking) { _heardSpeech = true; _quietFor = 0; _voiced += seconds; }
            else if (_heardSpeech) _quietFor += seconds;

            if (_heardSpeech && _quietFor >= SilenceSeconds) Finish(cancelled: _voiced < MinSpeechSeconds);
            else if (!_heardSpeech && _elapsed >= noSpeechSeconds) Finish(cancelled: true);
            else if (_elapsed >= MaxSeconds) Finish(cancelled: _voiced < MinSpeechSeconds);
        }

        public void Finish(bool cancelled) => _done.TrySetResult(cancelled ? null : Wav(_audio));

        internal static byte[] Wav(List<short> samples)
        {
            using var ms = new MemoryStream();
            using (var w = new WaveFileWriter(ms, new WaveFormat(Rate, 16, 1)))
            {
                var bytes = new byte[samples.Count * 2];
                Buffer.BlockCopy(samples.ToArray(), 0, bytes, 0, bytes.Length);
                w.Write(bytes, 0, bytes.Length);
            }
            return ms.ToArray();
        }
    }
}
