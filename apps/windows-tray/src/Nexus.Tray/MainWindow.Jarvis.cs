using System.IO;
using System.Net.Http;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;
using Nexus.Tray.Models;
using Nexus.Tray.Services;

namespace Nexus.Tray;

/// <summary>
/// Ask Nexus on the Jarvis platform: chat whose history and memory live on the server, Jobs, and approval cards.
/// Every state shown here is the server's; a button only asks the server, which decides.
/// The classic assistant (/api/v1/ai/chat) stays available in Settings and still answers voice questions,
/// because it can act on this PC by voice and Jarvis chat can not yet.
/// </summary>
public partial class MainWindow
{
    private static readonly string AskBackendPath = Path.Combine(Services.AppPaths.Data, "ask-backend.txt");
    private bool _askClassic = File.Exists(AskBackendPath) && File.ReadAllText(AskBackendPath).Trim() == "classic";
    private string? _jarvisConversationId;
    private bool _jarvisLoaded;
    // M6: Chat, Jobs, Memory, Skills or Activity
    private string _jarvisPane = "chat";
    private bool _jobsTab => _jarvisPane == "jobs";
    // the server has no Jarvis (404): Ask uses the classic assistant until the app restarts; the saved choice is kept
    private bool _jarvisMissing;
    private bool AskClassic => _askClassic || _jarvisMissing;

    private void MarkJarvisMissing()
    {
        if (_jarvisMissing) return;
        _jarvisMissing = true;
        _bubbles.Add((false, "Jarvis isn't available on this server yet, so Ask uses the classic assistant.", [], false, [], []));
    }
    private IReadOnlyList<JarvisJob> _jobs = [];
    private JarvisJobDetail? _openJob;
    private string _jobDraft = "";
    private string _jobsNote = "";
    private string _jobsSignature = "";
    private readonly JobWatch _jobWatch = new();
    private readonly DispatcherTimer _jobTimer = new() { Interval = TimeSpan.FromSeconds(5) };
    private bool _jobTimerHooked;
    private bool _jobsPolling;

    private void SetAskBackend(bool classic)
    {
        _askClassic = classic;
        try { Directory.CreateDirectory(Path.GetDirectoryName(AskBackendPath)!); File.WriteAllText(AskBackendPath, classic ? "classic" : "jarvis"); } catch (IOException) { }
    }

    /// <summary>The Chat/Jobs switch at the top of Ask in Jarvis mode; true when the Jobs view was drawn instead of chat.</summary>
    private bool RenderJarvisSwitch()
    {
        var bar = new WrapPanel { Margin = new Thickness(0, 0, 0, 14) };
        foreach (var (label, pane) in new[] { ("Chat", "chat"), ("Jobs", "jobs"), ("Memory", "memory"), ("Skills", "skills"), ("Activity", "activity") })
        {
            var waiting = pane == "jobs" ? _jobs.Count(j => j.State is "AWAITING_APPROVAL" or "AWAITING_INPUT") : pane == "memory" ? _proposalCount : 0;
            var chip = new RadioButton { Style = (Style)FindResource("Chip"), Content = waiting > 0 ? $"{label} ({waiting} waiting)" : label, IsChecked = _jarvisPane == pane, GroupName = "askTab", Margin = new Thickness(0, 0, 8, 0) };
            chip.Checked += (_, _) =>
            {
                if (_jarvisPane == pane) return;
                _jarvisPane = pane;
                RenderView();
                if (pane == "jobs") _ = PollJobsAsync();
                else if (pane != "chat") _ = LoadJarvisPaneAsync(pane);
            };
            bar.Children.Add(chip);
        }
        if (_jarvisPane == "chat")
        {
            var fresh = Glass("New conversation", _ => { _jarvisConversationId = null; _bubbles.Clear(); RenderView(); return Task.CompletedTask; });
            fresh.Margin = new Thickness(8, 0, 0, 0);
            bar.Children.Add(fresh);
        }
        Rows.Children.Add(bar);
        if (_jarvisPane is "memory" or "skills" or "activity") { RenderJarvisPane(); return true; }
        if (!_jobsTab)
        {
            SetHeader("Ask Nexus", "Jarvis remembers across your PC, the web and your phone. Typed questions go to Jarvis; spoken ones still use the classic assistant, which can act on this PC.");
            if (!_jarvisLoaded) { _jarvisLoaded = true; _ = LoadJarvisHistoryAsync(); }
            return false;
        }
        RenderJobs();
        return true;
    }

    /// <summary>Continues the most recent server-side conversation, the same one the web console shows.</summary>
    private async Task LoadJarvisHistoryAsync()
    {
        if (_api is null) return;
        try
        {
            var latest = (await _api.GetJarvisConversationsAsync(1)).Conversations.FirstOrDefault();
            if (latest is null) return;
            var detail = await _api.GetJarvisConversationAsync(latest.Id);
            _jarvisConversationId = latest.Id;
            if (_bubbles.Count == 0)
                foreach (var m in detail.Messages.TakeLast(40))
                    _bubbles.Add((m.Role == "user", m.Content, [], false, [], []));
        }
        catch (NexusApiException ex) when (ex.Status == 404) { MarkJarvisMissing(); }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or JsonException)
        {
            _bubbles.Add((false, "Could not load your Jarvis conversation: " + ex.Message, [], true, [], []));
        }
        if (NavAsk.IsChecked == true && !_jobsTab) RenderView();
    }

    private async Task SendJarvisAsync(string content)
    {
        _bubbles.Add((true, content, [], false, [], []));
        _thinking = true;
        RenderView();
        var missing = false;
        try
        {
            var reply = await _api!.JarvisChatAsync(content, _jarvisConversationId);
            _jarvisConversationId = reply.Conversation.Id;
            _bubbles.Add((false, reply.Message.Content, [], false, [], []));
        }
        catch (NexusApiException ex) when (ex.Status == 404)
        {
            // this server has no Jarvis: ask the classic assistant instead, which shows the question itself
            _bubbles.RemoveAt(_bubbles.Count - 1);
            MarkJarvisMissing();
            missing = true;
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException)
        {
            _bubbles.Add((false, ex is HttpRequestException ? "Could not reach the server." : ex.Message, [], true, [], []));
        }
        finally
        {
            _thinking = false;
            if (NavAsk.IsChecked == true) RenderView();
        }
        if (missing) await SendChatAsync(content);
    }

    // ---------- Jobs ----------

    private void RenderJobs()
    {
        SetHeader("Jobs", "Work Jarvis does with tools. Changes wait for your approval; pause and cancel take effect between steps. Reminders stay in Tasks.");

        var input = new TextBox { Text = _jobDraft, MinHeight = 44, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 8, 0), VerticalContentAlignment = VerticalAlignment.Center };
        input.TextChanged += (_, _) => _jobDraft = input.Text;
        async Task Start(Button b)
        {
            var objective = input.Text.Trim();
            if (objective.Length == 0) return;
            b.IsEnabled = false;
            try
            {
                var created = await _api!.CreateJobAsync(objective, _jarvisConversationId);
                _jobDraft = "";
                _jobsNote = "";
                await OpenJobAsync(created.Job.Id);
            }
            catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { _jobsNote = ex.Message; RenderView(); }
        }
        var start = Glass("Start Job", Start, primary: true);
        input.KeyDown += async (_, e) => { if (e.Key == System.Windows.Input.Key.Enter) await Start(start); };
        var stop = Glass("Stop all Jobs", async b =>
        {
            b.IsEnabled = false;
            try { var r = await _api!.StopAllJobsAsync(); _jobsNote = $"Stop sent: {r.GetProperty("cancelled").GetInt32()} Job(s) cancel between steps; a running tool finishes first."; }
            catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { _jobsNote = ex.Message; }
            await PollJobsAsync(force: true);
        });
        stop.ToolTip = "Cancels every unfinished Job. A tool that is already running is not interrupted.";
        var bar = new DockPanel { Margin = new Thickness(0, 0, 0, 14) };
        DockPanel.SetDock(stop, Dock.Right);
        DockPanel.SetDock(start, Dock.Right);
        bar.Children.Add(stop);
        bar.Children.Add(start);
        bar.Children.Add(input);
        Rows.Children.Add(bar);
        if (_jobsNote.Length > 0)
            Rows.Children.Add(new TextBlock { Text = _jobsNote, Foreground = (Brush)FindResource("Text2"), FontSize = 13, Margin = new Thickness(2, 0, 0, 12), TextWrapping = TextWrapping.Wrap });

        if (_openJob is { } open) RenderJobDetail(open);

        var list = Card();
        list.Children.Add(Section("   Recent Jobs"));
        if (_jobs.Count == 0) list.Children.Add(EmptyRow("No Jobs yet. Describe one above, for example \"Archive this week's newsletters\"."));
        foreach (var job in _jobs)
        {
            var id = job.Id;
            list.Children.Add(Row(JobTone(job.State), job.Objective, $"{StateLabel(job)}  ·  {When(job.UpdatedAt)}", null, open: () => _ = OpenJobAsync(id), bold: _openJob?.Job.Id == id));
        }
        Rows.Children.Add((UIElement)list.Parent);
    }

    private void RenderJobDetail(JarvisJobDetail detail)
    {
        var job = detail.Job;
        var card = Card();
        var body = new StackPanel { Margin = new Thickness(20, 16, 20, 18) };
        card.Children.Add(body);
        var head = new DockPanel();
        var buttons = new StackPanel { Orientation = Orientation.Horizontal };
        if (!JobWatch.IsFinished(job.State))
        {
            buttons.Children.Add(job.PauseRequested || job.State == "PAUSED"
                ? Glass("Resume", b => JobActionAsync(b, job.Id, "resume"))
                : Glass("Pause", b => JobActionAsync(b, job.Id, "pause")));
            buttons.Children.Add(Glass("Cancel Job", b => JobActionAsync(b, job.Id, "cancel")));
        }
        var close = ToolIcon("x", "Close", () => { _openJob = null; RenderView(); });
        buttons.Children.Add(close);
        DockPanel.SetDock(buttons, Dock.Right);
        head.Children.Add(buttons);
        head.Children.Add(new TextBlock { Text = job.Objective, FontSize = 18, FontWeight = FontWeights.Medium, TextWrapping = TextWrapping.Wrap, VerticalAlignment = VerticalAlignment.Center });
        body.Children.Add(head);
        var meta = StateLabel(job) + (job.Model is null ? "" : "  ·  " + job.Model) + (job.DryRun ? "  ·  dry run" : "");
        body.Children.Add(new TextBlock { Text = meta, Foreground = (Brush)FindResource("Muted"), FontSize = 13, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 4, 0, 10) });
        if (job.Outcome is { Length: > 0 } outcome)
            body.Children.Add(new TextBlock { Text = outcome, TextWrapping = TextWrapping.Wrap, FontSize = 14, Margin = new Thickness(0, 0, 0, 10) });

        foreach (var step in detail.Steps)
        {
            if (step.Status == "awaiting_approval") { body.Children.Add(ApprovalCard(job, step)); continue; }
            var line = $"{step.Seq + 1}. {ToolLabel(step.ToolId)}  ·  {StepLabel(step)}";
            body.Children.Add(new TextBlock
            {
                Text = line + (step.Error is { Length: > 0 } e ? "  ·  " + e : ""),
                FontSize = 13,
                TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(0, 4, 0, 0),
                Foreground = (Brush)FindResource(step.Status is "failed" or "uncertain" ? "CriticalText" : step.Status == "running" ? "AccentText" : "Text2")
            });
        }
        Rows.Children.Add((UIElement)card.Parent);
    }

    /// <summary>What Jarvis wants to do, why, with which tool, on what, and whether it can be undone. The server decides.</summary>
    private UIElement ApprovalCard(JarvisJob job, JarvisStep step)
    {
        var stack = new StackPanel();
        stack.Children.Add(new TextBlock { Text = "Jarvis wants to: " + ToolLabel(step.ToolId), FontSize = 15, FontWeight = FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap });
        void Line(string label, string text) => stack.Children.Add(new TextBlock { Text = label + ": " + text, FontSize = 13, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 6, 0, 0), Foreground = (Brush)FindResource("Text2") });
        var pc = step.Input.ValueKind == JsonValueKind.Object && step.Input.TryGetProperty("deviceName", out var dn) ? dn.GetString() : null;
        var target = step.Input.ValueKind == JsonValueKind.Object && step.Input.TryGetProperty("device", out var dv) ? dv.GetString() : null;
        if (target is not null && !_controlOn && target == (_thisDeviceRowId ?? (() => _companionStore.Load()?.DeviceRowId))())
        {
            // aimed at this PC, whose switch is off: the server would queue it and this PC would decline it
            stack.Children.Add(new TextBlock
            {
                Text = "Control of this PC is switched off in Settings. If you approve, this PC declines it and nothing runs.",
                FontSize = 13, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 8, 0, 0), Foreground = (Brush)FindResource("CriticalText")
            });
        }
        if (pc is not null) Line("On", pc);
        Line("Affects", step.ToolId switch
        {
            "pc_screenshot" => "what is on your primary screen right now, read once",
            "pc_control_session" => SessionScope(step.Input),
            _ => DescribeInput(step.Input)
        });
        Line("Why", step.Reason ?? "Jarvis gave no reason. The Job's objective: " + job.Objective);
        Line("Needs approval because", ApprovalReason(step));
        Line("Tool", step.Tool is { } t ? $"{step.ToolId} ({t.Scope}). {t.Description}" : step.ToolId);
        Line("Reversible", step.Tool?.Reversible ?? "Not known to be reversible.");
        if (step.ApprovalExpiresAt is { } exp && DateTime.TryParse(exp, null, System.Globalization.DateTimeStyles.AdjustToUniversal, out var at))
        {
            var left = (int)Math.Ceiling((at - DateTime.UtcNow).TotalMinutes);
            Line("Expires", at.ToLocalTime().ToString("HH:mm") + (left > 0 ? $" (in {left} min)" : " (expired)") + " if you do not decide; then it does not run");
        }

        async Task Decide(Button b, bool approve)
        {
            b.IsEnabled = false;
            try
            {
                await _api!.DecideStepAsync(job.Id, step.Id, approve, step.InputDigest);
                _jobsNote = "";
            }
            catch (NexusApiException ex) { _jobsNote = ex.Message + " Showing the Job as the server has it now."; }
            catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException) { _jobsNote = "Could not reach the server; nothing was decided."; }
            await OpenJobAsync(job.Id); // what the server now says, never a local "approved"
        }
        var buttons = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 12, 0, 0) };
        buttons.Children.Add(Glass("Approve", b => Decide(b, true), primary: true));
        buttons.Children.Add(Glass("Reject", b => Decide(b, false)));
        stack.Children.Add(buttons);
        return new Border
        {
            Child = stack,
            Padding = new Thickness(16, 14, 16, 14),
            Margin = new Thickness(0, 10, 0, 6),
            CornerRadius = new CornerRadius(14),
            Background = (Brush)FindResource("Surface"),
            BorderBrush = (Brush)FindResource("AccentText"),
            BorderThickness = new Thickness(1)
        };
    }

    private async Task JobActionAsync(Button b, string jobId, string action)
    {
        b.IsEnabled = false;
        try
        {
            await _api!.JobActionAsync(jobId, action);
            _jobsNote = action switch
            {
                "pause" => "Pausing: Jarvis stops before its next step.",
                "cancel" => "Cancelling: Jarvis stops before its next step; a running tool finishes first.",
                _ => ""
            };
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { _jobsNote = ex.Message; }
        await OpenJobAsync(jobId);
    }

    /// <summary>A question that needs your data becomes a Job, shown in the Jobs view.</summary>
    private async Task StartJobAsync(string objective)
    {
        try
        {
            var created = await _api!.CreateJobAsync(objective, _jarvisConversationId);
            _jarvisPane = "jobs";
            _jobsNote = "";
            await OpenJobAsync(created.Job.Id);
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException)
        {
            _bubbles.Add((false, "Could not start the Job: " + ex.Message, [], true, [], []));
            RenderView();
        }
    }

    private async Task OpenJobAsync(string id)
    {
        try { _openJob = await _api!.GetJobAsync(id); }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or JsonException) { _jobsNote = ex.Message; }
        await PollJobsAsync(force: true);
    }

    // ---------- watcher: tray notifications and live refresh, by polling the server ----------

    private void StartJobWatch()
    {
        if (!_jobTimerHooked) { _jobTimer.Tick += async (_, _) => await PollJobsAsync(); _jobTimerHooked = true; }
        _jobTimer.Interval = TimeSpan.FromSeconds(5);
        _jobTimer.Start();
        _ = PollJobsAsync();
    }

    private void StopJobWatch()
    {
        _jobTimer.Stop();
        _jobs = [];
        _openJob = null;
        _jarvisConversationId = null;
        _jarvisLoaded = false;
    }

    private async Task PollJobsAsync(bool force = false)
    {
        if (_api is null || _jobsPolling) return;
        _jobsPolling = true;
        try
        {
            _jobs = (await _api.GetJobsAsync()).Jobs;
            foreach (var (title, text) in _jobWatch.Update(_jobs)) Notify?.Invoke(title, text);
            var viewing = NavAsk.IsChecked == true && _jobsTab && !AskClassic;
            if (viewing && _openJob is { } open && (!JobWatch.IsFinished(open.Job.State) || force))
                _openJob = await _api.GetJobAsync(open.Job.Id);
            // redraw only when something changed, so typing a new Job is not interrupted
            var signature = string.Join("|", _jobs.Select(j => j.Id + j.State + j.UpdatedAt)) + "#" + (_openJob is { } o ? o.Job.UpdatedAt + string.Join(",", o.Steps.Select(s => s.Status)) : "");
            if (viewing && (force || signature != _jobsSignature)) RenderView();
            else if (NavAsk.IsChecked == true && !AskClassic && signature != _jobsSignature) RenderView(); // the waiting count on the switch
            _jobsSignature = signature;
            _jobTimer.Interval = TimeSpan.FromSeconds(_jobs.Any(j => !JobWatch.IsFinished(j.State)) ? 5 : 30);
        }
        catch (NexusApiException ex) when (ex.Status == 404) { _jobTimer.Interval = TimeSpan.FromMinutes(5); if (!_jarvisMissing) { MarkJarvisMissing(); if (NavAsk.IsChecked == true) RenderView(); } } // server without Jobs
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or JsonException) { }
        finally { _jobsPolling = false; }
    }

    // ---------- labels ----------

    private static Tone JobTone(string state) => state switch
    {
        "COMPLETED" => Tone.Ok,
        "FAILED" => Tone.Bad,
        "AWAITING_APPROVAL" or "AWAITING_INPUT" => Tone.Warn,
        "CANCELLED" => Tone.Off,
        _ => Tone.Active
    };

    private static string StateLabel(JarvisJob job) => (job.State switch
    {
        "QUEUED" => "Queued",
        "PLANNING" => "Thinking",
        "AWAITING_APPROVAL" => "Waiting for your approval",
        "EXECUTING" => "Running a tool",
        "OBSERVING" => "Reading the result",
        "VERIFYING" => "Checking the result",
        "COMPLETED" => "Done",
        "FAILED" => "Failed",
        "PAUSED" => "Paused",
        "CANCELLED" => "Cancelled",
        "AWAITING_INPUT" => "Needs you: an outcome is uncertain",
        "AWAITING_DEVICE" => "Waiting for this PC",
        _ => Cap(job.State.ToLowerInvariant())
    }) + (job.PauseRequested && job.State != "PAUSED" && !JobWatch.IsFinished(job.State) ? " (pausing)" : "");

    private static string StepLabel(JarvisStep s) => s.Status switch
    {
        "succeeded" => s.SideEffect ? (s.Verified == true ? "done, checked" : "done, not confirmed") : "done",
        "running" => "running",
        "dispatched" => "sent to the PC",
        "planned" => "next",
        "approved" => "approved, about to run",
        "denied" => "rejected",
        "expired" => "approval expired, not run",
        "uncertain" => "may or may not have happened",
        _ => s.Status
    };

    // what the owner is asked to allow, in words; other tools keep their id spelled out
    private static readonly Dictionary<string, string> ToolNames = new()
    {
        ["pc_open_app"] = "Open an app on your PC",
        ["pc_close_app"] = "Close an app on your PC",
        ["pc_screenshot"] = "Take a screenshot of your PC",
        ["pc_media_play_pause"] = "Play or pause media on your PC",
        ["pc_media_next"] = "Skip to the next track on your PC",
        ["pc_media_previous"] = "Go back a track on your PC",
        ["pc_control_session"] = "Control your keyboard and mouse for a few minutes",
        ["pc_input"] = "Send keyboard or mouse input"
    };

    private static string ToolLabel(string toolId) => ToolNames.TryGetValue(toolId, out var name) ? name : Cap(toolId.Replace('_', ' '));

    /// <summary>Why this step waits for the owner, from what the server says the tool is.</summary>
    private static string ApprovalReason(JarvisStep step) => step.Tool?.Scope switch
    {
        "pc:screen" => "it reads what is on your screen; every screenshot is approved on its own.",
        "pc:apps:manage" => "closing an app always asks, even at full trust. The app itself protects unsaved work.",
        "pc:input" => "every keyboard and mouse session is approved on its own, even at full trust. It ends at once if you touch the mouse or keyboard, press Ctrl+Alt+End, lock the PC, or a security prompt appears.",
        _ when step.SideEffect => $"it changes something, and {step.Tool?.Scope ?? "this permission"} asks before each action.",
        _ => $"{step.Tool?.Scope ?? "this permission"} asks before each use."
    };

    /// <summary>This PC's enrolled device row id; null reads the stored credential. Tests set it so no real credential is read.</summary>
    private Func<string?>? _thisDeviceRowId;

    /// <summary>A control session in words: the window, what it may do, for how long, and why.</summary>
    private static string SessionScope(JsonElement i)
    {
        string S(string n) => i.TryGetProperty(n, out var v) ? v.ToString() : "?";
        bool B(string n) => i.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.True;
        var what = B("keyboard") && B("mouse") ? "keyboard and mouse" : B("keyboard") ? "keyboard only" : "mouse only";
        return $"the window \"{S("window_title")}\" (process {S("window_pid")}); {what}; for up to {S("minutes")} minutes; purpose: {S("purpose")}";
    }

    private static string DescribeInput(JsonElement input)
    {
        if (input.ValueKind != JsonValueKind.Object) return input.ToString();
        // the target PC has its own line; its internal id means nothing to the owner
        var parts = input.EnumerateObject().Where(p => p.Name is not ("device" or "deviceName")).Select(p => $"{p.Name.Replace('_', ' ')} = {(p.Value.ValueKind == JsonValueKind.String ? p.Value.GetString() : p.Value.GetRawText())}").ToList();
        return parts.Count == 0 ? "nothing specific" : string.Join("; ", parts);
    }

    private static string When(string iso) =>
        DateTime.TryParse(iso, null, System.Globalization.DateTimeStyles.AdjustToUniversal, out var at) ? at.ToLocalTime().ToString("d MMM HH:mm") : "";
}
