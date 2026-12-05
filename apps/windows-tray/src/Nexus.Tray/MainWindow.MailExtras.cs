using System.Diagnostics;
using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Nexus.Tray.Models;
using Nexus.Tray.Services;

namespace Nexus.Tray;

/// <summary>Snooze, remind me, unsubscribe, the AI reply draft and deadline suggestions in the mail reader.</summary>
public partial class MainWindow
{
    private string? _deadlineThread;
    private IReadOnlyList<DeadlineSuggestion>? _deadlines;
    private string _deadlineNote = "";
    private readonly HashSet<string> _deadlinesAdded = [];

    /// <summary>The usual "when" choices, all in local time and always in the future.</summary>
    internal static IReadOnlyList<(string Label, DateTimeOffset At)> WhenChoices(DateTimeOffset now)
    {
        var list = new List<(string, DateTimeOffset)>();
        var today = new DateTimeOffset(now.Date, now.Offset);
        var later = new DateTimeOffset(now.Year, now.Month, now.Day, now.Hour, 0, 0, now.Offset).AddHours(3);
        if (later.Date == now.Date) list.Add(("Later today, " + later.ToString("t", CultureInfo.CurrentCulture), later));
        if (later < today.AddHours(18)) list.Add(("This evening, 6 PM", today.AddHours(18)));
        var tomorrow = today.AddDays(1).AddHours(8);
        list.Add(("Tomorrow, " + tomorrow.ToString("ddd", CultureInfo.CurrentCulture) + " 8 AM", tomorrow));
        var toSat = ((int)DayOfWeek.Saturday - (int)now.DayOfWeek + 7) % 7;
        if (toSat >= 2) list.Add(("This weekend, Sat 9 AM", today.AddDays(toSat).AddHours(9)));
        var toMon = ((int)DayOfWeek.Monday - (int)now.DayOfWeek + 7) % 7;
        list.Add(("Next week, Mon 8 AM", today.AddDays(toMon == 0 ? 7 : toMon).AddHours(8)));
        return list;
    }

    private ContextMenu WhenMenu(Func<DateTimeOffset, string, Task> pick)
    {
        var menu = new ContextMenu();
        foreach (var (label, at) in WhenChoices(DateTimeOffset.Now))
            AddMenu(menu, label, () => _ = pick(at, label));
        return menu;
    }

    private Button MenuTool(string glyph, string label, ContextMenu menu)
    {
        var b = ToolIcon(glyph, label, () => { });
        b.ContextMenu = menu;
        b.Click += (_, _) => { menu.PlacementTarget = b; menu.Placement = System.Windows.Controls.Primitives.PlacementMode.Bottom; menu.IsOpen = true; };
        return b;
    }

    private void AddReaderExtras(EmailThreadDetail detail, Panel toolbar, ContextMenu more)
    {
        var snoozed = detail.Thread.SnoozedUntil is not null || _folder == "snoozed";
        if (snoozed)
            toolbar.Children.Insert(2, ToolIcon("clock", "Unsnooze", () => _ = SnoozeAsync(detail.Thread.Id, null, "")));
        else
            toolbar.Children.Insert(2, MenuTool("clock", "Snooze", WhenMenu((at, label) => SnoozeAsync(detail.Thread.Id, at, label))));
        toolbar.Children.Insert(3, MenuTool("bell", "Remind me", WhenMenu((at, label) => RemindAboutAsync(detail, at, label))));

        AddMenu(more, "Find deadlines", () => _ = FindDeadlinesAsync(detail.Thread.Id), "sparkles");
        if (detail.Messages.LastOrDefault(m => m.Unsubscribe is not null)?.Unsubscribe is { } unsub)
            AddMenu(more, "Unsubscribe", () => Unsubscribe(detail, unsub), "mail-x");
    }

    private async Task SnoozeAsync(string threadId, DateTimeOffset? until, string label)
    {
        try
        {
            await _api!.SnoozeThreadAsync(threadId, until);
            CheckedLine.Text = until is null ? "Back in the inbox." : "Snoozed: " + label + ".";
            _selectedId = null; _detail = null; _pane = MailPane.Empty;
            await LoadFolderAsync();
            RenderPane();
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = ex.Message; }
    }

    private async Task RemindAboutAsync(EmailThreadDetail detail, DateTimeOffset at, string label)
    {
        try
        {
            await _api!.CreateReminderAsync("Follow up: " + detail.Thread.Subject, at, detail.Thread.Id);
            CheckedLine.Text = "Reminder set: " + label + ". It goes to your phone through ntfy.";
            _ = LoadRemindersAsync();
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = ex.Message; }
    }

    /// <summary>Opens the sender's own unsubscribe page in the browser, or a prefilled mail the owner sends; Nexus never fetches the link.</summary>
    private void Unsubscribe(EmailThreadDetail detail, UnsubscribeInfo unsub)
    {
        var sender = detail.Messages[^1].FromAddr;
        if (unsub.Web is { } web && Uri.TryCreate(web, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps)
        {
            if (MessageBox.Show(this, $"Open {uri.Host} in your browser to unsubscribe from {sender}?", "Unsubscribe", MessageBoxButton.OKCancel, MessageBoxImage.Question) != MessageBoxResult.OK) return;
            Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
            CheckedLine.Text = "Finish unsubscribing in your browser.";
        }
        else if (unsub.Mail is { } mail && mail.StartsWith("mailto:", StringComparison.OrdinalIgnoreCase))
        {
            var target = mail[7..];
            var q = target.IndexOf('?');
            var to = Uri.UnescapeDataString(q < 0 ? target : target[..q]);
            var subject = "unsubscribe";
            if (q >= 0)
                foreach (var part in target[(q + 1)..].Split('&'))
                    if (part.StartsWith("subject=", StringComparison.OrdinalIgnoreCase)) subject = Uri.UnescapeDataString(part[8..]);
            _composeTo = to;
            _composeCc = "";
            _composeSubject = subject;
            _composeBody = "Please unsubscribe me from this list.";
            ShowPane(MailPane.Compose);
            CheckedLine.Text = "Check the email and press Send to unsubscribe.";
        }
    }

    private async Task DraftReplyAsync(Button button, EmailThreadDetail detail)
    {
        // whatever is already typed becomes the instruction, e.g. "say yes but ask to move it to Friday"
        var hint = _replyText.Trim();
        button.IsEnabled = false;
        CheckedLine.Text = "Drafting a reply...";
        try
        {
            var draft = await _api!.DraftReplyAsync(detail.Thread.Id, hint.Length > 0 ? hint : null);
            if (_detail?.Thread.Id != detail.Thread.Id) return;
            _replyText = draft.Draft;
            if (_replyBox is not null) { _replyBox.Text = draft.Draft; _replyBox.Focus(); _replyBox.CaretIndex = _replyBox.Text.Length; }
            CheckedLine.Text = "Draft ready. Read it and edit before you send; nothing is sent until you press Send.";
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = ex.Message; }
        finally { button.IsEnabled = true; }
    }

    private async Task FindDeadlinesAsync(string threadId)
    {
        _deadlineThread = threadId;
        _deadlines = null;
        _deadlineNote = "Looking for dates in this conversation...";
        RenderPane();
        try
        {
            var found = await _api!.FindDeadlinesAsync(threadId);
            if (_deadlineThread != threadId) return;
            _deadlines = found.Deadlines;
            _deadlineNote = found.Deadlines.Count == 0 ? "No deadlines in this conversation." : "";
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException)
        {
            if (_deadlineThread != threadId) return;
            _deadlineNote = ex.Message;
        }
        if (_selectedId == threadId) RenderPane();
    }

    /// <summary>Suggestions only: each date becomes a reminder when the owner presses Add.</summary>
    private UIElement? DeadlineCard(EmailThreadDetail detail)
    {
        if (_deadlineThread != detail.Thread.Id) return null;
        var stack = new StackPanel();
        var head = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 0, 8) };
        head.Children.Add(new LucideIcon { Icon = "sparkles", Size = 15, Foreground = Res("AccentText"), Margin = new Thickness(0, 0, 8, 0), VerticalAlignment = VerticalAlignment.Center });
        head.Children.Add(new TextBlock { Text = "Deadlines found", FontSize = 13, FontWeight = FontWeights.SemiBold, VerticalAlignment = VerticalAlignment.Center });
        stack.Children.Add(head);
        if (_deadlineNote.Length > 0)
            stack.Children.Add(new TextBlock { Text = _deadlineNote, FontSize = 13, Foreground = Res("Text2"), TextWrapping = TextWrapping.Wrap });
        foreach (var d in _deadlines ?? [])
        {
            if (!DateTimeOffset.TryParse(d.DueAt, CultureInfo.InvariantCulture, DateTimeStyles.None, out var at)) continue;
            var key = detail.Thread.Id + "|" + d.Title + "|" + d.DueAt;
            var row = new DockPanel { Margin = new Thickness(0, 6, 0, 2) };
            var added = _deadlinesAdded.Contains(key);
            var add = Glass(added ? "Added" : "Add reminder", async b =>
            {
                b.IsEnabled = false;
                try
                {
                    await _api!.CreateReminderAsync(d.Title, at, detail.Thread.Id, d.Evidence.Length > 0 ? "\"" + d.Evidence + "\"" : null);
                    _deadlinesAdded.Add(key);
                    b.Content = "Added";
                    _ = LoadRemindersAsync();
                }
                catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = ex.Message; b.IsEnabled = true; }
            });
            add.IsEnabled = !added;
            DockPanel.SetDock(add, Dock.Right);
            row.Children.Add(add);
            var text = new StackPanel { Margin = new Thickness(0, 0, 10, 0) };
            text.Children.Add(new TextBlock { Text = d.Title, FontSize = 14, FontWeight = FontWeights.Medium, TextWrapping = TextWrapping.Wrap });
            text.Children.Add(new TextBlock
            {
                Text = LocalWhen(at.ToLocalTime()) + (d.Evidence.Length > 0 ? "  ·  \"" + d.Evidence + "\"" : ""),
                FontSize = 12, Foreground = Res("Muted"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 2, 0, 0)
            });
            row.Children.Add(text);
            stack.Children.Add(row);
        }
        return new Border
        {
            BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(16), Padding = new Thickness(16, 14, 16, 14), Margin = new Thickness(0, 0, 0, 14),
            Background = Res("Surface"), BorderBrush = Res("Border"), Child = stack
        };
    }
}
