using System.Globalization;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Shapes;
using Nexus.Tray.Models;
using Nexus.Tray.Services;

namespace Nexus.Tray;

/// <summary>Home: one screen that answers "what needs me?" across mail, packages, this PC, servers and security.</summary>
public partial class MainWindow
{
    private NotificationItem? _summary;
    private IReadOnlyList<SecurityEvent> _security = [];
    private string? _askedSummary;
    private bool _summarizing;
    private string _quickReply = "";

    private void RenderHome(int unread)
    {
        var first = _displayName.Split(' ', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault() ?? "";
        SetHeader(Greeting(DateTime.Now) + (first.Length > 0 ? $", {first}" : ""), HomeLine(unread));
        HeaderTools.Children.Add(QuickTile("", "Ask Nexus", "Questions across your data", () => NavAsk.IsChecked = true));
        HeaderTools.Children.Add(QuickTile("", "Remote control", "Screenshot, lock or restart", () => NavControl.IsChecked = true));

        // row 1: the three things that change through the day
        var top = new Grid();
        for (var i = 0; i < 3; i++) top.ColumnDefinitions.Add(new ColumnDefinition());
        AddAt(top, InboxCard(unread), 0);
        AddAt(top, PackagesCard(), 1);
        AddAt(top, PcCard(), 2);
        Rows.Children.Add(top);

        // row 2: what to read (summary, servers, security) beside the mail that is waiting
        var bottom = new Grid();
        bottom.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(2, GridUnitType.Star) });
        bottom.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star), MinWidth = 320 });
        var left = new StackPanel();
        left.Children.Add(SummaryCard());
        var pair = new Grid();
        pair.ColumnDefinitions.Add(new ColumnDefinition());
        pair.ColumnDefinitions.Add(new ColumnDefinition());
        AddAt(pair, ServersCard(), 0);
        AddAt(pair, SecurityCard(), 1);
        left.Children.Add(pair);
        AddAt(bottom, left, 0);
        AddAt(bottom, UnreadCard(), 1);
        Rows.Children.Add(bottom);
    }

    private static string Greeting(DateTime now) => now.Hour switch
    {
        < 5 => "Good evening",
        < 12 => "Good morning",
        < 18 => "Good afternoon",
        _ => "Good evening"
    };

    private string HomeLine(int unread)
    {
        var parts = new List<string>();
        if (unread > 0) parts.Add(unread == 1 ? "1 unread email" : $"{unread} unread emails");
        var moving = _packages.Count(p => p.Status is not ("delivered" or "exception") && !p.IsArchived);
        if (moving > 0) parts.Add(moving == 1 ? "1 package on the way" : $"{moving} packages on the way");
        var down = _servers.Count(s => s.Status != "online");
        if (down > 0) parts.Add(down == 1 ? "1 server needs a look" : $"{down} servers need a look");
        return parts.Count == 0 ? "Welcome back. Nothing needs you right now." : "Welcome back. " + string.Join(", ", parts) + ".";
    }

    private static void AddAt(Grid grid, UIElement child, int column)
    {
        Grid.SetColumn(child, column);
        grid.Children.Add(child);
    }

    // ---------- building blocks ----------

    /// <summary>A home card: title, an open button that jumps to the full view, then the body.</summary>
    private Border HomeCard(string title, Action? open, UIElement body, string? openLabel = null)
    {
        var head = new DockPanel { Margin = new Thickness(0, 0, 0, 14) };
        if (open is not null)
        {
            var b = new Button
            {
                Style = (Style)FindResource("IconButton"),
                Content = "",
                ToolTip = openLabel ?? "Open " + title,
                Width = 34,
                Height = 34
            };
            System.Windows.Automation.AutomationProperties.SetName(b, openLabel ?? "Open " + title);
            b.Click += (_, _) => open();
            DockPanel.SetDock(b, Dock.Right);
            head.Children.Add(b);
        }
        head.Children.Add(new TextBlock { Text = title, FontFamily = (FontFamily)FindResource("Display"), FontSize = 20, VerticalAlignment = VerticalAlignment.Center });
        var stack = new StackPanel();
        stack.Children.Add(head);
        stack.Children.Add(body);
        return new Border { Style = (Style)FindResource("Card"), Child = stack, Margin = new Thickness(0, 0, 14, 14) };
    }

    private UIElement BigNumber(int value, string label)
    {
        var line = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 0, 12) };
        line.Children.Add(new TextBlock { Text = value.ToString(CultureInfo.CurrentCulture), FontFamily = (FontFamily)FindResource("Display"), FontSize = 44, FontWeight = FontWeights.SemiBold });
        line.Children.Add(new TextBlock { Text = label, Foreground = (Brush)FindResource("Text2"), FontSize = 13, VerticalAlignment = VerticalAlignment.Bottom, Margin = new Thickness(10, 0, 0, 10) });
        return line;
    }

    private TextBlock Note(string text, bool wrap = true) => new()
    {
        Text = text,
        Foreground = (Brush)FindResource("Muted"),
        FontSize = 12,
        TextWrapping = wrap ? TextWrapping.Wrap : TextWrapping.NoWrap,
        TextTrimming = TextTrimming.CharacterEllipsis
    };

    private Button QuickTile(string glyph, string title, string sub, Action open)
    {
        var icon = new Border
        {
            Width = 36, Height = 36, CornerRadius = new CornerRadius(10), Margin = new Thickness(0, 0, 12, 0),
            Background = (Brush)FindResource("SurfaceRaised"), BorderBrush = (Brush)FindResource("BorderStrong"), BorderThickness = new Thickness(1),
            Child = new TextBlock { Text = glyph, Style = (Style)FindResource("Icon"), FontSize = 15, HorizontalAlignment = HorizontalAlignment.Center, Foreground = (Brush)FindResource("AccentText") }
        };
        var text = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        text.Children.Add(new TextBlock { Text = title, FontSize = 13, FontWeight = FontWeights.SemiBold });
        text.Children.Add(new TextBlock { Text = sub, FontSize = 11, Foreground = (Brush)FindResource("Muted") });
        var content = new StackPanel { Orientation = Orientation.Horizontal };
        content.Children.Add(icon);
        content.Children.Add(text);
        var b = new Button
        {
            Style = (Style)FindResource("GlassButton"),
            Content = content,
            Height = 56,
            Padding = new Thickness(10, 0, 16, 0),
            Margin = new Thickness(0, 0, 10, 0),
            Background = (Brush)FindResource("Surface"),
            BorderBrush = (Brush)FindResource("Border")
        };
        b.Click += (_, _) => open();
        return b;
    }

    /// <summary>One labelled bar; the widest value fills the track.</summary>
    private UIElement BarRow(string label, int value, int max)
    {
        var fill = new Border { Background = (Brush)FindResource("Ribbon"), CornerRadius = new CornerRadius(3), HorizontalAlignment = HorizontalAlignment.Left };
        var track = new Border { Background = (Brush)FindResource("Track"), CornerRadius = new CornerRadius(3), Height = 6, Child = fill, VerticalAlignment = VerticalAlignment.Center };
        track.SizeChanged += (_, e) => fill.Width = max <= 0 ? 0 : e.NewSize.Width * value / max;
        var row = new Grid { Margin = new Thickness(0, 0, 0, 8) };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(104) });
        row.ColumnDefinitions.Add(new ColumnDefinition());
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(30) });
        var name = new TextBlock { Text = label, FontSize = 12, Foreground = (Brush)FindResource("Text2") };
        var count = new TextBlock { Text = value.ToString(CultureInfo.CurrentCulture), FontSize = 12, HorizontalAlignment = HorizontalAlignment.Right };
        Grid.SetColumn(track, 1);
        Grid.SetColumn(count, 2);
        row.Children.Add(name);
        row.Children.Add(track);
        row.Children.Add(count);
        return row;
    }

    private Ellipse Dot(Tone tone)
    {
        var brush = tone switch
        {
            Tone.Ok => (Brush)FindResource("Healthy"),
            Tone.Warn => (Brush)FindResource("Warning"),
            Tone.Bad => (Brush)FindResource("Critical"),
            Tone.Active => (Brush)FindResource("AccentText"),
            _ => (Brush)FindResource("Offline")
        };
        var dot = new Ellipse { Width = 8, Height = 8, Margin = new Thickness(0, 0, 10, 0), VerticalAlignment = VerticalAlignment.Center };
        if (tone == Tone.Off) { dot.Stroke = brush; dot.StrokeThickness = 1.5; } else dot.Fill = brush;
        return dot;
    }

    private UIElement Line(Tone tone, string title, string meta)
    {
        var text = new StackPanel();
        text.Children.Add(new TextBlock { Text = title, FontSize = 13, FontWeight = FontWeights.Medium, TextTrimming = TextTrimming.CharacterEllipsis });
        if (meta.Length > 0) text.Children.Add(Note(meta, wrap: false));
        var line = new DockPanel { Margin = new Thickness(0, 0, 0, 10) };
        line.Children.Add(Dot(tone));
        line.Children.Add(text);
        return line;
    }

    // ---------- cards ----------

    private UIElement InboxCard(int unread)
    {
        var body = new StackPanel();
        body.Children.Add(BigNumber(unread, unread == 1 ? "unread email" : "unread emails"));
        var byCategory = _threads.Where(t => t.UnreadCount > 0).GroupBy(t => t.Category).Select(g => (g.Key, Count: g.Count())).OrderByDescending(g => g.Count).ToList();
        if (byCategory.Count > 0)
        {
            body.Children.Add(Note("Where the unread mail is"));
            body.Children.Add(new Border { Height = 8 });
            foreach (var (category, count) in byCategory.Take(4)) body.Children.Add(BarRow(Cap(category), count, byCategory[0].Count));
        }
        else body.Children.Add(Note(_accounts.Count == 0 ? "No mail account connected yet. Open the inbox to connect Gmail or Outlook." : "All caught up."));
        if (_accounts.Count > 0)
        {
            var failing = _accounts.Count(a => a.Status is not ("active" or "syncing"));
            body.Children.Add(new Border { Height = 4 });
            body.Children.Add(Note($"{_accounts.Count} account{(_accounts.Count == 1 ? "" : "s")} connected" + (failing > 0 ? $", {failing} need attention" : "")));
        }
        return HomeCard("Inbox", () => NavInbox.IsChecked = true, body);
    }

    private UIElement PackagesCard()
    {
        var active = _packages.Where(p => p.Status != "delivered" && !p.IsArchived)
            .OrderBy(p => p.Status == "out_for_delivery" ? 0 : p.Status == "exception" ? 1 : 2).ToList();
        var body = new StackPanel();
        body.Children.Add(BigNumber(active.Count, "on the way"));
        if (active.Count == 0) body.Children.Add(Note("Nothing in transit. Shipping emails add packages on their own."));
        foreach (var p in active.Take(3))
        {
            var (state, tone) = Tracking.PackageState(p.Status);
            var eta = p.EstimatedDeliveryAt is not null && DateTime.TryParse(p.EstimatedDeliveryAt, out var when)
                ? ", due " + when.ToLocalTime().ToString("ddd d MMM", CultureInfo.CurrentCulture) : "";
            body.Children.Add(Line(tone, Tracking.PackageTitle(p), $"{p.CarrierName}, {state}{eta}"));
        }
        return HomeCard("Packages", () => NavPackages.IsChecked = true, body);
    }

    private UIElement PcCard()
    {
        var host = _hosts.FirstOrDefault();
        var body = new StackPanel();
        if (host is null)
        {
            body.Children.Add(Note("No PC agent paired yet. Pair one from the web console to see live load here."));
            return HomeCard("This PC", () => NavPc.IsChecked = true, body);
        }
        body.Children.Add(Line(host.Status == "online" ? Tone.Ok : Tone.Off, host.Hostname, Cap(host.Status) + LastSeen(host.LastHeartbeatAt)));
        if (host.LatestMetric is { } m)
        {
            var meters = new System.Windows.Controls.Primitives.UniformGrid { Columns = 2 };
            meters.Children.Add(Meter("CPU", m.CpuPct, m.CpuTempC is { } t ? $"{m.CpuPct:0}%  ·  {t:0}°C" : $"{m.CpuPct:0}%", "", compact: true));
            meters.Children.Add(Meter("Memory", Pct(m.RamUsedMb, m.RamTotalMb), $"{Pct(m.RamUsedMb, m.RamTotalMb):0}%", "", compact: true));
            meters.Children.Add(Meter("GPU", m.GpuPct ?? 0, m.GpuPct is null ? "No reading" : $"{m.GpuPct:0}%", "", compact: true));
            meters.Children.Add(Meter("Disk", m.DiskUsedPct, $"{m.DiskUsedPct:0}%", "", compact: true));
            body.Children.Add(meters);
        }
        return HomeCard("This PC", () => NavPc.IsChecked = true, body);
    }

    private UIElement SummaryCard()
    {
        var body = new StackPanel();
        var text = _askedSummary ?? _summary?.Body;
        if (text is null)
            body.Children.Add(Note("Your first morning briefing arrives at 8:00. Ask for one now to see what needs you today."));
        else
        {
            body.Children.Add(new TextBlock { Text = text.Trim(), FontSize = 14, LineHeight = 22, TextWrapping = TextWrapping.Wrap, Foreground = (Brush)FindResource("Text") });
            var when = _askedSummary is not null ? "Written just now" :
                DateTime.TryParse(_summary!.CreatedAt, out var at) ? "Morning briefing, " + at.ToLocalTime().ToString("ddd d MMM, t", CultureInfo.CurrentCulture) : "";
            body.Children.Add(new Border { Height = 10 });
            body.Children.Add(Note(when));
        }
        var ask = Glass(_summarizing ? "Writing..." : "Summarize now", async b => await SummarizeNowAsync(b));
        ask.IsEnabled = !_summarizing;
        ask.HorizontalAlignment = HorizontalAlignment.Left;
        ask.Margin = new Thickness(0, 14, 0, 0);
        body.Children.Add(ask);
        return HomeCard("Today", null, body);
    }

    private async Task SummarizeNowAsync(Button b)
    {
        _summarizing = true;
        b.IsEnabled = false;
        b.Content = "Writing...";
        try
        {
            var reply = await _api!.ChatAsync([new ChatTurn("user",
                "Summarize what needs my attention today: important unread email, packages, my PC and servers. At most 6 short lines, most important first. Do not change anything.")]);
            _askedSummary = reply.Reply;
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = "Could not write a summary: " + ex.Message; }
        finally { _summarizing = false; }
        if (NavOverview.IsChecked == true) RenderView();
    }

    private UIElement ServersCard()
    {
        var body = new StackPanel();
        if (_servers.Count == 0) body.Children.Add(Note("No servers report to Nexus yet."));
        foreach (var s in _servers.Take(5))
        {
            var meta = s.LatestMetric is { } m
                ? $"CPU {m.CpuPct:0}%, RAM {Pct(m.RamUsedMb, m.RamTotalMb):0}%, disk {Pct(m.DiskUsedGb, m.DiskTotalGb):0}%"
                : Cap(s.Status) + LastSeen(s.LastHeartbeatAt);
            var stopped = s.Services.Count(x => x.ActiveState != "active");
            if (stopped > 0) meta += $", {stopped} service{(stopped == 1 ? "" : "s")} stopped";
            body.Children.Add(Line(stopped > 0 && s.Status == "online" ? Tone.Warn : ServerTone(s.Status), s.Name, meta));
        }
        return HomeCard("Servers", () => NavServers.IsChecked = true, body);
    }

    private UIElement SecurityCard()
    {
        var body = new StackPanel();
        if (_security.Count == 0) body.Children.Add(Note("No sign-in or device activity recorded yet."));
        foreach (var e in _security.Take(5))
        {
            var (label, tone) = SecurityLabel(e.EventType);
            var when = DateTime.TryParse(e.CreatedAt, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var at) ? Ago(at) : "";
            body.Children.Add(Line(tone, label, when + (e.IpAddress is { Length: > 0 } ip ? $"  ·  {ip}" : "")));
        }
        return HomeCard("Security", null, body);
    }

    internal static (string Label, Tone Tone) SecurityLabel(string type) => type switch
    {
        "login_failed" => ("Failed sign-in", Tone.Warn),
        "login_2fa_failed" => ("Wrong two-factor code", Tone.Warn),
        "refresh_token_reuse_detected" => ("Stolen session blocked", Tone.Bad),
        "login_succeeded" or "login_succeeded_2fa" => ("Signed in", Tone.Ok),
        "login_password_verified_awaiting_2fa" => ("Password accepted, waiting for code", Tone.Off),
        "logout" => ("Signed out", Tone.Off),
        "mail_account_connected" => ("Mail account connected", Tone.Off),
        "device_paired" => ("Device paired", Tone.Off),
        "device_pairing_initiated" => ("Pairing code created", Tone.Off),
        "device_pairing_failed" => ("Pairing attempt failed", Tone.Warn),
        "device_revoked" => ("Device removed", Tone.Off),
        "session_revoked" => ("Session ended", Tone.Off),
        "totp_enabled" => ("Two-factor turned on", Tone.Ok),
        "totp_secret_rotated" => ("Two-factor key changed", Tone.Off),
        "owner_bootstrapped" => ("Owner account created", Tone.Off),
        _ => (Cap(type), Tone.Off)
    };

    internal static string Ago(DateTime utc)
    {
        var ago = DateTime.UtcNow - utc;
        return ago.TotalMinutes < 1 ? "just now"
            : ago.TotalHours < 1 ? $"{ago.TotalMinutes:0} min ago"
            : ago.TotalDays < 1 ? $"{ago.TotalHours:0} h ago"
            : ago.TotalDays < 7 ? utc.ToLocalTime().ToString("ddd t", CultureInfo.CurrentCulture)
            : utc.ToLocalTime().ToString("d MMM", CultureInfo.CurrentCulture);
    }

    /// <summary>Waiting mail, newest first; the top one can be answered in place.</summary>
    private UIElement UnreadCard()
    {
        var waiting = _threads.Where(t => t.UnreadCount > 0).Take(4).ToList();
        var body = new StackPanel();
        if (waiting.Count == 0) body.Children.Add(Note("No unread mail. New messages show up here as they arrive."));
        for (var i = 0; i < waiting.Count; i++)
        {
            var t = waiting[i];
            var item = new StackPanel();
            var head = new DockPanel();
            head.Children.Add(Avatar(SenderName(t), 36, emphasized: true));
            var chip = CategoryChip(t.Category);
            DockPanel.SetDock(chip, Dock.Right);
            head.Children.Add(chip);
            var who = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            who.Children.Add(new TextBlock { Text = SenderName(t), FontSize = 14, FontWeight = FontWeights.SemiBold, TextTrimming = TextTrimming.CharacterEllipsis });
            who.Children.Add(new TextBlock { Text = t.Subject, FontSize = 12, Foreground = (Brush)FindResource("Muted"), TextTrimming = TextTrimming.CharacterEllipsis });
            head.Children.Add(who);
            item.Children.Add(head);
            item.Children.Add(new TextBlock { Text = t.Snippet, FontSize = 13, Foreground = (Brush)FindResource("Text2"), TextWrapping = TextWrapping.Wrap, MaxHeight = 40, TextTrimming = TextTrimming.CharacterEllipsis, Margin = new Thickness(0, 10, 0, 0) });
            if (i == 0 && SenderAddress(t) is { } address) item.Children.Add(QuickReply(t, address));

            var card = new Border
            {
                Child = item,
                Background = (Brush)FindResource("SurfaceRaised"),
                BorderBrush = (Brush)FindResource("Border"),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(16),
                Padding = new Thickness(14),
                Margin = new Thickness(0, 0, 0, 10),
                Cursor = System.Windows.Input.Cursors.Hand
            };
            var id = t.Id;
            card.MouseLeftButtonUp += async (_, e) =>
            {
                if (e.OriginalSource is DependencyObject d && FindParent<TextBox>(d) is not null) return; // typing in the reply box
                await OpenFromHomeAsync(id);
            };
            body.Children.Add(card);
        }
        var title = waiting.Count > 0 ? $"Waiting on you" : "Mail";
        return HomeCard(title, () => NavInbox.IsChecked = true, body, "Open inbox");
    }

    private UIElement QuickReply(EmailThreadSummary t, string address)
    {
        var box = new TextBox { Style = (Style)FindResource("BareBox"), Text = _quickReply, FontSize = 13 };
        System.Windows.Automation.AutomationProperties.SetName(box, "Quick reply to " + address);
        var hint = new TextBlock { Text = "Quick reply", Foreground = (Brush)FindResource("Muted"), FontSize = 13, VerticalAlignment = VerticalAlignment.Center, IsHitTestVisible = false, Visibility = _quickReply.Length == 0 ? Visibility.Visible : Visibility.Collapsed };
        box.TextChanged += (_, _) => { _quickReply = box.Text; hint.Visibility = box.Text.Length == 0 ? Visibility.Visible : Visibility.Collapsed; };
        var field = new Border
        {
            Background = (Brush)FindResource("InputBg"), BorderBrush = (Brush)FindResource("InputBorder"), BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(12), Height = 40, Padding = new Thickness(12, 0, 12, 0),
            Child = new Grid { Children = { hint, box } }
        };
        var send = new Button { Style = (Style)FindResource("IconButton"), Content = "", ToolTip = "Send reply to " + address, Margin = new Thickness(8, 0, 0, 0) };
        System.Windows.Automation.AutomationProperties.SetName(send, "Send reply");
        send.Click += async (_, _) =>
        {
            if (string.IsNullOrWhiteSpace(_quickReply)) return;
            send.IsEnabled = false;
            try
            {
                await _api!.SendMailAsync(new { replyToThreadId = t.Id, to = new[] { address }, subject = ReplySubject(t.Subject), body = _quickReply.Trim() });
                await _api.UpdateThreadAsync(t.Id, new { isRead = true });
                _quickReply = "";
                CheckedLine.Text = "Reply sent to " + address;
                await RefreshNowAsync();
            }
            catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = "Not sent: " + ex.Message; send.IsEnabled = true; }
        };
        var row = new DockPanel { Margin = new Thickness(0, 12, 0, 0) };
        DockPanel.SetDock(send, Dock.Right);
        row.Children.Add(send);
        row.Children.Add(field);
        return row;
    }

    private async Task OpenFromHomeAsync(string threadId)
    {
        _folder = "inbox";
        _search = null;
        NavInbox.IsChecked = true;
        await SelectThreadAsync(threadId);
    }

    // ---------- people and categories ----------

    private static readonly Regex AngleAddress = new("<([^<>\\s]+@[^<>\\s]+)>", RegexOptions.Compiled);

    internal static string SenderName(EmailThreadSummary t) => DisplayName(t.Participants.FirstOrDefault() ?? "");

    internal static string DisplayName(string from)
    {
        var name = AngleAddress.Replace(from, "").Trim().Trim('"').Trim();
        return name.Length > 0 ? name : from.Trim('<', '>', ' ');
    }

    internal static string? SenderAddress(EmailThreadSummary t) => Address(t.Participants.FirstOrDefault() ?? "");

    internal static string? Address(string from)
    {
        var m = AngleAddress.Match(from);
        if (m.Success) return m.Groups[1].Value;
        var bare = from.Trim();
        return bare.Contains('@') && !bare.Contains(' ') ? bare : null;
    }

    internal static string ReplySubject(string subject) =>
        subject.StartsWith("re:", StringComparison.OrdinalIgnoreCase) ? subject : "Re: " + subject;

    private Grid Avatar(string name, double size, bool emphasized)
    {
        var letter = name.FirstOrDefault(char.IsLetterOrDigit);
        var g = new Grid { Width = size, Height = size, Margin = new Thickness(0, 0, 12, 0), VerticalAlignment = VerticalAlignment.Top };
        g.Children.Add(new Ellipse { Fill = emphasized ? (Brush)FindResource("RibbonDiagonal") : (Brush)FindResource("SurfaceRaised"), Stroke = (Brush)FindResource("BorderStrong"), StrokeThickness = emphasized ? 0 : 1 });
        g.Children.Add(new TextBlock
        {
            Text = letter == default ? "?" : char.ToUpperInvariant(letter).ToString(),
            FontSize = size * 0.42, FontWeight = FontWeights.SemiBold,
            Foreground = emphasized ? Brushes.White : (Brush)FindResource("Text"),
            HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center
        });
        return g;
    }

    private Border CategoryChip(string category) => new()
    {
        Background = (Brush)FindResource("Surface"),
        BorderBrush = (Brush)FindResource("BorderStrong"),
        BorderThickness = new Thickness(1),
        CornerRadius = new CornerRadius(8),
        Padding = new Thickness(8, 2, 8, 2),
        Margin = new Thickness(8, 0, 0, 0),
        VerticalAlignment = VerticalAlignment.Top,
        Child = new TextBlock { Text = Cap(category), FontSize = 11, Foreground = (Brush)FindResource("Text2") }
    };

    private static T? FindParent<T>(DependencyObject child) where T : DependencyObject
    {
        // text runs are not visuals: walk them through the logical tree
        for (var d = child; d is not null; d = d is Visual ? VisualTreeHelper.GetParent(d) : LogicalTreeHelper.GetParent(d))
            if (d is T hit) return hit;
        return null;
    }
}
