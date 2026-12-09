using System.IO;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using Nexus.Tray.Services;
using WinSpeech = Windows.Media.SpeechRecognition;
using WinTts = Windows.Media.SpeechSynthesis;

namespace Nexus.Tray;

/// <summary>
/// Voice for Ask Nexus: Windows' own speech recognition (the Win+H engine) turns speech into the question,
/// and Windows' voice reads the answer when spoken replies are on. Audio never goes to the Nexus server.
/// </summary>
public partial class MainWindow
{
    private static readonly string VoiceSettingPath = Path.Combine(Services.AppPaths.Data, "voice-replies.txt");
    private bool _speakReplies = File.Exists(VoiceSettingPath) && File.ReadAllText(VoiceSettingPath).Trim() == "on";
    private bool _listening;
    private bool _askedByVoice;
    private Windows.Foundation.IAsyncOperation<WinSpeech.SpeechRecognitionResult>? _listen;
    private Windows.Media.Playback.MediaPlayer? _voicePlayer;

    private const int PrivacyNotAccepted = unchecked((int)0x80045509);

    private UIElement VoiceButtons()
    {
        var panel = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 8, 0), VerticalAlignment = VerticalAlignment.Center };
        var mic = ToolIcon(_listening ? "mic-off" : "mic", _listening ? "Stop listening" : "Ask by voice", () => _ = ToggleListeningAsync());
        if (_listening) mic.Background = Res("AccentSoft");
        mic.IsEnabled = _listening || !_thinking; // one question at a time
        panel.Children.Add(WakeButton());
        panel.Children.Add(mic);
        panel.Children.Add(ToolIcon(_speakReplies ? "volume-2" : "volume-x", _speakReplies ? "Spoken replies on" : "Spoken replies off", () =>
        {
            _speakReplies = !_speakReplies;
            if (!_speakReplies) StopSpeaking();
            try { Directory.CreateDirectory(Path.GetDirectoryName(VoiceSettingPath)!); File.WriteAllText(VoiceSettingPath, _speakReplies ? "on" : "off"); } catch (IOException) { }
            CheckedLine.Text = _speakReplies ? "Answers to spoken questions will be read aloud." : "Answers stay on screen only.";
            RenderView();
        }));
        return panel;
    }

    private System.Speech.Recognition.SpeechRecognitionEngine? _offlineEngine;
    private bool _offlineHintShown;
    private CancellationTokenSource? _questionCts;

    private async Task ToggleListeningAsync(bool followUp = false, byte[]? recorded = null)
    {
        if (_listening) { _questionCts?.Cancel(); _listen?.Cancel(); _offlineEngine?.RecognizeAsyncCancel(); return; }
        if (_thinking) { CheckedLine.Text = "Nexus is still answering; ask again in a moment."; return; }
        StopSpeaking();
        _listening = true;
        VoiceInput.Log(followUp ? "listening for a follow-up" : "listening");
        CheckedLine.Text = followUp ? "Listening for your reply..." : "Listening... ask your question.";
        if (NavAsk.IsChecked == true) RenderView();
        string? heard = null;
        var failed = false;
        _questionCts = new CancellationTokenSource();
        var transcribed = false;
        try
        {
        try
        {
            // first choice: record on the shared mic and let the server transcribe (handles accents and Spanish)
            heard = await ListenAndTranscribeAsync(_questionCts.Token, followUp ? 8 : 6, recorded);
            transcribed = true;
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or NAudio.MmException or InvalidOperationException
                                   || (ex is TaskCanceledException && !_questionCts.IsCancellationRequested))
        {
            // server or mic path unavailable: Windows' own recognizer below
            VoiceInput.Log("transcription path failed, using Windows dictation: " + ex.GetType().Name + ": " + ex.Message);
        }
        catch (OperationCanceledException) { transcribed = true; failed = true; CheckedLine.Text = ""; }
        if (!transcribed && followUp) { transcribed = true; failed = true; } // a follow-up never falls back to Windows dictation
        if (!transcribed)
        try
        {
            heard = await ListenOnlineAsync();
        }
        catch (Exception ex) when (ex.HResult == PrivacyNotAccepted)
        {
            // Windows' online recognizer is switched off on this PC: use the offline one instead
            try
            {
                heard = await ListenOfflineAsync();
                if (!_offlineHintShown && heard is not null)
                {
                    _offlineHintShown = true;
                    CheckedLine.Text = "Using offline recognition. Turning on Online speech recognition in Windows Settings makes it more accurate.";
                }
            }
            catch (Exception offline) when (offline is InvalidOperationException or PlatformNotSupportedException or ArgumentException)
            {
                failed = true;
                CheckedLine.Text = "Voice input isn't available: " + offline.Message;
            }
        }
        catch (OperationCanceledException) { failed = true; CheckedLine.Text = ""; }
        catch (Exception ex) when (ex is InvalidOperationException or UnauthorizedAccessException or System.Runtime.InteropServices.COMException)
        {
            failed = true;
            CheckedLine.Text = ex is UnauthorizedAccessException
                ? "Nexus can't use the microphone. Allow desktop apps to use it in Windows Settings > Privacy & security > Microphone."
                : "Voice input isn't available here: " + ex.Message;
        }
        }
        finally
        {
            // must run on every path: a skipped reset left the app "listening" forever after a transcribed question
            _listen = null;
            _listening = false;
            _questionCts?.Dispose();
            _questionCts = null;
        }
        VoiceInput.Log(heard is null ? "heard nothing" : "heard: " + heard);
        if (heard is null)
        {
            if (followUp) CheckedLine.Text = "Say \"Jarvis\" when you need me.";
            else if (!failed) CheckedLine.Text = "Didn't catch that. Press the mic and try again.";
            if (NavAsk.IsChecked == true) RenderView();
            return;
        }
        if (await HandleShortcutAsync(heard)) return;
        _askedByVoice = true;
        NavAsk.IsChecked = true;
        await SendChatAsync(heard);
    }

    /// <summary>The Win+H engine: accurate, needs Windows' "Online speech recognition" setting.</summary>
    private async Task<string?> ListenOnlineAsync()
    {
        using var recognizer = new WinSpeech.SpeechRecognizer();
        recognizer.Timeouts.InitialSilenceTimeout = TimeSpan.FromSeconds(6);
        recognizer.Timeouts.EndSilenceTimeout = TimeSpan.FromSeconds(1.2);
        var compiled = await recognizer.CompileConstraintsAsync();
        if (compiled.Status != WinSpeech.SpeechRecognitionResultStatus.Success)
            throw new InvalidOperationException("Speech recognition is not available: " + compiled.Status);
        _listen = recognizer.RecognizeAsync();
        var result = await _listen;
        return result.Status == WinSpeech.SpeechRecognitionResultStatus.Success && result.Text.Trim().Length > 0 ? result.Text.Trim() : null;
    }

    /// <summary>The offline Windows recognizer (SAPI dictation): works with no setting, less accurate.</summary>
    private async Task<string?> ListenOfflineAsync()
    {
        _offlineEngine ??= CreateOfflineEngine();
        var done = new TaskCompletionSource<string?>();
        void Completed(object? _, System.Speech.Recognition.RecognizeCompletedEventArgs e) =>
            done.TrySetResult(e.Cancelled || e.Error is not null || e.Result is null || e.Result.Text.Trim().Length == 0 ? null : e.Result.Text.Trim());
        _offlineEngine.RecognizeCompleted += Completed;
        try
        {
            _offlineEngine.RecognizeAsync(System.Speech.Recognition.RecognizeMode.Single);
            return await done.Task;
        }
        finally { _offlineEngine.RecognizeCompleted -= Completed; }
    }

    private static System.Speech.Recognition.SpeechRecognitionEngine CreateOfflineEngine()
    {
        var info = System.Speech.Recognition.SpeechRecognitionEngine.InstalledRecognizers().FirstOrDefault()
            ?? throw new InvalidOperationException("no speech recognizer is installed in Windows.");
        var engine = new System.Speech.Recognition.SpeechRecognitionEngine(info);
        engine.LoadGrammar(new System.Speech.Recognition.DictationGrammar());
        engine.SetInputToDefaultAudioDevice();
        engine.InitialSilenceTimeout = TimeSpan.FromSeconds(6);
        engine.EndSilenceTimeout = TimeSpan.FromSeconds(1.2);
        engine.BabbleTimeout = TimeSpan.FromSeconds(4);
        return engine;
    }

    internal static string SpeakableText(string text)
    {
        var t = Regex.Replace(text, @"\[([^\]]+)\]\([^)]+\)", "$1");   // [label](url) -> label
        t = Regex.Replace(t, @"https?://\S+", "a link");
        t = Regex.Replace(t, @"[*_`#>|]+", "");
        t = Regex.Replace(t, @"^\s*[-•]\s+", "", RegexOptions.Multiline);
        t = Regex.Replace(t, @"\s+", " ").Trim();
        return t.Length > 1200 ? t[..1200] + "... the rest is on screen." : t;
    }

    /// <summary>
    /// Reads text in the Jarvis voice; falls back to the Windows voice when Jarvis isn't installed.
    /// True when the whole answer was played and waited for (so a follow-up can listen safely afterwards).
    /// </summary>
    private async Task<bool> SpeakAsync(string text)
    {
        StopSpeaking();
        var line = SpeakableText(text);
        _speaking = true; // keeps the wake word paused while the clip renders
        string? clip;
        try { clip = await ElevenLabsClipAsync(line) ?? await JarvisClipAsync(line); }
        catch (Exception ex)
        {
            VoiceInput.Log("voice clip error: " + ex);
            clip = null;
        }
        if (clip is not null)
        {
            try { await PlayAndWaitAsync(clip); return true; }
            catch (Exception ex) { VoiceInput.Log("playback error: " + ex); _speaking = false; return false; }
        }
        try
        {
            using var synth = new WinTts.SpeechSynthesizer();
            var stream = await synth.SynthesizeTextToStreamAsync(line);
            var player = new Windows.Media.Playback.MediaPlayer
            {
                Source = Windows.Media.Core.MediaSource.CreateFromStream(stream, stream.ContentType)
            };
            player.MediaEnded += (_, _) => Dispatcher.BeginInvoke(() => { if (ReferenceEquals(_voicePlayer, player)) _speaking = false; });
            _voicePlayer = player;
            player.Play();
            // fallback voice: don't follow up, and don't let a missing end event pause the wake word for long
            _ = Task.Delay(TimeSpan.FromSeconds(Math.Clamp(line.Length / 12, 3, 60))).ContinueWith(_ =>
                Dispatcher.BeginInvoke(() => { if (ReferenceEquals(_voicePlayer, player)) _speaking = false; }));
            return false;
        }
        catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException or UnauthorizedAccessException)
        {
            _speaking = false;
            CheckedLine.Text = "Couldn't read the answer aloud: " + ex.Message;
            return false;
        }
    }

    private void StopSpeaking()
    {
        _voicePlayer?.Pause();
        _voicePlayer?.Dispose();
        _voicePlayer = null;
        _speaking = false;
    }
}
