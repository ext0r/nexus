using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Windows;
using System.Windows.Threading;
using Nexus.Tray.Services;
using Recognition = System.Speech.Recognition;

namespace Nexus.Tray;

/// <summary>
/// "Jarvis" / "Hey Jarvis" wake word plus the Jarvis voice.
/// Wake: Windows' offline recognizer with a two-phrase grammar beside a dictation grammar, so ordinary
/// speech lands on dictation instead of being forced onto the wake phrase. It runs only while signed in
/// and pauses while Nexus is listening, thinking or speaking, so its own replies cannot wake it.
/// Voice: Piper (rhasspy/piper 2023.11.14-2) with the community "jarvis" medium voice (huggingface.co/jgkawell/jarvis),
/// installed outside the repo in %LOCALAPPDATA%\Nexus\voice and checked against pinned hashes before it runs.
/// Audio never leaves this PC.
/// </summary>
public partial class MainWindow
{
    private static readonly string NexusDataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Nexus");
    private static readonly string WakeSettingPath = Path.Combine(NexusDataDir, "wake-word.txt");
    private static readonly string VoiceDir = Path.Combine(NexusDataDir, "voice");
    private static readonly string PiperExe = Path.Combine(VoiceDir, "piper", "piper.exe");
    private static readonly string JarvisModel = Path.Combine(VoiceDir, "jarvis.onnx");
    private const string PiperSha256 = "96f3da3811151580073e40bb4dd20eb0fb8115f5f5f76e2fb54282b3edfa5c1f";
    private const string JarvisModelSha256 = "3f6534bd4050931b4c7d16ef777bafa2d90eb1e7baa8af9358623ffe609506da";
    private const float WakeConfidence = 0.6f;

    private bool _wakeEnabled = !File.Exists(WakeSettingPath) || File.ReadAllText(WakeSettingPath).Trim() != "off";
    private Recognition.SpeechRecognitionEngine? _wakeEngine;
    private bool _wakeRunning;
    private bool _askedByWake;
    private bool _speaking;
    private DispatcherTimer? _wakeTimer;
    private static Task<bool>? _jarvisVoiceCheck;

    // ---------- wake word ----------

    private void StartWakeWord()
    {
        if (_wakeTimer is not null) return;
        // one reconciler instead of start/stop calls scattered through the voice flow
        _wakeTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
        _wakeTimer.Tick += (_, _) => ReconcileWake();
        _wakeTimer.Start();
        ReconcileWake();
    }

    private void StopWakeWord()
    {
        _wakeTimer?.Stop();
        _wakeTimer = null;
        if (_wakeRunning) _wakeEngine?.RecognizeAsyncCancel();
    }

    private void ReconcileWake()
    {
        var shouldListen = _wakeEnabled && _api is not null && !_listening && !_thinking && !_speaking;
        try
        {
            if (shouldListen && !_wakeRunning)
            {
                _wakeEngine ??= CreateWakeEngine();
                _wakeEngine.RecognizeAsync(Recognition.RecognizeMode.Multiple);
                _wakeRunning = true;
            }
            else if (!shouldListen && _wakeRunning)
            {
                _wakeEngine?.RecognizeAsyncCancel();
            }
        }
        catch (Exception ex) when (ex is InvalidOperationException or PlatformNotSupportedException or ArgumentException)
        {
            // no microphone or recognizer: give up quietly until the next sign-in
            _wakeEnabled = false;
            StopWakeWord();
            CheckedLine.Text = "The \"Jarvis\" wake word isn't available here: " + ex.Message;
        }
    }

    private Recognition.SpeechRecognitionEngine CreateWakeEngine()
    {
        var engine = BuildWakeEngine();
        engine.SetInputToDefaultAudioDevice();
        engine.SpeechRecognized += (_, e) =>
        {
            if (IsWake(e.Result)) Dispatcher.BeginInvoke(() => _ = OnWakeAsync());
        };
        engine.RecognizeCompleted += (_, _) => Dispatcher.BeginInvoke(() => _wakeRunning = false);
        return engine;
    }

    /// <summary>The recognizer without its audio input, so tests can feed it WAV files.</summary>
    internal static Recognition.SpeechRecognitionEngine BuildWakeEngine()
    {
        var info = Recognition.SpeechRecognitionEngine.InstalledRecognizers().FirstOrDefault()
            ?? throw new InvalidOperationException("no speech recognizer is installed in Windows.");
        var engine = new Recognition.SpeechRecognitionEngine(info);
        var phrases = new Recognition.GrammarBuilder(new Recognition.Choices("jarvis", "hey jarvis")) { Culture = info.Culture };
        engine.LoadGrammar(new Recognition.Grammar(phrases) { Name = "wake" });
        engine.LoadGrammar(new Recognition.DictationGrammar { Name = "other speech" }); // catch-all, never acted on
        return engine;
    }

    internal static bool IsWake(Recognition.RecognitionResult? result) =>
        result?.Grammar?.Name == "wake" && result.Confidence >= WakeConfidence;

    private async Task OnWakeAsync()
    {
        if (_listening || _thinking || _api is null) return;
        _wakeEngine?.RecognizeAsyncCancel();
        CheckedLine.Text = "Yes, sir?";
        await PlayAndWaitAsync(await AckClipAsync());
        _askedByWake = true;
        await ToggleListeningAsync(); // SendChatAsync takes the flag when a question was heard
        _askedByWake = false;
    }

    private UIElement WakeButton() =>
        ToolIcon(_wakeEnabled ? "ear" : "ear-off", _wakeEnabled ? "Wake word on: say \"Jarvis\"" : "Wake word off", () =>
        {
            _wakeEnabled = !_wakeEnabled;
            try { Directory.CreateDirectory(NexusDataDir); File.WriteAllText(WakeSettingPath, _wakeEnabled ? "on" : "off"); } catch (IOException) { }
            ReconcileWake();
            CheckedLine.Text = _wakeEnabled
                ? "Say \"Jarvis\" or \"Hey Jarvis\" to ask. The mic stays on this PC."
                : "Wake word off. Use the mic button or Ctrl+Shift+Space.";
            RenderView();
        });

    // ---------- the Jarvis voice ----------

    private const int MaxSpokenChars = 700; // the server's cap: ElevenLabs bills per character

    /// <summary>The ElevenLabs Jarvis voice through the Nexus server; null when it can't be reached (then Piper speaks).</summary>
    private async Task<string?> ElevenLabsClipAsync(string text)
    {
        if (_api is null) return null;
        try
        {
            var mp3 = await _api.SpeakAsync(TrimForSpeech(text));
            var path = Path.Combine(Path.GetTempPath(), $"nexus-jarvis-{Guid.NewGuid():N}.mp3");
            await File.WriteAllBytesAsync(path, mp3);
            return path;
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or IOException)
        {
            return null;
        }
    }

    /// <summary>Cuts long answers at a sentence end so the spoken part stays under the server's cap.</summary>
    internal static string TrimForSpeech(string text)
    {
        if (text.Length <= MaxSpokenChars) return text;
        const string tail = " The rest is on screen, sir.";
        var cut = text[..(MaxSpokenChars - tail.Length)];
        var end = cut.LastIndexOfAny(['.', '!', '?']);
        return (end > 200 ? cut[..(end + 1)] : cut.TrimEnd() + "...") + tail;
    }

    /// <summary>"Yes, sir?" rendered once in the ElevenLabs voice and kept, so waking up has no delay; Piper if offline.</summary>
    private async Task<string?> AckClipAsync()
    {
        var cached = Path.Combine(VoiceDir, "cache", "ack-elevenlabs.mp3");
        if (File.Exists(cached)) return cached;
        var fresh = await ElevenLabsClipAsync("Yes, sir?");
        if (fresh is not null)
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(cached)!);
                File.Move(fresh, cached, overwrite: true);
                return cached;
            }
            catch (IOException) { return fresh; }
        }
        return await JarvisClipAsync("Yes, sir?", "ack");
    }

    /// <summary>True when Piper and the Jarvis voice are installed and match the pinned hashes. Checked once per run.</summary>
    internal static Task<bool> JarvisVoiceReadyAsync() => _jarvisVoiceCheck ??= Task.Run(() =>
    {
        static string Sha(string path) { using var f = File.OpenRead(path); return Convert.ToHexStringLower(SHA256.HashData(f)); }
        try
        {
            return File.Exists(PiperExe) && File.Exists(JarvisModel) && File.Exists(JarvisModel + ".json")
                && Sha(PiperExe) == PiperSha256 && Sha(JarvisModel) == JarvisModelSha256;
        }
        catch (IOException) { return false; }
    });

    /// <summary>Renders text in the Jarvis voice to a WAV. A cache name keeps the file for reuse (the "Yes, sir?" reply).</summary>
    internal static async Task<string?> JarvisClipAsync(string text, string? cacheName = null)
    {
        if (!await JarvisVoiceReadyAsync()) return null;
        var cacheDir = Path.Combine(VoiceDir, "cache");
        var output = cacheName is null
            ? Path.Combine(Path.GetTempPath(), $"nexus-jarvis-{Guid.NewGuid():N}.wav")
            : Path.Combine(cacheDir, cacheName + ".wav");
        if (cacheName is not null && File.Exists(output)) return output;
        Directory.CreateDirectory(cacheDir);

        var start = new ProcessStartInfo(PiperExe)
        {
            WorkingDirectory = Path.GetDirectoryName(PiperExe)!,
            RedirectStandardInput = true,
            RedirectStandardError = true,
            RedirectStandardOutput = true,
            UseShellExecute = false,
            CreateNoWindow = true
        };
        start.ArgumentList.Add("--model");
        start.ArgumentList.Add(JarvisModel);
        start.ArgumentList.Add("--output_file");
        start.ArgumentList.Add(output);
        try
        {
            using var piper = Process.Start(start)!;
            _ = piper.StandardError.ReadToEndAsync(); // drain logs so the pipe never blocks
            _ = piper.StandardOutput.ReadToEndAsync();
            await piper.StandardInput.WriteLineAsync(text.Replace('\n', ' '));
            piper.StandardInput.Close();
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
            await piper.WaitForExitAsync(timeout.Token);
            return piper.ExitCode == 0 && File.Exists(output) && new FileInfo(output).Length > 44 ? output : null;
        }
        catch (Exception ex) when (ex is System.ComponentModel.Win32Exception or OperationCanceledException or IOException)
        {
            return null;
        }
    }

    /// <summary>Plays a WAV and completes when it ends. Temp files are deleted afterwards, cached ones kept.</summary>
    private Task PlayAndWaitAsync(string? wavPath)
    {
        if (wavPath is null) return Task.CompletedTask;
        var done = new TaskCompletionSource();
        StopSpeaking();
        _speaking = true;
        var player = new Windows.Media.Playback.MediaPlayer { Source = Windows.Media.Core.MediaSource.CreateFromUri(new Uri(wavPath)) };
        void Finish()
        {
            Dispatcher.BeginInvoke(() =>
            {
                if (ReferenceEquals(_voicePlayer, player)) { _voicePlayer = null; _speaking = false; }
                player.Dispose();
                if (wavPath.StartsWith(Path.GetTempPath(), StringComparison.OrdinalIgnoreCase)) try { File.Delete(wavPath); } catch (IOException) { }
                done.TrySetResult();
            });
        }
        player.MediaEnded += (_, _) => Finish();
        player.MediaFailed += (_, _) => Finish();
        _voicePlayer = player;
        player.Play();
        return done.Task;
    }
}
