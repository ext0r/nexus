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
    private IReadOnlyList<PcAnalyticsBucket> _pcHistory = [];
    private string? _askedSummary;
    private DateTime _askedAt;
    private bool _summarizing;
    private string _quickReply = "";
    private bool? _homeWide;

    /// <summary>The layout of the reference: three chart cards, then a board beside the inbox column.</summary>
    private void RenderHome(int unread)
    {
        var first = _displayName.Split(' ', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault() ?? "";
        SetHeader(first.Length > 0 ? $"Welcome, {first}" : "Welcome", "");

        // quick tiles are added only while they fit beside the title, so they never cover it
        var tiles = new[]
        {
            QuickTile("message-square", "Ask Nexus", "Questions across your data", () => NavAsk.IsChecked = true),
            QuickTile("screen-share", "Remote control", "Screenshot, lock or restart", () => NavControl.IsChecked = true),
            QuickTile("square-pen", "New email", "Write from any account", () => { NavInbox.IsChecked = true; ShowPane(MailPane.Compose); })
        };
        var inf = new Size(double.PositiveInfinity, double.PositiveInfinity);
        ViewTitle.Measure(inf);
        CheckedLine.Measure(inf);
        var room = Panel.ActualWidth > 0 ? Panel.ActualWidth - ViewTitle.DesiredSize.Width - CheckedLine.DesiredSize.Width - 24 : 480;
        foreach (var tile in tiles)
        {
            tile.Measure(inf);
            if ((room -= tile.DesiredSize.Width + tile.Margin.Left) < 0) break;
            HeaderTools.Children.Add(tile);
        }

        // below this width the board and the inbox stack instead of sharing a row
        var wide = Panel.ActualWidth <= 0 || Panel.ActualWidth >= 940;
        if (_homeWide is null)
        {
            var settle = new System.Windows.Threading.DispatcherTimer { Interval = TimeSpan.FromMilliseconds(180) };
            settle.Tick += (_, _) => { settle.Stop(); if (NavOverview.IsChecked == true) RenderView(); };
            Panel.SizeChanged += (_, e) => { if (e.WidthChanged) { settle.Stop(); settle.Start(); } };
        }
        _homeWide = wide;

        // three charts across; in a narrow window two across with the bars full width below
        var top = new Grid { Margin = new Thickness(0, 0, 0, 16) };
        for (var i = 0; i < (wide ? 3 : 2); i++) top.ColumnDefinitions.Add(new ColumnDefinition());
        AddAt(top, InboxChartCard(unread), 0);
        var pc = PcWaveCard(wide);
        if (!wide) ((Border)pc).Margin = new Thickness(0);
        AddAt(top, pc, 1);
        var bars = MailBarsCard();
        if (wide) AddAt(top, bars, 2);
        else
        {
            top.RowDefinitions.Add(new RowDefinition());
            top.RowDefinitions.Add(new RowDefinition());
            ((Border)bars).Margin = new Thickness(0, 16, 0, 0);
            Grid.SetRow(bars, 1);
            Grid.SetColumnSpan(bars, 2);
            top.Children.Add(bars);
        }
        Rows.Children.Add(top);
        Rows.Children.Add(BriefingSection());

        var bottom = new Grid();
        if (wide)
        {
            bottom.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(2, GridUnitType.Star) });
            bottom.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star), MinWidth = 330 });
            AddAt(bottom, TodayBoard(), 0);
            AddAt(bottom, InboxColumn(unread), 1);
        }
        else
        {
            var stack = new StackPanel();
            stack.Children.Add(TodayBoard());
            stack.Children.Add(InboxColumn(unread));
            bottom.Children.Add(stack);
        }
        Rows.Children.Add(bottom);
    }

    private static void AddAt(Grid grid, UIElement child, int column)
    {
        Grid.SetColumn(child, column);
        grid.Children.Add(child);
    }

    // ---------- building blocks ----------

    private Button ExpandButton(string label, Action open)
    {
        var b = new Button { Style = (Style)FindResource("IconButton"), Content = new LucideIcon { Icon = "maximize-2", Size = 20 }, ContentTemplate = null, ToolTip = label, Width = 40, Height = 40 };
        System.Windows.Automation.AutomationProperties.SetName(b, label);
        b.Click += (_, _) => open();
        return b;
    }

    /// <summary>A home card: big title, optional badge, right-side tools, then the body.</summary>
    private Border HomeCard(string title, UIElement body, UIElement? right = null, int? badge = null, double? height = null, Thickness? margin = null)
    {
        var head = new DockPanel { Margin = new Thickness(0, 0, 0, 16) };
        if (right is not null) { DockPanel.SetDock(right, Dock.Right); head.Children.Add(right); }
        var titleRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        titleRow.Children.Add(new TextBlock { Text = title, FontFamily = (FontFamily)FindResource("Display"), FontSize = 25, VerticalAlignment = VerticalAlignment.Center });
        if (badge is > 0) titleRow.Children.Add(CountBadge(badge.Value, violet: true, margin: new Thickness(10, 2, 0, 0)));
        head.Children.Add(titleRow);
        var dock = new DockPanel();
        DockPanel.SetDock(head, Dock.Top);
        dock.Children.Add(head);
        dock.Children.Add(body);
        // soft light on both sides, in the accent's glow colour; it fades out before the rounded corners
        var lit = new Grid();
        var glow = (Color)Application.Current.FindResource("GlowColor");
        lit.Children.Add(SideGlow(glow, left: true));
        lit.Children.Add(SideGlow(glow, left: false));
        lit.Children.Add(dock);
        var card = new Border { Style = (Style)FindResource("Card"), Child = lit, Padding = new Thickness(22, 20, 22, 20), Margin = margin ?? new Thickness(0, 0, 16, 0) };
        if (height is { } h) card.Height = h;
        return card;
    }

    private static Border SideGlow(Color c, bool left)
    {
        var brush = new RadialGradientBrush { Center = new Point(left ? 0 : 1, left ? 0.6 : 0.4), GradientOrigin = new Point(left ? 0 : 1, left ? 0.6 : 0.4), RadiusX = 0.32, RadiusY = 0.48 };
        brush.GradientStops.Add(new GradientStop(Color.FromArgb(0x1A, c.R, c.G, c.B), 0));
        brush.GradientStops.Add(new GradientStop(Color.FromArgb(0x08, c.R, c.G, c.B), 0.55));
        brush.GradientStops.Add(new GradientStop(Color.FromArgb(0, c.R, c.G, c.B), 1));
        brush.Freeze();
        return new Border { Background = brush, Margin = new Thickness(-22, -20, -22, -20), IsHitTestVisible = false };
    }

    private static Border CountBadge(int n, bool violet, Thickness margin) => new()
    {
        // white 12 px text needs 4.5:1: #7A5CE6 measures 4.67, #B5249E 5.66
        Background = violet ? (Brush)Application.Current.FindResource("AccentStrong") : new SolidColorBrush(Color.FromRgb(0xB5, 0x24, 0x9E)),
        CornerRadius = new CornerRadius(6),
        MinWidth = 22, Height = 22,
        Padding = new Thickness(5, 0, 5, 0),
        Margin = margin,
        VerticalAlignment = VerticalAlignment.Center,
        Child = new TextBlock { Text = n.ToString(CultureInfo.CurrentCulture), FontSize = 12, FontWeight = FontWeights.SemiBold, Foreground = Brushes.White, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center }
    };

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
            Width = 34, Height = 34, CornerRadius = new CornerRadius(10), Margin = new Thickness(0, 0, 12, 0),
            Background = new SolidColorBrush(Color.FromRgb(0x22, 0x22, 0x28)), BorderBrush = (Brush)FindResource("Border"), BorderThickness = new Thickness(1),
            Child = new LucideIcon { Icon = glyph, Size = 18, HorizontalAlignment = HorizontalAlignment.Center, Foreground = (Brush)FindResource("Text2") }
        };
        var text = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        text.Children.Add(new TextBlock { Text = title, FontSize = 13, FontWeight = FontWeights.Medium });
        text.Children.Add(new TextBlock { Text = sub, FontSize = 11, Foreground = (Brush)FindResource("Muted"), Margin = new Thickness(0, 1, 0, 0) });
        var content = new StackPanel { Orientation = Orientation.Horizontal };
        content.Children.Add(icon);
        content.Children.Add(text);
        var b = new Button
        {
            Style = (Style)FindResource("GlassButton"), Content = content, Height = 50,
            Padding = new Thickness(8, 0, 18, 0), Margin = new Thickness(10, 0, 0, 0),
            Background = (Brush)FindResource("Surface"), BorderBrush = (Brush)FindResource("Border")
        };
        b.Click += (_, _) => open();
        return b;
    }

    /// <summary>A big figure under a thin coloured rule on its left, as the reference labels its charts.</summary>
    private Border Callout(string value, string label, Brush rule, double height, VerticalAlignment textAt)
    {
        var text = new StackPanel { VerticalAlignment = textAt };
        text.Children.Add(new TextBlock { Text = value, FontFamily = (FontFamily)FindResource("Display"), FontSize = 30, LineHeight = 32 });
        text.Children.Add(new TextBlock { Text = label, FontSize = 12, Foreground = (Brush)FindResource("Text2") });
        return new Border { BorderBrush = rule, BorderThickness = new Thickness(1, 0, 0, 0), Padding = new Thickness(12, 0, 0, 0), Height = height, Child = text, SnapsToDevicePixels = true };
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

    // ---------- row 1: charts ----------

    private UIElement InboxChartCard(int unread)
    {
        var groups = _threads.Where(t => t.UnreadCount > 0).GroupBy(t => t.Category)
            .Select(g => (Name: Cap(g.Key), Count: g.Count())).OrderByDescending(g => g.Count).ToList();
        var total = Math.Max(1, groups.Sum(g => g.Count));
        // two named slices and the rest hatched, like the reference
        var slices = groups.Take(2).ToList();
        var rest = groups.Skip(2).Sum(g => g.Count);
        var fills = new[] { ChartPaint.PrimaryArc, ChartPaint.VioletFill };
        var rules = new Brush[] { new SolidColorBrush(Color.FromRgb(0xD9, 0x46, 0xEF)), new SolidColorBrush(ChartPaint.Violet), new SolidColorBrush(Color.FromRgb(0x9F, 0xB8, 0xB0)) };

        var segments = new List<(double, Brush)>();
        if (rest > 0) segments.Add((rest, ChartPaint.HatchMint));
        for (var i = 0; i < slices.Count; i++) segments.Add((slices[i].Count, fills[i]));

        var legend = new StackPanel { VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(14, 0, 0, 0) };
        var rows = slices.Select((s, i) => (s.Name, s.Count, rules[i])).ToList();
        if (rest > 0) rows.Add(("Other", rest, rules[2]));
        foreach (var (name, count, rule) in rows)
        {
            var c = Callout($"{Math.Round(100.0 * count / total):0}%", name, rule, 54, VerticalAlignment.Center);
            c.Margin = new Thickness(0, 0, 0, 14);
            legend.Children.Add(c);
        }
        if (rows.Count == 0) legend.Children.Add(Callout("0", _accounts.Count == 0 ? "No account yet" : "All caught up", rules[2], 54, VerticalAlignment.Center));

        var body = new Grid();
        body.ColumnDefinitions.Add(new ColumnDefinition());
        body.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var donut = new DonutChart { Segments = segments, Thickness = 36, Margin = new Thickness(0, 0, 0, 6) };
        System.Windows.Automation.AutomationProperties.SetName(donut, $"Unread mail by category: {string.Join(", ", rows.Select(r => $"{r.Item1} {r.Item2}"))}");
        body.Children.Add(donut);
        AddAt(body, legend, 1);
        return HomeCard("Inbox", body, ExpandButton("Open inbox", () => NavInbox.IsChecked = true), unread, 330);
    }

    private UIElement PcWaveCard(bool showHost = true)
    {
        var host = _hosts.FirstOrDefault();
        var m = host?.LatestMetric;
        // a full hour always fills the card: missing buckets at the start become empty slots, not a shorter chart
        const int hourBuckets = 60;
        if (host is null || m is null)
            return HomeCard("This PC", Note(host is null ? "No PC agent paired yet. Pair one from the web console to see live load here." : $"{host.Hostname} has not reported yet."),
                ExpandButton("Open This PC", () => NavPc.IsChecked = true), height: 330);

        var points = _pcHistory.Count > 0 ? _pcHistory : [];
        var pad = Math.Max(0, hourBuckets - points.Count);
        var wave = new WaveChart
        {
            Bars = Enumerable.Repeat<double?>(null, pad).Concat(points.Select(p => p.IsOfflineGap ? null : p.CpuPctAvg)).ToList(),
            Line = Enumerable.Repeat<double?>(null, pad).Concat(points.Select(p => p.IsOfflineGap ? null : p.GpuPctAvg)).ToList(),
            Margin = new Thickness(0, 64, 0, 62)
        };
        System.Windows.Automation.AutomationProperties.SetName(wave, "CPU load over the last hour, with GPU load as a line");

        var body = new Grid();
        body.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(42, GridUnitType.Star) });
        body.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(36, GridUnitType.Star) });
        body.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(22, GridUnitType.Star), MinWidth = 76 });
        Grid.SetColumnSpan(wave, 3);
        body.Children.Add(wave);
        if (points.Count == 0) body.Children.Add(new TextBlock { Text = "History appears after a few minutes", Foreground = (Brush)FindResource("Muted"), FontSize = 12, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center });

        var cpu = Callout($"{m.CpuPct:0}%", m.CpuTempC is { } t ? $"CPU, {t:0}°C" : "CPU", new SolidColorBrush(ChartPaint.Pink), 190, VerticalAlignment.Top);
        cpu.VerticalAlignment = VerticalAlignment.Top;
        AddAt(body, cpu, 1);
        var ram = Callout($"{Pct(m.RamUsedMb, m.RamTotalMb):0}%", "Memory", new SolidColorBrush(Color.FromRgb(0xEE, 0xE8, 0xF4)), 200, VerticalAlignment.Bottom);
        ram.VerticalAlignment = VerticalAlignment.Bottom;
        AddAt(body, ram, 0);
        var gpu = Callout(m.GpuPct is { } g ? $"{g:0}%" : "–", "GPU", new SolidColorBrush(ChartPaint.Violet), 170, VerticalAlignment.Bottom);
        gpu.VerticalAlignment = VerticalAlignment.Bottom;
        AddAt(body, gpu, 2);

        var status = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        status.Children.Add(Dot(host.Status == "online" ? Tone.Ok : Tone.Off));
        status.Margin = new Thickness(12, 0, 0, 0);
        status.Children.Add(new TextBlock { Text = host.Hostname, Foreground = (Brush)FindResource("Muted"), FontSize = 11, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 8, 0), MaxWidth = 116, TextTrimming = TextTrimming.CharacterEllipsis, ToolTip = host.Hostname });
        var right = new StackPanel { Orientation = Orientation.Horizontal };
        if (showHost) right.Children.Add(status);
        right.Children.Add(ExpandButton("Open This PC", () => NavPc.IsChecked = true));
        var pcCard = HomeCard("This PC", body, right, height: 330);
        Outline(pcCard, PcAlert(host));
        if (host.AlertReasons is { Count: > 0 } why) pcCard.ToolTip = string.Join("\n", why);
        return pcCard;
    }

    /// <summary>Threads by the day of their last message over five days: unread solid, read hatched.</summary>
    internal static IReadOnlyList<(string Label, int Value, int Read)> MailByDay(IEnumerable<EmailThreadSummary> threads, DateTime today)
    {
        var days = Enumerable.Range(0, 5).Select(i => today.Date.AddDays(i - 4)).ToList();
        var byDay = threads
            .Select(t => (t, at: DateTime.TryParse(t.LastMessageAt, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var d) ? d.ToLocalTime().Date : DateTime.MinValue))
            .Where(x => x.at >= days[0])
            .ToLookup(x => x.at, x => x.t);
        return days.Select(d => (d.ToString("ddd", CultureInfo.CurrentCulture), byDay[d].Count(t => t.UnreadCount > 0), byDay[d].Count(t => t.UnreadCount == 0))).ToList();
    }

    private UIElement MailBarsCard()
    {
        var bars = MailByDay(_threads, DateTime.Today);
        var chart = new StackBarChart { Bars = bars };
        System.Windows.Automation.AutomationProperties.SetName(chart, "Mail by day: " + string.Join(", ", bars.Select(b => $"{b.Label} {b.Value} unread, {b.Read} read")));
        var key = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        key.Children.Add(new Border { Width = 10, Height = 10, CornerRadius = new CornerRadius(2), Background = ChartPaint.BarFill, Margin = new Thickness(0, 0, 6, 0) });
        key.Children.Add(new TextBlock { Text = "Unread", FontSize = 12, Foreground = (Brush)FindResource("Text2"), Margin = new Thickness(0, 0, 12, 0) });
        key.Children.Add(new Border { Width = 10, Height = 10, CornerRadius = new CornerRadius(2), Background = ChartPaint.HatchSoft, BorderBrush = new SolidColorBrush(Color.FromArgb(0xB0, 0xC4, 0xB5, 0xFD)), BorderThickness = new Thickness(0, 1, 0, 0), Margin = new Thickness(0, 0, 6, 0) });
        key.Children.Add(new TextBlock { Text = "Read", FontSize = 12, Foreground = (Brush)FindResource("Text2") });
        // shortcut: counts come from the 100 most recent threads, enough for five days of personal mail
        return HomeCard("Recent mail", chart, key, height: 330, margin: new Thickness(0));
    }

    // ---------- row 2: the Today board ----------

    private UIElement TodayBoard()
    {
        var moving = _packages.Where(p => p.Status != "delivered" && !p.IsArchived)
            .OrderBy(p => p.Status == "out_for_delivery" ? 0 : p.Status == "exception" ? 1 : 2).ToList();
        var needLook = _servers.Count(s => s.Status != "online" || s.Services.Any(x => x.ActiveState != "active"));

        var tools = new StackPanel { Orientation = Orientation.Horizontal };
        var date = new StackPanel { Orientation = Orientation.Horizontal };
        date.Children.Add(new LucideIcon { Icon = "calendar", Size = 16, Foreground = (Brush)FindResource("Text2"), Margin = new Thickness(0, 0, 10, 0) });
        date.Children.Add(new TextBlock { Text = DateTime.Today.ToString("dddd, d MMMM", CultureInfo.CurrentCulture), FontSize = 14, Foreground = (Brush)FindResource("Text2"), VerticalAlignment = VerticalAlignment.Center });
        tools.Children.Add(new Border
        {
            BorderBrush = (Brush)FindResource("BorderStrong"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(12),
            Padding = new Thickness(14, 0, 16, 0), Height = 44, Child = date
        });

        // reminders get a column only on days they have something due, so the board stays two wide otherwise
        var now = DateTimeOffset.Now;
        var due = _reminders
            .Select(r => (R: r, At: DateTimeOffset.TryParse(r.DueAt, CultureInfo.InvariantCulture, DateTimeStyles.None, out var at) ? at.ToLocalTime() : now))
            .Where(x => x.At.Date <= now.Date)
            .OrderBy(x => x.At).ToList();

        var board = new Grid();
        for (var i = 0; i < (due.Count > 0 ? 3 : 2); i++) board.ColumnDefinitions.Add(new ColumnDefinition());
        board.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        board.RowDefinitions.Add(new RowDefinition());

        AddColumn(board, 0, "Deliveries", moving.Count == 1 ? "1 on the way" : $"{moving.Count} on the way", moving.Count,
            moving.Count == 0 ? [EmptyTask("Nothing in transit. Shipping emails add packages on their own.")] : moving.Take(3).Select(PackageTask).ToList());
        var servers = _servers.Take(2).Select(ServerTask).ToList<UIElement>();
        servers.Add(SecurityTask());
        AddColumn(board, 1, "Servers", needLook == 0 ? "all healthy" : needLook == 1 ? "1 needs a look" : $"{needLook} need a look", needLook > 0 ? needLook : null, servers, pink: true);
        if (due.Count > 0)
        {
            var overdue = due.Count(x => x.At < now);
            AddColumn(board, 2, "Reminders", overdue > 0 ? $"{overdue} overdue" : "due today", due.Count,
                due.Take(3).Select(x => ReminderTask(x.R, x.At, now)).ToList());
        }

        var card = HomeCard("Today", board, tools);
        // the one featured container gets ambient light along its top edge
        var inner = card.Child;
        card.Child = null;
        var layered = new Grid();
        layered.Children.Add(new Border { Background = (Brush)FindResource("AmbientGlow"), Height = 260, VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(-22, -20, -22, 0), CornerRadius = new CornerRadius(20, 20, 0, 0), IsHitTestVisible = false });
        layered.Children.Add(inner);
        card.Child = layered;
        return card;
    }

    private void AddColumn(Grid board, int col, string title, string sub, int? count, IReadOnlyList<UIElement> cards, bool pink = false)
    {
        var last = col == board.ColumnDefinitions.Count - 1;
        var head = new DockPanel { Margin = new Thickness(col == 0 ? 0 : 8, 0, last ? 0 : 8, 0) };
        if (count is > 0) { var b = CountBadge(count.Value, violet: !pink, new Thickness(0)); DockPanel.SetDock(b, Dock.Right); head.Children.Add(b); }
        var text = new StackPanel();
        text.Children.Add(new TextBlock { Text = title, FontSize = 16 });
        text.Children.Add(new TextBlock { Text = sub, FontSize = 12, Foreground = (Brush)FindResource("Muted") });
        head.Children.Add(text);
        var headBox = new Border { BorderBrush = (Brush)FindResource("Border"), BorderThickness = new Thickness(0, 0, 0, 1), Padding = new Thickness(0, 0, 0, 14), Margin = new Thickness(0, 0, 0, 14), Child = head };
        Grid.SetColumn(headBox, col);
        board.Children.Add(headBox);

        var stack = new StackPanel { Margin = new Thickness(col == 0 ? 0 : 6, 0, last ? 0 : 6, 0) };
        foreach (var c in cards) stack.Children.Add(c);
        Grid.SetColumn(stack, col);
        Grid.SetRow(stack, 1);
        board.Children.Add(stack);
    }

    /// <summary>The reference's task card: lit top edge, title, topic line, body, then a footer.</summary>
    private Border TaskCard(string title, string topic, UIElement? body, UIElement? footer, string? badgeGlyph = null, string? badgeLetter = null)
    {
        var head = new DockPanel();
        if (badgeGlyph is not null || badgeLetter is not null)
        {
            var badge = new Grid { Width = 40, Height = 40, Margin = new Thickness(8, 0, 0, 0), VerticalAlignment = VerticalAlignment.Top };
            badge.Children.Add(new Ellipse { Fill = new SolidColorBrush(Color.FromRgb(0xEC, 0xE4, 0xF7)) });
            badge.Children.Add(badgeGlyph is not null
                ? new LucideIcon { Icon = badgeGlyph, Size = 18, Foreground = new SolidColorBrush(Color.FromRgb(0x2A, 0x22, 0x3A)), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center }
                : new TextBlock { Text = badgeLetter, FontSize = 17, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(Color.FromRgb(0x2A, 0x22, 0x3A)), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center });
            DockPanel.SetDock(badge, Dock.Right);
            head.Children.Add(badge);
        }
        var names = new StackPanel();
        names.Children.Add(new TextBlock { Text = title, FontSize = 16, TextWrapping = TextWrapping.Wrap });
        names.Children.Add(new TextBlock { Text = topic, FontSize = 12, Foreground = (Brush)FindResource("Muted"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 2, 0, 0) });
        head.Children.Add(names);

        var stack = new StackPanel();
        stack.Children.Add(head);
        if (body is not null) { if (body is FrameworkElement fe) fe.Margin = new Thickness(0, 14, 0, 0); stack.Children.Add(body); }
        if (footer is not null)
            stack.Children.Add(new Border { BorderBrush = (Brush)FindResource("Border"), BorderThickness = new Thickness(0, 1, 0, 0), Margin = new Thickness(0, 14, 0, 0), Padding = new Thickness(0, 12, 0, 0), Child = footer });

        return new Border
        {
            Child = stack,
            // nested card: one step up from its parent, a 5% hairline
            Background = (Brush)FindResource("SurfaceRaised"),
            BorderBrush = (Brush)FindResource("BorderNested"),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(14),
            Padding = new Thickness(16, 16, 16, 14),
            Margin = new Thickness(0, 0, 0, 12)
        };
    }

    private TextBlock BodyText(string text) => new() { Text = text, FontSize = 13, LineHeight = 19, TextWrapping = TextWrapping.Wrap, Foreground = (Brush)FindResource("Text2") };

    private UIElement EmptyTask(string text) => new Border
    {
        BorderBrush = (Brush)FindResource("Border"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(14),
        Padding = new Thickness(16), Child = Note(text)
    };

    private UIElement FooterCounts(params (string Glyph, string Value, string Label)[] items)
    {
        var row = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right };
        foreach (var (glyph, value, label) in items)
        {
            row.Children.Add(new LucideIcon { Icon = glyph, Size = 16, Foreground = (Brush)FindResource("Text2"), Margin = new Thickness(12, 0, 6, 0), ToolTip = label });
            row.Children.Add(new TextBlock { Text = value, FontSize = 13, Foreground = (Brush)FindResource("Text2"), VerticalAlignment = VerticalAlignment.Center, ToolTip = label });
        }
        return row;
    }

    /// <summary>The AI briefing as its own full-width section: what it says, when it was written, and the button to write a new one.</summary>
    private UIElement BriefingSection()
    {
        var text = _askedSummary ?? _summary?.Body;
        var unread = _threads.Count(t => t.UnreadCount > 0);
        var moving = _packages.Count(p => p.Status != "delivered" && !p.IsArchived);
        var summaryAt = _askedSummary is not null ? _askedAt : DateTime.TryParse(_summary?.CreatedAt, out var at) ? at.ToLocalTime() : (DateTime?)null;

        var tools = new StackPanel { Orientation = Orientation.Horizontal };
        tools.Children.Add(new TextBlock
        {
            Text = summaryAt is { } w ? "Written " + w.ToString("t", CultureInfo.CurrentCulture) : "Not written yet",
            FontSize = 13, Foreground = (Brush)FindResource("Muted"), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 14, 0)
        });
        var ask = new Button { Style = (Style)FindResource("PillButton"), Height = 44, Padding = new Thickness(16, 0, 20, 0), IsEnabled = !_summarizing };
        var askContent = new StackPanel { Orientation = Orientation.Horizontal };
        askContent.Children.Add(new LucideIcon { Icon = "refresh-cw", Size = 15, Foreground = Brushes.White, Margin = new Thickness(0, 0, 10, 0) });
        askContent.Children.Add(new TextBlock { Text = _summarizing ? "Writing..." : "Summarize now", FontSize = 14, Foreground = Brushes.White, VerticalAlignment = VerticalAlignment.Center });
        ask.Content = askContent;
        System.Windows.Automation.AutomationProperties.SetName(ask, "Summarize now");
        ask.Click += async (_, _) => await SummarizeNowAsync();
        tools.Children.Add(ask);

        var body = new DockPanel();
        var counts = FooterCounts(("mail", unread.ToString(CultureInfo.CurrentCulture), "Unread emails"), ("package", moving.ToString(CultureInfo.CurrentCulture), "Packages on the way"));
        if (counts is FrameworkElement cf) { cf.VerticalAlignment = VerticalAlignment.Bottom; cf.Margin = new Thickness(24, 0, 0, 0); }
        DockPanel.SetDock(counts, Dock.Right);
        body.Children.Add(counts);
        var words = BodyText(text?.Trim() ?? "The 8:00 briefing has not arrived yet. Press Summarize now for one.");
        words.FontSize = 14;
        words.LineHeight = 21;
        words.MaxWidth = 820; // a readable line length on a wide window
        words.HorizontalAlignment = HorizontalAlignment.Left;
        body.Children.Add(words);
        return HomeCard("Briefing", body, tools, margin: new Thickness(0, 0, 0, 16));
    }

    internal static int DeliveryProgress(string status) => status switch
    {
        "label_created" or "pending" or "info_received" => 15,
        "in_transit" => 55,
        "out_for_delivery" => 85,
        "exception" => 55,
        "delivered" => 100,
        _ => 30
    };

    private UIElement ReminderTask(ReminderItem r, DateTimeOffset at, DateTimeOffset now)
    {
        var when = at < now ? "Overdue, " + LocalWhen(at) : "Today, " + at.ToString("t", CultureInfo.CurrentCulture);
        var done = Glass("Done", async b =>
        {
            b.IsEnabled = false;
            try { await _api!.UpdateReminderAsync(r.Id, new { done = true }); await LoadRemindersAsync(); }
            catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = ex.Message; b.IsEnabled = true; }
        }, primary: false);
        done.HorizontalAlignment = HorizontalAlignment.Left;
        System.Windows.Automation.AutomationProperties.SetName(done, "Done: " + r.Title);
        var card = TaskCard(r.Title, when, null, done, badgeGlyph: "bell");
        card.Cursor = System.Windows.Input.Cursors.Hand;
        card.ToolTip = "Open Tasks";
        card.MouseLeftButtonUp += (_, e) => { if (e.OriginalSource is DependencyObject d && FindParent<Button>(d) is null) NavTasks.IsChecked = true; };
        return card;
    }

    private UIElement PackageTask(PackageSummary p)
    {
        var (state, _) = Tracking.PackageState(p.Status);
        var eta = p.EstimatedDeliveryAt is not null && DateTime.TryParse(p.EstimatedDeliveryAt, out var when)
            ? "due " + when.ToLocalTime().ToString("ddd d MMM", CultureInfo.CurrentCulture) : "no date yet";
        var pct = DeliveryProgress(p.Status);

        var progress = new StackPanel();
        var labels = new DockPanel();
        var value = new TextBlock { Text = $"{pct}%", FontSize = 12, Foreground = (Brush)FindResource("Text2") };
        DockPanel.SetDock(value, Dock.Right);
        labels.Children.Add(value);
        labels.Children.Add(new TextBlock { Text = state, FontSize = 12, Foreground = (Brush)FindResource("Text2") });
        progress.Children.Add(labels);
        var fill = new Border { Background = (Brush)FindResource("Ribbon"), CornerRadius = new CornerRadius(3), HorizontalAlignment = HorizontalAlignment.Left };
        var track = new Border { Background = (Brush)FindResource("Track"), CornerRadius = new CornerRadius(3), Height = 5, Margin = new Thickness(0, 8, 0, 0), Child = fill };
        track.SizeChanged += (_, e) => fill.Width = e.NewSize.Width * pct / 100;
        progress.Children.Add(track);

        var card = TaskCard(Tracking.PackageTitle(p), $"{p.CarrierName}, {eta}", progress, null,
            badgeLetter: p.CarrierName.Length > 0 ? p.CarrierName[..1].ToUpperInvariant() : "?");
        card.Cursor = System.Windows.Input.Cursors.Hand;
        card.MouseLeftButtonUp += (_, _) => NavPackages.IsChecked = true;
        // the whole card opens the package's timeline
        card.Cursor = System.Windows.Input.Cursors.Hand;
        card.ToolTip = "Open timeline";
        card.MouseLeftButtonUp += async (_, _) => await OpenPackageAsync(p.Id);
        return card;
    }

    private UIElement ServerTask(XccNodeSummary s)
    {
        var list = new StackPanel();
        var services = s.Services.OrderBy(x => x.ActiveState == "active").Take(3).ToList();
        foreach (var svc in services)
        {
            var ok = svc.ActiveState == "active";
            var row = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 0, 8) };
            var ring = new Grid { Width = 18, Height = 18, Margin = new Thickness(0, 0, 10, 0) };
            ring.Children.Add(new Ellipse { Stroke = ok ? (Brush)FindResource("Text2") : (Brush)FindResource("Warning"), StrokeThickness = 1.5 });
            if (ok) ring.Children.Add(new LucideIcon { Icon = "check", Size = 12, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, Foreground = (Brush)FindResource("Text2") });
            row.Children.Add(ring);
            row.Children.Add(new TextBlock { Text = svc.UnitName.Replace(".service", "") + (ok ? "" : $" ({svc.SubState})"), FontSize = 13, VerticalAlignment = VerticalAlignment.Center, TextTrimming = TextTrimming.CharacterEllipsis });
            list.Children.Add(row);
        }
        if (services.Count == 0) list.Children.Add(Note(Cap(s.Status) + LastSeen(s.LastHeartbeatAt)));
        var m = s.LatestMetric;
        var footer = m is null ? null : new TextBlock
        {
            Text = $"CPU {m.CpuPct:0}%  ·  RAM {Pct(m.RamUsedMb, m.RamTotalMb):0}%  ·  Disk {Pct(m.DiskUsedGb, m.DiskTotalGb):0}%",
            FontSize = 12, Foreground = (Brush)FindResource("Text2"), TextWrapping = TextWrapping.Wrap
        };
        var card = TaskCard(s.Name, s.Status == "online" ? "Topic: online" + (s.Location is { Length: > 0 } l ? $", {l}" : "") : "Topic: " + Cap(s.Status) + LastSeen(s.LastHeartbeatAt),
            list, footer, badgeGlyph: "cloud");
        card.Cursor = System.Windows.Input.Cursors.Hand;
        card.MouseLeftButtonUp += (_, _) => NavServers.IsChecked = true;
        Outline(card, ServerAlert(s));
        return card;
    }

    private UIElement SecurityTask()
    {
        var list = new StackPanel();
        foreach (var e in _security.Take(3))
        {
            var (label, tone) = SecurityLabel(e.EventType);
            var when = DateTime.TryParse(e.CreatedAt, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var at) ? Ago(at) : "";
            var row = new DockPanel { Margin = new Thickness(0, 0, 0, 8) };
            row.Children.Add(Dot(tone));
            var whenText = new TextBlock { Text = when, FontSize = 12, Foreground = (Brush)FindResource("Muted"), VerticalAlignment = VerticalAlignment.Center };
            DockPanel.SetDock(whenText, Dock.Right);
            row.Children.Add(whenText);
            row.Children.Add(new TextBlock { Text = label, FontSize = 13, VerticalAlignment = VerticalAlignment.Center, TextTrimming = TextTrimming.CharacterEllipsis });
            list.Children.Add(row);
        }
        if (_security.Count == 0) list.Children.Add(Note("No sign-in or device activity yet."));
        var failed = _security.Count(e => SecurityLabel(e.EventType).Tone is Tone.Warn or Tone.Bad);
        return TaskCard("Security", failed == 0 ? "Topic: nothing unusual" : $"Topic: {failed} failed attempt{(failed == 1 ? "" : "s")}", list, null, badgeGlyph: "shield-check");
    }

    private async Task SummarizeNowAsync()
    {
        if (_summarizing) return;
        _summarizing = true;
        RenderView();
        try
        {
            var b = await _api!.GetBriefingAsync();
            _askedSummary = b.Summary;
            _askedAt = DateTime.Now;
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = "Could not write a summary: " + ex.Message; }
        finally { _summarizing = false; }
        if (NavOverview.IsChecked == true) RenderView();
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

    // ---------- row 2: the inbox column ----------

    private UIElement InboxColumn(int unread)
    {
        var body = new DockPanel();

        var box = new TextBox { Style = (Style)FindResource("BareBox") };
        System.Windows.Automation.AutomationProperties.SetName(box, "Search every account");
        var hint = new TextBlock { Text = "Search", Foreground = (Brush)FindResource("Muted"), FontSize = 14, VerticalAlignment = VerticalAlignment.Center, IsHitTestVisible = false };
        box.TextChanged += (_, _) => hint.Visibility = box.Text.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
        box.KeyDown += async (_, e) =>
        {
            if (e.Key != System.Windows.Input.Key.Enter || string.IsNullOrWhiteSpace(box.Text)) return;
            var q = box.Text;
            NavInbox.IsChecked = true;
            await SearchMailAsync(q);
        };
        var searchRow = new DockPanel { Margin = new Thickness(14, 0, 14, 0) };
        searchRow.Children.Add(new LucideIcon { Icon = "search", Size = 17, Foreground = (Brush)FindResource("Text2"), Margin = new Thickness(0, 0, 12, 0) });
        searchRow.Children.Add(new Grid { Children = { hint, box } });
        var search = new Border
        {
            Background = (Brush)FindResource("InputBg"), BorderBrush = (Brush)FindResource("InputBorder"), BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(12), Height = 48, Margin = new Thickness(0, 0, 0, 14), Child = searchRow
        };
        DockPanel.SetDock(search, Dock.Top);
        body.Children.Add(search);

        var list = new StackPanel();
        var waiting = _threads.Where(t => t.UnreadCount > 0).Take(4).ToList();
        if (waiting.Count == 0) list.Children.Add(EmptyTask("No unread mail. New messages show up here as they arrive."));
        for (var i = 0; i < waiting.Count; i++) list.Children.Add(MailCard(waiting[i], withReply: i == 0));
        body.Children.Add(list);

        return HomeCard("Inbox", body, ExpandButton("Open inbox", () => NavInbox.IsChecked = true), unread, margin: new Thickness(0));
    }

    private UIElement MailCard(EmailThreadSummary t, bool withReply)
    {
        var item = new StackPanel();
        var head = new DockPanel();
        head.Children.Add(Avatar(SenderName(t), 44, emphasized: true, Address(t.Participants.FirstOrDefault() ?? "")));
        var chip = CategoryChip(t.Category);
        DockPanel.SetDock(chip, Dock.Right);
        head.Children.Add(chip);
        var who = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        who.Children.Add(new TextBlock { Text = SenderName(t), FontSize = 15, TextTrimming = TextTrimming.CharacterEllipsis });
        who.Children.Add(new TextBlock { Text = "Topic: " + t.Subject, FontSize = 12, Foreground = (Brush)FindResource("Muted"), TextTrimming = TextTrimming.CharacterEllipsis, Margin = new Thickness(0, 2, 0, 0) });
        head.Children.Add(who);
        item.Children.Add(head);
        item.Children.Add(new TextBlock { Text = SnippetText(t.Snippet), FontSize = 13, LineHeight = 19, Foreground = (Brush)FindResource("Text2"), TextWrapping = TextWrapping.Wrap, MaxHeight = 40, TextTrimming = TextTrimming.CharacterEllipsis, Margin = new Thickness(0, 12, 0, 0) });
        if (withReply && SenderAddress(t) is { } address) item.Children.Add(QuickReply(t, address));

        var card = new Border
        {
            Child = item,
            Background = new LinearGradientBrush(Color.FromRgb(0x1F, 0x1C, 0x24), Color.FromRgb(0x18, 0x17, 0x1C), 90),
            BorderBrush = (Brush)FindResource("Border"),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(14),
            Padding = new Thickness(16),
            Margin = new Thickness(0, 0, 0, 12),
            Cursor = System.Windows.Input.Cursors.Hand
        };
        var id = t.Id;
        card.MouseLeftButtonUp += async (_, e) =>
        {
            if (e.OriginalSource is DependencyObject d && (FindParent<TextBox>(d) is not null || FindParent<Button>(d) is not null)) return; // typing or sending
            await OpenFromHomeAsync(id);
        };
        return card;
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
        var send = new Button { Style = (Style)FindResource("IconButton"), Content = "send-horizontal", ToolTip = "Send reply to " + address, Margin = new Thickness(8, 0, 0, 0) };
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

    private Grid Avatar(string name, double size, bool emphasized, string? address = null)
    {
        var letter = name.FirstOrDefault(char.IsLetterOrDigit);
        var g = new Grid { Width = size, Height = size, Margin = new Thickness(0, 0, 12, 0), VerticalAlignment = VerticalAlignment.Top };
        g.Children.Add(new Ellipse { Fill = emphasized ? (Brush)FindResource("RibbonDiagonal") : (Brush)FindResource("SurfaceRaised"), Stroke = (Brush)FindResource("BorderStrong"), StrokeThickness = emphasized ? 0 : 1 });
        // the sender's own picture when they have one; the initial otherwise
        if (_senderPictures.Get(address) is { } pic)
        {
            ((Ellipse)g.Children[0]).Fill = new ImageBrush(pic) { Stretch = Stretch.UniformToFill };
            return g;
        }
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
        CornerRadius = new CornerRadius(11),
        Padding = new Thickness(9, 3, 10, 3),
        Margin = new Thickness(8, 0, 0, 0),
        VerticalAlignment = VerticalAlignment.Top,
        Child = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            Children =
            {
                new Ellipse { Width = 5, Height = 5, Fill = new SolidColorBrush(ChartPaint.Pink), Margin = new Thickness(0, 0, 6, 0), VerticalAlignment = VerticalAlignment.Center },
                new TextBlock { Text = Cap(category), FontSize = 11, Foreground = (Brush)FindResource("Text2") }
            }
        }
    };

    private static T? FindParent<T>(DependencyObject child) where T : DependencyObject
    {
        // text runs are not visuals: walk them through the logical tree
        for (var d = child; d is not null; d = d is Visual ? VisualTreeHelper.GetParent(d) : LogicalTreeHelper.GetParent(d))
            if (d is T hit) return hit;
        return null;
    }
}
