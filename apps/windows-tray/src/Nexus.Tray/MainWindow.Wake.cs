using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Windows;
using System.Windows.Threading;
using Nexus.Tray.Services;

namespace Nexus.Tray;

/// <summary>
/// "Jarvis" / "Hey Jarvis" wake word plus the Jarvis voice.
/// Wake: openWakeWord's "hey jarvis" model, run on this PC (WakeWordDetector); it also fires on "Jarvis" alone.
/// It runs only while signed in and pauses while Nexus is listening, thinking or speaking, so its own replies
/// cannot wake it. Wake detection never sends audio anywhere; only the question recorded after a wake (or a
/// mic press) goes to the Nexus server for transcription (ElevenLabs).
/// Voice: ElevenLabs through the server, then Piper (rhasspy/piper 2023.11.14-2) with the community "jarvis"
/// voice installed in %LOCALAPPDATA%\Nexus\voice and checked against pinned hashes, then Windows.
/// </summary>
public partial class MainWindow
{
    private static readonly string NexusDataDir = Services.AppPaths.Data;
    private static readonly string WakeSettingPath = Path.Combine(NexusDataDir, "wake-word.txt");
    private static readonly string VoiceDir = Path.Combine(NexusDataDir, "voice");
    private static readonly string PiperExe = Path.Combine(VoiceDir, "piper", "piper.exe");
    private static readonly string JarvisModel = Path.Combine(VoiceDir, "jarvis.onnx");
    private const string PiperSha256 = "96f3da3811151580073e40bb4dd20eb0fb8115f5f5f76e2fb54282b3edfa5c1f";
    private const string JarvisModelSha256 = "3f6534bd4050931b4c7d16ef777bafa2d90eb1e7baa8af9358623ffe609506da";

    private bool _wakeEnabled = !File.Exists(WakeSettingPath) || File.ReadAllText(WakeSettingPath).Trim() != "off";
    private VoiceInput? _voiceInput;
    private bool _askedByWake;
    private bool _speaking;
    private DispatcherTimer? _wakeTimer;
    private DateTime? _pausedSince;
    private DateTime _lastMicError = DateTime.MinValue;
    private static Task<bool>? _jarvisVoiceCheck;

    // ---------- wake word ----------

    private void StartWakeWord()
    {
        if (_wakeTimer is not null) return;
        // one reconciler instead of start/stop calls scattered through the voice flow
        _wakeTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(500) };
        _wakeTimer.Tick += (_, _) => ReconcileWake();
        _wakeTimer.Start();
        ReconcileWake();
    }

    private void StopWakeWord()
    {
        _wakeTimer?.Stop();
        _wakeTimer = null;
        _voiceInput?.Stop();
    }

    /// <summary>
    /// On every start: if the Jarvis voice or the wake-word models are missing (or don't match their pinned
    /// hashes), download and install them, then switch the wake word on. About 90 MB the first time.
    /// </summary>
    private async Task EnsureVoiceInstalledAsync()
    {
        var missing = await Task.Run(() => VoiceInstaller.Missing());
        if (missing.Count == 0) return;
        CheckedLine.Text = "Installing Jarvis' voice and wake word (about 90 MB, first run only)...";
        try
        {
            using var http = new HttpClient { Timeout = TimeSpan.FromMinutes(15) };
            http.DefaultRequestHeaders.UserAgent.ParseAdd("NexusTray/1.0");
            await Task.Run(() => VoiceInstaller.InstallAsync(http));
        }
        catch (Exception ex) when (ex is HttpRequestException or IOException or InvalidDataException or TaskCanceledException or UnauthorizedAccessException)
        {
            CheckedLine.Text = "Couldn't install Jarvis' voice: " + ex.Message + " Nexus will try again next time it starts.";
            return;
        }
        // pick up the new files: re-check the voice and rebuild the mic stream with the wake model
        _jarvisVoiceCheck = null;
        _voiceInput?.Dispose();
        _voiceInput = null;
        ReconcileWake();
        CheckedLine.Text = "Jarvis is ready. Say \"Jarvis\" or \"Hey Jarvis\".";
        Notify?.Invoke("Jarvis is ready", "Say \"Jarvis\" or \"Hey Jarvis\" to ask a question.");
    }

    /// <summary>The shared mic stream, with the wake model when it is installed.</summary>
    private VoiceInput Voice()
    {
        if (_voiceInput is not null) return _voiceInput;
        WakeWordDetector? detector = null;
        try { if (WakeWordDetector.ModelsInstalled()) detector = new WakeWordDetector(); }
        catch (Exception ex) when (ex is Microsoft.ML.OnnxRuntime.OnnxRuntimeException or DllNotFoundException or TypeInitializationException)
        {
            CheckedLine.Text = "The wake-word model couldn't load: " + ex.Message;
        }
        _voiceInput = new VoiceInput(detector);
        _voiceInput.Woke += () => Dispatcher.BeginInvoke(() => _ = OnWakeAsync());
        _voiceInput.Clapped += () => Dispatcher.BeginInvoke(() => _ = OnDoubleClapAsync());
        return _voiceInput;
    }

    private void ReconcileWake()
    {
        if (!_wakeEnabled || _api is null)
        {
            if (!_listening) _voiceInput?.Stop(); // the mic is only open while the wake word is on
            return;
        }
        try
        {
            var voice = Voice();
            if (!voice.WakeAvailable) return;
            var paused = _listening || _thinking || _speaking;
            if (paused != voice.Paused)
                VoiceInput.Log(paused ? $"wake paused (listening={_listening}, thinking={_thinking}, speaking={_speaking})" : "wake resumed");
            voice.Paused = paused;
            if (!paused) _pausedSince = null;
            else if ((_pausedSince ??= DateTime.UtcNow) < DateTime.UtcNow.AddSeconds(-20))
            {
                VoiceInput.Log($"still paused (listening={_listening}, thinking={_thinking}, speaking={_speaking}, player={_voicePlayer is not null})");
                _pausedSince = DateTime.UtcNow;
            }
            // a mic that stopped delivering audio without saying so: reopen it
            if (voice.Running && DateTime.UtcNow - voice.LastAudioUtc > TimeSpan.FromSeconds(5))
            {
                VoiceInput.Log("no audio for 5 s, reopening the mic");
                voice.Stop();
            }
            voice.Start();
        }
        catch (Exception ex) when (ex is NAudio.MmException or InvalidOperationException)
        {
            // no microphone right now (unplugged, headset switching): the next tick tries again, logged once a minute
            if (DateTime.UtcNow - _lastMicError > TimeSpan.FromMinutes(1))
            {
                _lastMicError = DateTime.UtcNow;
                VoiceInput.Log("mic error, retrying: " + ex.GetType().Name + ": " + ex.Message);
                CheckedLine.Text = "The \"Jarvis\" wake word can't use the microphone right now: " + ex.Message;
            }
            _voiceInput?.Stop();
        }
    }

    private async Task OnWakeAsync()
    {
        if (_listening || _thinking || _api is null) return;
        if (_voiceInput is not null) _voiceInput.Paused = true;
        CheckedLine.Text = "Yes, sir?";
        try
        {
            // "Jarvis, clip that" in one breath: if the owner keeps talking right after the wake word, that is the
            // question, with no "Yes, sir?" in between; a second of silence means they wait for the reply
            byte[]? said = null;
            try { said = await Voice().RecordQuestionAsync(CancellationToken.None, noSpeechSeconds: 1); }
            catch (Exception ex) when (ex is NAudio.MmException or InvalidOperationException) { }
            if (said is null) await PlayAndWaitAsync(await AckClipAsync());
            _askedByWake = true;
            await ToggleListeningAsync(recorded: said); // SendChatAsync takes the flag when a question was heard
        }
        catch (Exception ex) { VoiceInput.Log("wake flow error: " + ex); }
        finally { _askedByWake = false; }
    }

    /// <summary>
    /// Two claps, then "Wake up, daddy's home": Jarvis greets the owner and listens. Anything else said after the
    /// claps is dropped, so a clap in a song or a game never asks Jarvis something.
    /// </summary>
    private async Task OnDoubleClapAsync()
    {
        if (_listening || _thinking || _speaking || _api is null) return;
        _listening = true;
        CheckedLine.Text = "Listening...";
        string? heard = null;
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(12));
            heard = await ListenAndTranscribeAsync(cts.Token, noSpeechSeconds: 4);
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or OperationCanceledException or NAudio.MmException or InvalidOperationException)
        {
            VoiceInput.Log("clap listen failed: " + ex.GetType().Name);
        }
        finally { _listening = false; }
        VoiceInput.Log("after the claps: " + (heard ?? "nothing"));
        if (heard is not null && VoiceShortcuts.Match(heard) == VoiceShortcuts.Kind.DaddysHome) await HandleShortcutAsync(heard);
        else CheckedLine.Text = "";
    }

    /// <summary>Phrases answered on this PC (VoiceShortcuts). True when it was one of them.</summary>
    private async Task<bool> HandleShortcutAsync(string heard)
    {
        switch (VoiceShortcuts.Match(heard))
        {
            case VoiceShortcuts.Kind.Clip:
                var (ok, message) = AppLauncher.ClipNvidia(); // first: the clip ends at this moment
                VoiceInput.Log("nvidia clip: " + message);
                CheckedLine.Text = message;
                await SpeakAsync(ok ? "Clipped, sir." : "I can't, sir. The NVIDIA overlay isn't running.");
                return true;
            case VoiceShortcuts.Kind.YouUp:
                CheckedLine.Text = VoiceShortcuts.YouUpReply;
                await SpeakAsync(VoiceShortcuts.YouUpReply);
                return true;
            case VoiceShortcuts.Kind.DaddysHome:
                CheckedLine.Text = VoiceShortcuts.DaddysHomeReply;
                await SpeakThenListenAsync(VoiceShortcuts.DaddysHomeReply); // greets, then listens like after a wake
                return true;
            default:
                return false;
        }
    }

    /// <summary>Records the question on the shared mic and has the server transcribe it. Null when nothing usable was said.</summary>
    private async Task<string?> ListenAndTranscribeAsync(CancellationToken ct, int noSpeechSeconds = 6, byte[]? recorded = null)
    {
        if (_api is null) throw new InvalidOperationException("Not signed in.");
        var wav = recorded ?? await Voice().RecordQuestionAsync(ct, noSpeechSeconds);
        if (wav is null) return null;
        CheckedLine.Text = "Thinking...";
        var text = await _api.TranscribeAsync(wav, ct);
        return text.Length > 0 ? text : null;
    }

    private UIElement WakeButton() =>
        ToolIcon(_wakeEnabled ? "ear" : "ear-off", _wakeEnabled ? "Wake word on: say \"Jarvis\"" : "Wake word off", () =>
        {
            _wakeEnabled = !_wakeEnabled;
            try { Directory.CreateDirectory(NexusDataDir); File.WriteAllText(WakeSettingPath, _wakeEnabled ? "on" : "off"); } catch (IOException) { }
            ReconcileWake();
            CheckedLine.Text = !_wakeEnabled
                ? "Wake word off. Use the mic button or Ctrl+Shift+Space."
                : _voiceInput?.WakeAvailable == false
                    ? "The wake-word model isn't installed. Run apps/windows-tray/scripts/install-jarvis-voice.ps1."
                    : "Say \"Jarvis\" or \"Hey Jarvis\" to ask. Listening for the wake word happens on this PC.";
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
            var audio = await _api.SpeakAsync(TrimForSpeech(text));
            var path = Path.Combine(Path.GetTempPath(), $"nexus-jarvis-{Guid.NewGuid():N}{(NexusApiClient.IsWav(audio) ? ".wav" : ".mp3")}");
            await File.WriteAllBytesAsync(path, audio);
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
        // v2: the faster, synthetic-coloured voice; an older plain clip is not reused
        var cached = Path.Combine(VoiceDir, "cache", "ack-elevenlabs-v2.wav");
        if (File.Exists(cached)) return cached;
        var fresh = await ElevenLabsClipAsync("Yes, sir?");
        if (fresh is not null && fresh.EndsWith(".wav", StringComparison.OrdinalIgnoreCase))
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(cached)!);
                File.Move(fresh, cached, overwrite: true);
                return cached;
            }
            catch (IOException) { return fresh; }
        }
        if (fresh is not null) return fresh; // a plain MP3 from an older server: played, not kept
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
        var started = DateTime.UtcNow;
        var wasPlaying = false;
        var watchdog = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(500) };
        void Finish(string why)
        {
            Dispatcher.BeginInvoke(() =>
            {
                if (done.Task.IsCompleted) return;
                watchdog.Stop();
                VoiceInput.Log("speaking ended: " + why);
                if (ReferenceEquals(_voicePlayer, player)) { _voicePlayer = null; _speaking = false; }
                player.Dispose();
                if (wavPath.StartsWith(Path.GetTempPath(), StringComparison.OrdinalIgnoreCase)) try { File.Delete(wavPath); } catch (IOException) { }
                done.TrySetResult();
            });
        }
        player.MediaEnded += (_, _) => Finish("finished");
        player.MediaFailed += (_, e) => Finish("failed: " + e.ErrorMessage);
        // don't rely on MediaEnded alone: if playback stops without it, the wake word would stay paused forever
        watchdog.Tick += (_, _) =>
        {
            if (DateTime.UtcNow - started > TimeSpan.FromSeconds(90)) { Finish("timed out"); return; }
            if (!ReferenceEquals(_voicePlayer, player)) { Finish("replaced"); return; }
            try
            {
                var session = player.PlaybackSession;
                if (session.PlaybackState == Windows.Media.Playback.MediaPlaybackState.Playing) wasPlaying = true;
                else if (wasPlaying && session.PlaybackState is Windows.Media.Playback.MediaPlaybackState.Paused or Windows.Media.Playback.MediaPlaybackState.None)
                    Finish("stopped without an end event");
                else if (session.NaturalDuration > TimeSpan.Zero && session.Position >= session.NaturalDuration)
                    Finish("reached the end");
            }
            catch (Exception ex) { Finish("player error: " + ex.Message); }
        };
        _voicePlayer = player;
        VoiceInput.Log("speaking started");
        player.Play();
        watchdog.Start();
        return done.Task;
    }

    /// <summary>
    /// After Jarvis answers out loud, he keeps listening for a few seconds so the owner can reply or ask
    /// a follow-up without saying "Jarvis" again. Silence ends the conversation; the wake word takes over.
    /// </summary>
    private async Task SpeakThenListenAsync(string reply)
    {
        try
        {
            var played = await SpeakAsync(reply);
            VoiceInput.Log($"answer spoken={played}, listening={_listening}, thinking={_thinking}");
            if (!played || _listening || _thinking || _api is null) return;
            _askedByWake = true;
            await ToggleListeningAsync(followUp: true);
        }
        catch (Exception ex) { VoiceInput.Log("follow-up error: " + ex); }
        finally { _askedByWake = false; }
    }
}
