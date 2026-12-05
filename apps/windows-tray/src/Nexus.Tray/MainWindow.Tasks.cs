using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;
using Nexus.Tray.Models;
using Nexus.Tray.Services;

namespace Nexus.Tray;

/// <summary>Tasks: reminders that push to the phone through ntfy, and a Pomodoro focus timer that holds Nexus's own pop-ups.</summary>
public partial class MainWindow
{
    private IReadOnlyList<ReminderItem> _reminders = [];
    private string _newTask = "";
    private int _newTaskWhen;

    // ---------- focus (Pomodoro: 25 focus, 5 break, 15 after every fourth) ----------
    private const int FocusMinutes = 25, ShortBreak = 5, LongBreak = 15;
    private DispatcherTimer? _focusTimer;
    private string? _focusPhase;          // "focus" or "break"; null when idle
    private DateTime _focusEnd;
    private TimeSpan? _focusPaused;       // time left while paused
    private int _focusDone;
    private int _heldAlerts;
    private TextBlock? _focusClock;

    /// <summary>Nexus's own pop-ups (mail, packages) wait while a focus block runs; remote-control notices always show.</summary>
    private void Alert(string title, string body)
    {
        if (_focusPhase == "focus") { _heldAlerts++; return; }
        Notify?.Invoke(title, body);
    }

    private void StartFocus(string phase, int minutes)
    {
        _focusPhase = phase;
        _focusPaused = null;
        _focusEnd = DateTime.UtcNow.AddMinutes(minutes);
        _focusTimer ??= new DispatcherTimer(TimeSpan.FromSeconds(1), DispatcherPriority.Background, (_, _) => FocusTick(), Dispatcher);
        _focusTimer.Start();
        if (NavTasks.IsChecked == true) RenderView();
    }

    private void StopFocus()
    {
        _focusTimer?.Stop();
        var held = _heldAlerts;
        _focusPhase = null;
        _focusPaused = null;
        _heldAlerts = 0;
        if (held > 0) Notify?.Invoke("Focus ended", $"{held} notification{(held == 1 ? "" : "s")} waited. Check Home or Inbox.");
        if (NavTasks.IsChecked == true) RenderView();
    }

    private TimeSpan FocusLeft => _focusPaused ?? (_focusEnd - DateTime.UtcNow is var left && left > TimeSpan.Zero ? left : TimeSpan.Zero);

    private void FocusTick()
    {
        if (_focusPhase is null || _focusPaused is not null) return;
        if (_focusClock is not null) _focusClock.Text = Clock(FocusLeft);
        if (FocusLeft > TimeSpan.Zero) return;
        System.Media.SystemSounds.Asterisk.Play();
        if (_focusPhase == "focus")
        {
            _focusDone++;
            var held = _heldAlerts;
            _heldAlerts = 0;
            var longBreak = _focusDone % 4 == 0;
            Notify?.Invoke("Focus block done", $"Take {(longBreak ? LongBreak : ShortBreak)} minutes." + (held > 0 ? $" {held} notification{(held == 1 ? "" : "s")} waited." : ""));
            StartFocus("break", longBreak ? LongBreak : ShortBreak);
        }
        else
        {
            Notify?.Invoke("Break over", "Start the next focus block when you are ready.");
            _focusTimer?.Stop();
            _focusPhase = null;
            if (NavTasks.IsChecked == true) RenderView();
        }
    }

    // "t" alone inside a custom format is only the first letter of AM/PM, so the time is formatted on its own
    internal static string LocalWhen(DateTimeOffset at) =>
        at.ToString("ddd d MMM", CultureInfo.CurrentCulture) + ", " + at.ToString("t", CultureInfo.CurrentCulture);

    private static string Clock(TimeSpan t) => $"{(int)t.TotalMinutes:00}:{t.Seconds:00}";

    private UIElement FocusCard()
    {
        var card = Card();
        var body = new DockPanel { Margin = new Thickness(20, 16, 20, 18) };
        card.Children.Add(body);

        var buttons = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        DockPanel.SetDock(buttons, Dock.Right);
        if (_focusPhase is null)
            buttons.Children.Add(Glass($"Start {FocusMinutes} min focus", _ => { StartFocus("focus", FocusMinutes); return Task.CompletedTask; }, primary: true));
        else
        {
            buttons.Children.Add(Glass(_focusPaused is null ? "Pause" : "Resume", _ =>
            {
                if (_focusPaused is { } left) { _focusEnd = DateTime.UtcNow + left; _focusPaused = null; }
                else _focusPaused = FocusLeft;
                RenderView();
                return Task.CompletedTask;
            }));
            buttons.Children.Add(Glass(_focusPhase == "break" ? "Skip break" : "Stop", _ => { StopFocus(); return Task.CompletedTask; }));
        }
        body.Children.Add(buttons);

        var left = new StackPanel();
        left.Children.Add(new TextBlock
        {
            Text = _focusPhase switch { "focus" => "Focusing", "break" => "On a break", _ => "Focus" },
            FontSize = 20, FontWeight = FontWeights.Medium
        });
        _focusClock = new TextBlock
        {
            Text = Clock(_focusPhase is null ? TimeSpan.FromMinutes(FocusMinutes) : FocusLeft),
            FontFamily = (FontFamily)FindResource("Display"), FontSize = 48, FontWeight = FontWeights.Medium, Margin = new Thickness(0, 2, 0, 2),
            Foreground = _focusPhase == "focus" ? Res("AccentText") : Res("Text")
        };
        System.Windows.Automation.AutomationProperties.SetName(_focusClock, "Time left");
        left.Children.Add(_focusClock);
        left.Children.Add(new TextBlock
        {
            Text = (_focusPhase == "focus" ? "Mail and package pop-ups wait until the block ends. " : $"{FocusMinutes} minutes of focus, then a {ShortBreak}-minute break; every fourth break is {LongBreak}. ")
                + (_focusDone > 0 ? $"{_focusDone} block{(_focusDone == 1 ? "" : "s")} done." : ""),
            FontSize = 13, Foreground = Res("Text2"), TextWrapping = TextWrapping.Wrap
        });
        body.Children.Add(left);
        return (UIElement)card.Parent;
    }

    // ---------- reminders ----------

    private async Task LoadRemindersAsync()
    {
        if (_api is null) return;
        IReadOnlyList<ReminderItem> fresh;
        try { fresh = (await _api.GetRemindersAsync()).Reminders; }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or System.Text.Json.JsonException) { return; }
        // the phone gets ntfy; this PC shows its own pop-up the first time it sees a reminder go off
        var now = DateTimeOffset.Now;
        var wasPending = _reminders.Where(r => r.Status == "pending").ToDictionary(r => r.Id, r => r.DueAt);
        foreach (var r in fresh)
        {
            if (!wasPending.TryGetValue(r.Id, out var oldDue)) continue;
            // a one-off turns "sent"; a repeating one jumps to its next time once its old time has passed
            var fired = r.Status == "sent" || (r.DueAt != oldDue && DateTimeOffset.TryParse(oldDue, CultureInfo.InvariantCulture, DateTimeStyles.None, out var old) && old <= now);
            if (fired) Alert("Reminder", r.Title);
        }
        var changed = !fresh.Select(r => r.Id + r.Status + r.DueAt).SequenceEqual(_reminders.Select(r => r.Id + r.Status + r.DueAt));
        _reminders = fresh;
        // Home shows today's reminders too; redraw it only when they changed, so a refresh doesn't replay its entrance
        if (NavTasks.IsChecked == true || (changed && NavOverview.IsChecked == true)) RenderView();
    }

    private void RenderTasks()
    {
        SetHeader("Tasks", "Reminders reach your phone through ntfy at their time. Set them here, from an email, or from deadlines Nexus finds.");
        Rows.Children.Add(FocusCard());

        // quick add: a title and one of the usual times
        var add = Card();
        var row = new DockPanel { Margin = new Thickness(16, 12, 16, 12) };
        var choices = WhenChoices(DateTimeOffset.Now);
        _newTaskWhen = Math.Clamp(_newTaskWhen, 0, choices.Count - 1);
        // a dark menu like every other one in the app, not the system combo box
        var when = Glass(choices[_newTaskWhen].Label, _ => Task.CompletedTask);
        when.Margin = new Thickness(8, 0, 8, 0);
        when.ToolTip = "When to remind you";
        System.Windows.Automation.AutomationProperties.SetName(when, "When: " + choices[_newTaskWhen].Label);
        when.ContextMenu = new ContextMenu();
        for (var i = 0; i < choices.Count; i++)
        {
            var index = i;
            AddMenu(when.ContextMenu, choices[i].Label, () => { _newTaskWhen = index; when.Content = choices[index].Label; System.Windows.Automation.AutomationProperties.SetName(when, "When: " + choices[index].Label); });
        }
        when.Click += (_, _) => { when.ContextMenu.PlacementTarget = when; when.ContextMenu.Placement = System.Windows.Controls.Primitives.PlacementMode.Bottom; when.ContextMenu.IsOpen = true; };
        var box = new TextBox { Text = _newTask, VerticalContentAlignment = VerticalAlignment.Center };
        System.Windows.Automation.AutomationProperties.SetName(box, "New reminder");
        box.TextChanged += (_, _) => _newTask = box.Text;
        async Task Save(Button? b)
        {
            var title = _newTask.Trim();
            if (title.Length == 0) { box.Focus(); return; }
            if (b is not null) b.IsEnabled = false;
            try
            {
                await _api!.CreateReminderAsync(title, choices[_newTaskWhen].At, repeat: _newTaskRepeat);
                _newTask = "";
                CheckedLine.Text = "Reminder set: " + choices[_newTaskWhen].Label + (_newTaskRepeat is null ? "." : ", then " + RepeatLabel(_newTaskRepeat).ToLowerInvariant() + ".");
                _newTaskRepeat = null;
                await LoadRemindersAsync();
            }
            catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = ex.Message; }
            finally { if (b is not null) b.IsEnabled = true; }
        }
        box.KeyDown += async (_, e) => { if (e.Key == System.Windows.Input.Key.Enter) await Save(null); };
        var addButton = Glass("Add", Save, primary: true);
        addButton.Margin = new Thickness(0);
        DockPanel.SetDock(addButton, Dock.Right);
        DockPanel.SetDock(when, Dock.Right);
        var repeat = RepeatTool();
        repeat.Margin = new Thickness(0, 0, 8, 0);
        DockPanel.SetDock(repeat, Dock.Right);
        row.Children.Add(addButton);
        row.Children.Add(repeat);
        row.Children.Add(when);
        row.Children.Add(box);
        add.Children.Add(row);
        Rows.Children.Add((UIElement)add.Parent);

        var now = DateTimeOffset.Now;
        var parsed = _reminders
            .Select(r => (R: r, At: DateTimeOffset.TryParse(r.DueAt, CultureInfo.InvariantCulture, DateTimeStyles.None, out var at) ? at.ToLocalTime() : now))
            .ToList();
        var groups = new (string Name, Func<(ReminderItem R, DateTimeOffset At), bool> Test)[]
        {
            ("Overdue", x => x.At < now),
            ("Today", x => x.At >= now && x.At.Date == now.Date),
            ("Tomorrow", x => x.At.Date == now.Date.AddDays(1)),
            ("Later", x => x.At.Date > now.Date.AddDays(1))
        };
        if (parsed.Count == 0)
        {
            var empty = Card();
            empty.Children.Add(EmptyRow("No reminders. Add one above, or use the bell on an email."));
            Rows.Children.Add((UIElement)empty.Parent);
        }
        foreach (var (name, test) in groups)
        {
            var items = parsed.Where(test).ToList();
            if (items.Count == 0) continue;
            Rows.Children.Add(Section(name));
            var card = Card();
            foreach (var (r, at) in items) card.Children.Add(ReminderRow(r, at));
            Rows.Children.Add((UIElement)card.Parent);
        }
        if (ScheduledSection() is { } scheduled) Rows.Children.Add(scheduled);
    }

    private UIElement ReminderRow(ReminderItem r, DateTimeOffset at)
    {
        var row = new DockPanel { Margin = new Thickness(14, 8, 10, 8) };
        var done = new CheckBox { VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 12, 0), ToolTip = "Done" };
        System.Windows.Automation.AutomationProperties.SetName(done, "Done: " + r.Title);
        done.Checked += async (_, _) =>
        {
            try { await _api!.UpdateReminderAsync(r.Id, new { done = true }); await LoadRemindersAsync(); }
            catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = ex.Message; done.IsChecked = false; }
        };
        DockPanel.SetDock(done, Dock.Left);
        row.Children.Add(done);

        var tools = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        DockPanel.SetDock(tools, Dock.Right);
        if (r.ThreadId is { } threadId)
            tools.Children.Add(ToolIcon("mail", "Open the email", () => _ = OpenThreadFromTaskAsync(threadId)));
        var later = ToolIcon("clock", "Move to another time", () => { });
        later.ContextMenu = WhenMenu(async (when, label) =>
        {
            try { await _api!.UpdateReminderAsync(r.Id, new { dueAt = when.ToUniversalTime().ToString("o") }); CheckedLine.Text = "Moved to " + label + "."; await LoadRemindersAsync(); }
            catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = ex.Message; }
        });
        later.Click += (_, _) => { later.ContextMenu.PlacementTarget = later; later.ContextMenu.Placement = System.Windows.Controls.Primitives.PlacementMode.Bottom; later.ContextMenu.IsOpen = true; };
        tools.Children.Add(later);
        if (r.Repeat is not null)
            tools.Children.Add(ToolIcon("repeat", RepeatLabel(r.Repeat) + ". Click to stop repeating", async () =>
            {
                try { await _api!.StopRepeatingAsync(r.Id); CheckedLine.Text = "It won't repeat after this one."; await LoadRemindersAsync(); }
                catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = ex.Message; }
            }));
        tools.Children.Add(ToolIcon("trash-2", r.Repeat is null ? "Delete reminder" : "Delete (stops repeating)", () => _ = DeleteReminderAsync(r)));
        row.Children.Add(tools);

        var text = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        text.Children.Add(new TextBlock { Text = r.Title, FontSize = 14, FontWeight = FontWeights.Medium, TextTrimming = TextTrimming.CharacterEllipsis });
        var meta = (at.Date == DateTimeOffset.Now.Date ? at.ToString("t", CultureInfo.CurrentCulture) : LocalWhen(at)) + (r.Status == "sent" ? "  ·  sent to your phone" : "")
            + (r.Repeat is null ? "" : "  ·  " + RepeatLabel(r.Repeat).ToLowerInvariant());
        if (r.Notes is { Length: > 0 } notes) meta += "  ·  " + notes;
        text.Children.Add(new TextBlock { Text = meta, FontSize = 12, Foreground = Res("Muted"), TextTrimming = TextTrimming.CharacterEllipsis, Margin = new Thickness(0, 2, 0, 0) });
        row.Children.Add(text);
        return row;
    }

    private async Task DeleteReminderAsync(ReminderItem r)
    {
        try { await _api!.DeleteReminderAsync(r.Id); await LoadRemindersAsync(); }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = ex.Message; }
    }

    private Task OpenThreadFromTaskAsync(string threadId) => OpenFromHomeAsync(threadId);
}
