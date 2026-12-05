using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using Nexus.Tray.Models;
using Nexus.Tray.Services;

namespace Nexus.Tray;

/// <summary>Ctrl+K command palette: views, actions, this PC's remote actions, mail, packages, and Ask Nexus.</summary>
public partial class MainWindow
{
    internal sealed record PaletteItem(string Group, string Icon, string Title, string Sub, Func<Task> Run);

    private List<PaletteItem> _paletteItems = [];
    private int _paletteIndex;

    private void OpenPalette()
    {
        Palette.Visibility = Visibility.Visible;
        PaletteBox.Clear();
        FillPalette();
        Motion.Fade(Palette, 0, 120);
        PaletteBox.Focus();
    }

    private void ClosePalette()
    {
        Palette.Visibility = Visibility.Collapsed;
        Keyboard.Focus(this);
    }

    private void Palette_Backdrop(object sender, MouseButtonEventArgs e) => ClosePalette();
    private void Palette_Inside(object sender, MouseButtonEventArgs e) => e.Handled = true;

    private void PaletteBox_TextChanged(object sender, TextChangedEventArgs e)
    {
        PaletteHint.Visibility = PaletteBox.Text.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
        FillPalette();
    }

    private async void PaletteBox_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        switch (e.Key)
        {
            case Key.Escape: ClosePalette(); e.Handled = true; break;
            case Key.Down: MovePalette(1); e.Handled = true; break;
            case Key.Up: MovePalette(-1); e.Handled = true; break;
            case Key.Enter:
                e.Handled = true;
                if (_paletteItems.Count > 0) await RunPaletteAsync(_paletteItems[_paletteIndex]);
                break;
        }
    }

    private void MovePalette(int by)
    {
        if (_paletteItems.Count == 0) return;
        _paletteIndex = (_paletteIndex + by + _paletteItems.Count) % _paletteItems.Count;
        DrawPalette();
    }

    private async Task RunPaletteAsync(PaletteItem item)
    {
        ClosePalette();
        try { await item.Run(); }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = ex.Message; }
    }

    private void FillPalette()
    {
        _paletteItems = PaletteResults(PaletteBox.Text.Trim());
        _paletteIndex = 0;
        DrawPalette();
    }

    /// <summary>What the palette offers for a query; empty shows views and actions.</summary>
    internal List<PaletteItem> PaletteResults(string q)
    {
        bool Hit(params string?[] fields) => q.Length == 0 || fields.Any(f => f?.Contains(q, StringComparison.OrdinalIgnoreCase) == true);
        var items = new List<PaletteItem>();

        Task Go(RadioButton nav) { nav.IsChecked = true; return Task.CompletedTask; }
        var views = new (string Icon, string Name, RadioButton Nav)[]
        {
            ("house", "Home", NavOverview), ("mail", "Inbox", NavInbox), ("package", "Packages", NavPackages), ("message-square", "Ask Nexus", NavAsk),
            ("monitor", "This PC", NavPc), ("screen-share", "Remote control", NavControl), ("cloud", "Servers", NavServers), ("list-todo", "Tasks", NavTasks), ("settings", "Settings", NavSettings)
        };
        items.AddRange(views.Where(v => Hit(v.Name, "go " + v.Name)).Select(v => new PaletteItem("Go to", v.Icon, v.Name, "", () => Go(v.Nav))));

        var actions = new List<PaletteItem>
        {
            new("Actions", "square-pen", "New email", "Write from any account", () => { NavInbox.IsChecked = true; ShowPane(MailPane.Compose); return Task.CompletedTask; }),
            new("Actions", "sparkles", "Summarize now", "Write a fresh briefing", () => { NavOverview.IsChecked = true; return SummarizeNowAsync(); }),
            new("Actions", "refresh-cw", "Refresh", "Check mail, packages and machines now", RefreshNowAsync),
            new("Actions", "timer", _focusPhase is null ? "Start focus" : "Stop focus", $"{FocusMinutes}-minute Pomodoro; pop-ups wait", () => { NavTasks.IsChecked = true; if (_focusPhase is null) StartFocus("focus", FocusMinutes); else StopFocus(); return Task.CompletedTask; }),
            new("Actions", "mic", "Ask by voice", "Speak a question to Nexus", () => { NavAsk.IsChecked = true; return ToggleListeningAsync(); }),
            new("Actions", "notebook-pen", "Scratchpad", "Ctrl+Shift+N, from anywhere", () => { ToggleScratchpad(); return Task.CompletedTask; }),
            new("Actions", "palette", "Change accent colour", "Settings", () => Go(NavSettings)),
        };
        // this machine's remote actions; the risky ones keep their confirmation
        var pc = Environment.MachineName;
        actions.Add(new("This PC", "camera", "Screenshot this PC", pc, () => ThisPcAsync("screenshot", screen: "all")));
        actions.Add(new("This PC", "lock", "Lock this PC", pc, () => ThisPcAsync("lock")));
        actions.Add(new("This PC", "moon", "Sleep this PC", pc, () => ThisPcAsync("sleep", ask: $"Put {pc} to sleep?")));
        actions.Add(new("This PC", "rotate-ccw", "Restart this PC", pc + ", in 60 seconds", () => ThisPcAsync("restart", ask: $"Restart {pc} in 60 seconds?")));
        actions.Add(new("This PC", "power", "Shut down this PC", pc + ", in 60 seconds", () => ThisPcAsync("shutdown", ask: $"Shut down {pc} in 60 seconds?")));
        actions.Add(new("This PC", "x", "Cancel shutdown", pc, () => ThisPcAsync("cancel_shutdown")));
        items.AddRange(actions.Where(a => Hit(a.Title, a.Sub)));

        if (q.Length == 0) return items;

        if (TryCalc(q, out var answer))
            items.Insert(0, new("Calculator", "calculator", "= " + answer, "Enter copies it", () => { Clipboard.SetText(answer); CheckedLine.Text = "Copied " + answer; return Task.CompletedTask; }));

        items.AddRange(_threads.Where(t => Hit(t.Subject, SenderName(t), t.Snippet)).Take(5)
            .Select(t => new PaletteItem("Mail", "mail", t.Subject.Length == 0 ? "(no subject)" : t.Subject, SenderName(t), () => OpenFromHomeAsync(t.Id))));
        items.Add(new("Mail", "search", $"Search all mail for \u201c{q}\u201d", "Every account, every folder", async () => { NavInbox.IsChecked = true; await SearchMailAsync(q); }));

        items.AddRange(_packages.Where(p => Hit(Tracking.PackageTitle(p), p.TrackingNumber, p.CarrierName)).Take(4)
            .Select(p => new PaletteItem("Packages", "package", Tracking.PackageTitle(p), $"{p.CarrierName}, {Tracking.PackageState(p.Status).Label}", () => OpenPackageAsync(p.Id))));

        var soon = WhenChoices(DateTimeOffset.Now)[0];
        items.Add(new("Tasks", "bell", "Remind me: " + q, soon.Label + ", on your phone", async () =>
        {
            try { await _api!.CreateReminderAsync(q, soon.At); CheckedLine.Text = "Reminder set: " + soon.Label + "."; await LoadRemindersAsync(); }
            catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = ex.Message; }
        }));
        items.Add(new("Ask Nexus", "message-square", q, "Ask Nexus this", async () => { NavAsk.IsChecked = true; await SendChatAsync(q); }));
        return items;
    }

    private async Task ThisPcAsync(string kind, object? screen = null, string? ask = null)
    {
        if (_devices.Count == 0) await LoadDevicesAsync();
        var me = _devices.FirstOrDefault(d => string.Equals(d.Name, Environment.MachineName, StringComparison.OrdinalIgnoreCase));
        if (me is null) { CheckedLine.Text = "This PC is not reachable for remote control yet."; return; }
        await RunControlAsync(me, kind, screen, ask: ask);
    }

    private void DrawPalette()
    {
        PaletteRows.Children.Clear();
        if (_paletteItems.Count == 0)
        {
            PaletteRows.Children.Add(new TextBlock { Text = "Nothing matches.", Foreground = (Brush)FindResource("Muted"), FontSize = 13, Margin = new Thickness(12, 10, 12, 10) });
            return;
        }
        string? group = null;
        for (var i = 0; i < _paletteItems.Count; i++)
        {
            var item = _paletteItems[i];
            if (item.Group != group)
            {
                group = item.Group;
                PaletteRows.Children.Add(new TextBlock { Text = group, FontSize = 11, FontWeight = FontWeights.SemiBold, Foreground = (Brush)FindResource("Muted"), Margin = new Thickness(12, i == 0 ? 4 : 12, 0, 6) });
            }
            var badge = new Border
            {
                Width = 32, Height = 32, CornerRadius = new CornerRadius(10), Margin = new Thickness(0, 0, 12, 0),
                Background = new SolidColorBrush(Color.FromRgb(0x22, 0x22, 0x28)), BorderBrush = (Brush)FindResource("Border"), BorderThickness = new Thickness(1),
                Child = new LucideIcon { Icon = item.Icon, Size = 16, Foreground = (Brush)FindResource(i == _paletteIndex ? "Text" : "IconDefault"), HorizontalAlignment = HorizontalAlignment.Center }
            };
            var text = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            text.Children.Add(new TextBlock { Text = item.Title, FontSize = 14, TextTrimming = TextTrimming.CharacterEllipsis });
            if (item.Sub.Length > 0) text.Children.Add(new TextBlock { Text = item.Sub, FontSize = 12, Foreground = (Brush)FindResource("Muted"), TextTrimming = TextTrimming.CharacterEllipsis });
            var row = new DockPanel();
            row.Children.Add(badge);
            row.Children.Add(text);
            var button = new Button { Style = (Style)FindResource("ListItem"), Content = row, Tag = i == _paletteIndex ? "selected" : null, Focusable = false, Margin = new Thickness(0, 0, 0, 1) };
            System.Windows.Automation.AutomationProperties.SetName(button, $"{item.Group}: {item.Title}");
            button.Click += async (_, _) => await RunPaletteAsync(item);
            PaletteRows.Children.Add(button);
            if (i == _paletteIndex) button.Loaded += (_, _) => button.BringIntoView();
        }
    }
}
