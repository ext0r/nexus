using System.Diagnostics;
using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Nexus.Tray.Models;
using Nexus.Tray.Services;

namespace Nexus.Tray;

/// <summary>
/// The mail workspace: folders and the thread list on the left, the open thread, a new email
/// or the account list on the right. Only a press on Send ever sends; the assistant cannot.
/// </summary>
public partial class MainWindow
{
    private enum MailPane { Empty, Reader, Compose, Accounts }

    private static readonly (string Key, string Label, string Query)[] Folders =
    [
        ("inbox", "Inbox", "archived=false"),
        ("unread", "Unread", "archived=false&unreadOnly=true"),
        ("starred", "Starred", "starredOnly=true"),
        ("archived", "Archived", "archived=true"),
        ("primary", "Primary", "archived=false&category=primary"),
        ("delivery", "Delivery", "archived=false&category=delivery"),
        ("finance", "Finance", "archived=false&category=finance"),
        ("infrastructure", "Infrastructure", "archived=false&category=infrastructure"),
        ("newsletters", "Newsletters", "archived=false&category=newsletters")
    ];

    private string _folder = "inbox";
    private string? _search;
    private IReadOnlyList<EmailThreadSummary> _wsThreads = [];
    private bool _mailDirty = true;
    private int _loadVersion;
    private string? _selectedId;
    private EmailThreadDetail? _detail;
    private MailPane _pane = MailPane.Empty;

    private StackPanel? _listPanel;
    private Border? _paneHost;
    private WrapPanel? _chips;

    // drafts survive the minute refresh and switching panes
    private string _replyText = "";
    private string _composeTo = "", _composeCc = "", _composeSubject = "", _composeBody = "";
    private string? _composeAccount;

    private void RenderMailWorkspace(int unread)
    {
        SetHeader("Inbox", _accounts.Count == 0 ? "Connect Gmail or Outlook to bring your mail here."
            : unread > 0 ? $"{unread} unread across {_accounts.Count} account{(_accounts.Count == 1 ? "" : "s")}." : "Every connected account, in one place.");
        EnsureWorkspace();
        if (_mailDirty) _ = LoadFolderAsync();
        else RenderList();
        if (_paneHost!.Child is null) RenderPane();
    }

    private void EnsureWorkspace()
    {
        if (_listPanel is not null) return;
        var grid = Workspace;
        // the list gives way first, so the reader keeps a readable width in a small window
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(2, GridUnitType.Star), MinWidth = 280, MaxWidth = 400 });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(16) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(3, GridUnitType.Star), MinWidth = 340 });

        // ----- left: actions, search, folders, list -----
        var left = new DockPanel();
        var tools = new DockPanel { Margin = new Thickness(0, 0, 0, 12) };
        var accounts = new Button { Style = (Style)FindResource("IconButton"), Content = "\uE77B", ToolTip = "Mail accounts" };
        System.Windows.Automation.AutomationProperties.SetName(accounts, "Mail accounts");
        accounts.Click += (_, _) => ShowPane(MailPane.Accounts);
        DockPanel.SetDock(accounts, Dock.Right);
        tools.Children.Add(accounts);
        var compose = Glass("New email", _ => { ShowPane(MailPane.Compose); return Task.CompletedTask; }, primary: true);
        compose.HorizontalAlignment = HorizontalAlignment.Left;
        tools.Children.Add(compose);
        DockPanel.SetDock(tools, Dock.Top);
        left.Children.Add(tools);

        var searchBox = new TextBox { Style = (Style)FindResource("BareBox") };
        System.Windows.Automation.AutomationProperties.SetName(searchBox, "Search every account");
        var hint = new TextBlock { Text = "Search every account", Foreground = (Brush)FindResource("Muted"), FontSize = 14, VerticalAlignment = VerticalAlignment.Center, IsHitTestVisible = false };
        searchBox.TextChanged += (_, _) => hint.Visibility = searchBox.Text.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
        searchBox.KeyDown += async (_, e) =>
        {
            if (e.Key == System.Windows.Input.Key.Enter) await SearchMailAsync(searchBox.Text);
            else if (e.Key == System.Windows.Input.Key.Escape) { searchBox.Clear(); await SearchMailAsync(""); }
        };
        var searchRow = new DockPanel { Margin = new Thickness(12, 0, 12, 0) };
        searchRow.Children.Add(new TextBlock { Text = "\uE721", Style = (Style)FindResource("Icon"), FontSize = 14, Foreground = (Brush)FindResource("Muted"), Margin = new Thickness(0, 0, 10, 0) });
        searchRow.Children.Add(new Grid { Children = { hint, searchBox } });
        var search = new Border
        {
            Background = (Brush)FindResource("InputBg"), BorderBrush = (Brush)FindResource("InputBorder"), BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(12), Height = 42, Margin = new Thickness(0, 0, 0, 12), Child = searchRow
        };
        DockPanel.SetDock(search, Dock.Top);
        left.Children.Add(search);

        _chips = new WrapPanel { Margin = new Thickness(0, 0, 0, 8) };
        foreach (var (key, label, _) in Folders)
        {
            var chip = new RadioButton { Style = (Style)FindResource("Chip"), Content = label, GroupName = "MailFolder", IsChecked = key == _folder, Tag = key };
            chip.Checked += async (_, _) =>
            {
                if (_folder == key && _search is null) return;
                _folder = key;
                _search = null;
                await LoadFolderAsync();
            };
            _chips.Children.Add(chip);
        }
        DockPanel.SetDock(_chips, Dock.Top);
        left.Children.Add(_chips);

        _listPanel = new StackPanel();
        left.Children.Add(new ScrollViewer { Content = _listPanel, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = false, Margin = new Thickness(-6, 0, -6, 0) });

        var leftCard = new Border { Style = (Style)FindResource("Card"), Child = left, Margin = new Thickness(0), Padding = new Thickness(16) };
        grid.Children.Add(leftCard);

        // ----- right: whatever is open -----
        _paneHost = new Border { Style = (Style)FindResource("Card"), Margin = new Thickness(0), Padding = new Thickness(24, 22, 24, 22) };
        Grid.SetColumn(_paneHost, 2);
        grid.Children.Add(_paneHost);
    }

    private async Task LoadFolderAsync()
    {
        if (_api is null) return;
        var version = ++_loadVersion;
        var folder = Folders.FirstOrDefault(f => f.Key == _folder).Query ?? "archived=false";
        try
        {
            var list = (await _api.GetThreadsAsync(_search, folder)).Threads;
            if (version != _loadVersion) return; // a newer folder or search won
            _wsThreads = list;
            _mailDirty = false;
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or System.Text.Json.JsonException)
        {
            CheckedLine.Text = "Could not load mail: " + ex.Message;
        }
        RenderList();
    }

    private async Task SearchMailAsync(string text)
    {
        _search = string.IsNullOrWhiteSpace(text) ? null : text.Trim();
        EnsureWorkspace();
        await LoadFolderAsync();
    }

    private void RenderList()
    {
        if (_listPanel is null || _chips is null) return;
        foreach (RadioButton chip in _chips.Children) chip.IsChecked = _search is null && (string)chip.Tag == _folder;
        _listPanel.Children.Clear();

        if (_search is not null)
        {
            var bar = new DockPanel { Margin = new Thickness(6, 0, 6, 8) };
            var clear = new Button { Style = (Style)FindResource("GhostButton"), Content = "Clear" };
            clear.Click += async (_, _) => await SearchMailAsync("");
            DockPanel.SetDock(clear, Dock.Right);
            bar.Children.Add(clear);
            bar.Children.Add(new TextBlock { Text = $"Results for \u201C{_search}\u201D, archived mail included", Foreground = (Brush)FindResource("Text2"), FontSize = 12, VerticalAlignment = VerticalAlignment.Center, TextWrapping = TextWrapping.Wrap });
            _listPanel.Children.Add(bar);
        }

        if (_wsThreads.Count == 0)
        {
            var label = Folders.FirstOrDefault(f => f.Key == _folder).Label ?? "Inbox";
            _listPanel.Children.Add(EmptyRow(
                _search is not null ? $"Nothing matches \u201C{_search}\u201D in any account."
                : _accounts.Count == 0 ? "No mail account yet. Use the accounts button above to connect Gmail or Outlook."
                : _folder == "inbox" ? "Your inbox is empty." : $"Nothing in {label}."));
            return;
        }

        foreach (var t in _wsThreads) _listPanel.Children.Add(ThreadItem(t));
    }

    private Button ThreadItem(EmailThreadSummary t)
    {
        var unread = t.UnreadCount > 0;
        var name = SenderName(t);
        var time = DateTime.TryParse(t.LastMessageAt, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var at) ? ShortTime(at) : "";

        var top = new DockPanel();
        var right = new StackPanel { Orientation = Orientation.Horizontal };
        if (t.IsStarred) right.Children.Add(new TextBlock { Text = "\uE735", Style = (Style)FindResource("Icon"), FontSize = 11, Foreground = (Brush)FindResource("AccentText"), Margin = new Thickness(0, 0, 6, 0) });
        right.Children.Add(new TextBlock { Text = time, FontSize = 11, Foreground = unread ? (Brush)FindResource("Text") : (Brush)FindResource("Muted") });
        DockPanel.SetDock(right, Dock.Right);
        top.Children.Add(right);
        if (unread) top.Children.Add(new System.Windows.Shapes.Ellipse { Width = 7, Height = 7, Fill = (Brush)FindResource("AccentText"), Margin = new Thickness(0, 0, 7, 0), VerticalAlignment = VerticalAlignment.Center, ToolTip = "Unread" });
        top.Children.Add(new TextBlock { Text = name, FontSize = 14, FontWeight = unread ? FontWeights.SemiBold : FontWeights.Normal, TextTrimming = TextTrimming.CharacterEllipsis });

        var text = new StackPanel();
        text.Children.Add(top);
        text.Children.Add(new TextBlock { Text = t.Subject, FontSize = 13, Margin = new Thickness(0, 3, 0, 0), Foreground = unread ? (Brush)FindResource("Text") : (Brush)FindResource("Text2"), TextTrimming = TextTrimming.CharacterEllipsis });
        text.Children.Add(new TextBlock { Text = t.Snippet, FontSize = 12, Margin = new Thickness(0, 2, 0, 0), Foreground = (Brush)FindResource("Muted"), TextTrimming = TextTrimming.CharacterEllipsis });

        var row = new DockPanel();
        row.Children.Add(Avatar(name, 38, emphasized: unread));
        row.Children.Add(text);

        var b = new Button { Style = (Style)FindResource("ListItem"), Content = row, Tag = t.Id == _selectedId ? "selected" : null };
        System.Windows.Automation.AutomationProperties.SetName(b, $"{(unread ? "Unread. " : "")}{name}: {t.Subject}");
        b.Click += async (_, _) => await SelectThreadAsync(t.Id);
        return b;
    }

    private static string ShortTime(DateTime utc)
    {
        var local = utc.ToLocalTime();
        return local.Date == DateTime.Today ? local.ToString("t", CultureInfo.CurrentCulture)
            : (DateTime.Today - local.Date).TotalDays < 7 ? local.ToString("ddd", CultureInfo.CurrentCulture)
            : local.ToString("d MMM", CultureInfo.CurrentCulture);
    }

    private async Task SelectThreadAsync(string id)
    {
        EnsureWorkspace();
        if (_selectedId != id) _replyText = "";
        _selectedId = id;
        _detail = null;
        ShowPane(MailPane.Reader);
        RenderList();
        try
        {
            var detail = await _api!.GetThreadAsync(id);
            if (_selectedId != id) return;
            _detail = detail;
            if (detail.Thread.UnreadCount > 0)
            {
                await _api.UpdateThreadAsync(id, new { isRead = true });
                _wsThreads = _wsThreads.Select(t => t.Id == id ? t with { UnreadCount = 0 } : t).ToList();
                _threads = _threads.Select(t => t.Id == id ? t with { UnreadCount = 0 } : t).ToList();
                var unread = _threads.Count(t => t.UnreadCount > 0);
                InboxBadge.Visibility = unread > 0 ? Visibility.Visible : Visibility.Collapsed;
                InboxBadgeText.Text = unread.ToString(CultureInfo.CurrentCulture);
                RenderList();
            }
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or System.Text.Json.JsonException)
        {
            CheckedLine.Text = "Could not open that email: " + ex.Message;
        }
        if (_selectedId == id) RenderPane();
    }

    private void ShowPane(MailPane pane)
    {
        _pane = pane;
        if (pane != MailPane.Reader) { _selectedId = null; RenderList(); }
        RenderPane();
    }

    private void RenderPane()
    {
        if (_paneHost is null) return;
        _paneHost.Child = _pane switch
        {
            MailPane.Reader => ReaderPane(),
            MailPane.Compose => ComposePane(),
            MailPane.Accounts => AccountsPane(),
            _ => EmptyPane()
        };
        Motion.SlideIn(_paneHost.Child);
    }

    // ---------- panes ----------

    private UIElement EmptyPane()
    {
        var stack = new StackPanel { VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Center, MaxWidth = 360 };
        stack.Children.Add(new TextBlock { Text = "\uE715", Style = (Style)FindResource("Icon"), FontSize = 40, Foreground = (Brush)FindResource("Muted"), HorizontalAlignment = HorizontalAlignment.Center });
        stack.Children.Add(new TextBlock { Text = "Pick an email to read it", FontFamily = (FontFamily)FindResource("Display"), FontSize = 22, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 16, 0, 6) });
        stack.Children.Add(new TextBlock
        {
            Text = "Search covers every connected account, archived mail included. Press Ctrl+K from anywhere to search.",
            Foreground = (Brush)FindResource("Text2"), FontSize = 13, TextWrapping = TextWrapping.Wrap, TextAlignment = TextAlignment.Center
        });
        return stack;
    }

    private UIElement ReaderPane()
    {
        var thread = _wsThreads.FirstOrDefault(t => t.Id == _selectedId) ?? _detail?.Thread;
        if (_detail is null || thread is null)
            return new TextBlock { Text = "Opening...", Foreground = (Brush)FindResource("Muted"), FontSize = 13 };
        var detail = _detail;

        var dock = new DockPanel();

        // header
        var head = new StackPanel { Margin = new Thickness(0, 0, 0, 14) };
        head.Children.Add(new TextBlock { Text = detail.Thread.Subject, FontFamily = (FontFamily)FindResource("Display"), FontSize = 24, FontWeight = FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap });
        var meta = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 8, 0, 0) };
        var chip = CategoryChip(detail.Thread.Category);
        chip.Margin = new Thickness(0, 0, 8, 0);
        meta.Children.Add(chip);
        meta.Children.Add(new TextBlock { Text = detail.Messages.Count == 1 ? "1 message" : $"{detail.Messages.Count} messages", Foreground = (Brush)FindResource("Muted"), FontSize = 12, VerticalAlignment = VerticalAlignment.Center });
        head.Children.Add(meta);

        var actions = new WrapPanel { Margin = new Thickness(0, 14, 0, 0) };
        actions.Children.Add(ActionButton("\uE734", detail.Thread.IsStarred ? "Unstar" : "Star", async () => await FlagAsync(new { isStarred = !detail.Thread.IsStarred }, reopen: true)));
        var archived = _folder == "archived" && _search is null;
        actions.Children.Add(ActionButton("\uE7B8", archived ? "Move to inbox" : "Archive", async () => await FlagAsync(new { isArchived = !archived }, reopen: false)));
        actions.Children.Add(ActionButton("\uE715", "Mark unread", async () => await FlagAsync(new { isRead = false }, reopen: false)));
        actions.Children.Add(ActionButton("\uE74D", "Delete", DeleteSelectedAsync));
        head.Children.Add(actions);
        DockPanel.SetDock(head, Dock.Top);
        dock.Children.Add(head);

        // reply box at the bottom
        var to = ReplyAddress(detail);
        var replyArea = new StackPanel { Margin = new Thickness(0, 14, 0, 0) };
        if (to is not null)
        {
            var box = MultiLine(_replyText, "Write a reply", 96, v => _replyText = v);
            replyArea.Children.Add(box);
            var send = Glass("Send reply", async b => await SendReplyAsync(b, detail, to), primary: true);
            var row = new DockPanel { Margin = new Thickness(0, 10, 0, 0) };
            DockPanel.SetDock(send, Dock.Right);
            send.Margin = new Thickness(0);
            row.Children.Add(send);
            row.Children.Add(new TextBlock { Text = "To " + to, Foreground = (Brush)FindResource("Muted"), FontSize = 12, VerticalAlignment = VerticalAlignment.Center, TextTrimming = TextTrimming.CharacterEllipsis });
            replyArea.Children.Add(row);
        }
        else replyArea.Children.Add(Note("This email has no address to reply to."));
        DockPanel.SetDock(replyArea, Dock.Bottom);
        dock.Children.Add(replyArea);

        // the conversation
        var messages = new StackPanel();
        foreach (var m in detail.Messages) messages.Children.Add(MessageCard(m));
        dock.Children.Add(new ScrollViewer { Content = messages, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = false });
        return dock;
    }

    private Button ActionButton(string glyph, string label, Func<Task> run)
    {
        var content = new StackPanel { Orientation = Orientation.Horizontal };
        content.Children.Add(new TextBlock { Text = glyph, Style = (Style)FindResource("Icon"), FontSize = 13, Margin = new Thickness(0, 0, 8, 0) });
        content.Children.Add(new TextBlock { Text = label, VerticalAlignment = VerticalAlignment.Center });
        var b = new Button { Style = (Style)FindResource("GlassButton"), Content = content, Margin = new Thickness(0, 0, 8, 8), Height = 36, Padding = new Thickness(12, 0, 14, 0) };
        System.Windows.Automation.AutomationProperties.SetName(b, label);
        b.Click += async (_, _) =>
        {
            b.IsEnabled = false;
            try { await run(); } finally { b.IsEnabled = true; }
        };
        return b;
    }

    private UIElement MessageCard(EmailMessage m)
    {
        var when = DateTime.TryParse(m.ReceivedAt, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var at)
            ? at.ToLocalTime().ToString("ddd d MMM yyyy, t", CultureInfo.CurrentCulture) : "";
        var name = DisplayName(m.FromAddr);
        var address = Address(m.FromAddr);

        var head = new DockPanel { Margin = new Thickness(0, 0, 0, 12) };
        head.Children.Add(Avatar(name, 36, emphasized: false));
        var whenText = new TextBlock { Text = when, FontSize = 12, Foreground = (Brush)FindResource("Muted"), VerticalAlignment = VerticalAlignment.Top };
        DockPanel.SetDock(whenText, Dock.Right);
        head.Children.Add(whenText);
        var who = new StackPanel();
        who.Children.Add(new TextBlock { Text = name, FontSize = 14, FontWeight = FontWeights.SemiBold, TextTrimming = TextTrimming.CharacterEllipsis });
        var sub = (address is not null && address != name ? address : "") + (m.ToAddrs.Count > 0 ? (address is not null && address != name ? "  \u00B7  " : "") + "to " + string.Join(", ", m.ToAddrs.Select(DisplayName)) : "");
        who.Children.Add(new TextBlock { Text = sub, FontSize = 12, Foreground = (Brush)FindResource("Muted"), TextTrimming = TextTrimming.CharacterEllipsis });
        head.Children.Add(who);

        var stack = new StackPanel();
        stack.Children.Add(head);
        stack.Children.Add(new TextBox
        {
            Text = CleanBody(m.BodyText),
            HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
            IsReadOnly = true,
            TextWrapping = TextWrapping.Wrap,
            Style = (Style)FindResource("BareBox"),
            Foreground = (Brush)FindResource("Text2"),
            FontSize = 14,
            Height = double.NaN
        });
        var extras = new WrapPanel { Margin = new Thickness(0, 12, 0, 0) };
        if (m.BodyHtmlSanitized is { Length: > 0 } html)
            extras.Children.Add(ActionButton("\uE8A7", "View formatted", () => { OpenHtml(m.Id, html); return Task.CompletedTask; }));
        foreach (var a in m.Attachments)
        {
            var att = a;
            extras.Children.Add(ActionButton("\uE723", $"{att.Filename} ({SizeLabel(att.SizeBytes)})", async () => await SaveAttachmentAsync(att)));
        }
        if (extras.Children.Count > 0) stack.Children.Add(extras);

        return new Border
        {
            Child = stack,
            Background = (Brush)FindResource("SurfaceRaised"),
            BorderBrush = (Brush)FindResource("Border"),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(16),
            Padding = new Thickness(18, 16, 18, 16),
            Margin = new Thickness(0, 0, 6, 12)
        };
    }

    /// <summary>Drops newsletter preheader padding (invisible characters) and runs of blank lines.</summary>
    internal static string CleanBody(string text)
    {
        var visible = System.Text.RegularExpressions.Regex.Replace(text, "[͏​-‍­﻿]", "");
        visible = System.Text.RegularExpressions.Regex.Replace(visible, "[ \t ]+\r?\n", "\n");
        return System.Text.RegularExpressions.Regex.Replace(visible, "\n{3,}", "\n\n").Trim();
    }

    internal static string SizeLabel(long bytes) => bytes >= 1024 * 1024 ? $"{bytes / 1048576.0:0.0} MB" : $"{Math.Max(1, bytes / 1024)} KB";

    /// <summary>Who a reply goes to: the last sender, unless that was me, then whoever I last wrote to.</summary>
    private string? ReplyAddress(EmailThreadDetail detail)
    {
        var mine = _accounts.Select(a => a.EmailAddress).ToHashSet(StringComparer.OrdinalIgnoreCase);
        foreach (var m in detail.Messages.Reverse())
        {
            var from = Address(m.FromAddr);
            if (from is not null && !mine.Contains(from)) return from;
            var to = m.ToAddrs.Select(Address).FirstOrDefault(x => x is not null && !mine.Contains(x));
            if (to is not null) return to;
        }
        return null;
    }

    private UIElement ComposePane()
    {
        var sendable = _accounts.Where(a => a.Provider is "gmail" or "outlook").ToList();
        if (_composeAccount is null || sendable.All(a => a.Id != _composeAccount)) _composeAccount = sendable.FirstOrDefault()?.Id;

        var dock = new DockPanel();
        var head = new StackPanel();
        head.Children.Add(new TextBlock { Text = "New email", FontFamily = (FontFamily)FindResource("Display"), FontSize = 24, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 14) });
        if (sendable.Count == 0)
        {
            head.Children.Add(Note("Connect a Gmail or Outlook account to send. IMAP accounts are read-only in Nexus."));
            DockPanel.SetDock(head, Dock.Top);
            dock.Children.Add(head);
            return dock;
        }

        head.Children.Add(new TextBlock { Text = "From", Style = (Style)FindResource("FieldLabel"), Margin = new Thickness(0, 0, 0, 6) });
        var from = new WrapPanel();
        foreach (var a in sendable)
        {
            var id = a.Id;
            var chip = new RadioButton { Style = (Style)FindResource("Chip"), Content = a.EmailAddress, GroupName = "ComposeFrom", IsChecked = id == _composeAccount };
            chip.Checked += (_, _) => _composeAccount = id;
            from.Children.Add(chip);
        }
        head.Children.Add(from);
        head.Children.Add(LabelledField("To", _composeTo, v => _composeTo = v, "Separate several addresses with commas"));
        head.Children.Add(LabelledField("Cc", _composeCc, v => _composeCc = v, "Optional"));
        head.Children.Add(LabelledField("Subject", _composeSubject, v => _composeSubject = v, null));
        DockPanel.SetDock(head, Dock.Top);
        dock.Children.Add(head);

        var buttons = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 12, 0, 0) };
        var send = Glass("Send", async b => await SendNewAsync(b), primary: true);
        buttons.Children.Add(send);
        var discard = new Button { Style = (Style)FindResource("GhostButton"), Content = "Discard" };
        discard.Click += (_, _) => { _composeTo = _composeCc = _composeSubject = _composeBody = ""; ShowPane(MailPane.Empty); };
        buttons.Children.Add(discard);
        DockPanel.SetDock(buttons, Dock.Bottom);
        dock.Children.Add(buttons);

        var body = MultiLine(_composeBody, "Write your email", double.NaN, v => _composeBody = v);
        body.Margin = new Thickness(0, 14, 0, 0);
        dock.Children.Add(body);
        return dock;
    }

    private UIElement LabelledField(string label, string value, Action<string> changed, string? tip)
    {
        var stack = new StackPanel();
        stack.Children.Add(new TextBlock { Text = label, Style = (Style)FindResource("FieldLabel") });
        var box = new TextBox { Text = value, ToolTip = tip };
        System.Windows.Automation.AutomationProperties.SetName(box, label);
        box.TextChanged += (_, _) => changed(box.Text);
        stack.Children.Add(box);
        return stack;
    }

    /// <summary>A framed multi-line editor; fixed height, or filling its space when height is NaN.</summary>
    private Border MultiLine(string value, string placeholder, double height, Action<string> changed)
    {
        var box = new TextBox { Style = (Style)FindResource("BareArea"), Text = value };
        System.Windows.Automation.AutomationProperties.SetName(box, placeholder);
        var hint = new TextBlock { Text = placeholder, Foreground = (Brush)FindResource("Muted"), FontSize = 14, IsHitTestVisible = false, Margin = new Thickness(3, 1, 0, 0), Visibility = value.Length == 0 ? Visibility.Visible : Visibility.Collapsed };
        box.TextChanged += (_, _) => { changed(box.Text); hint.Visibility = box.Text.Length == 0 ? Visibility.Visible : Visibility.Collapsed; };
        var frame = new Border
        {
            Background = (Brush)FindResource("InputBg"), BorderBrush = (Brush)FindResource("InputBorder"), BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(12), Padding = new Thickness(12, 10, 12, 10),
            Child = new Grid { Children = { hint, box } }
        };
        if (!double.IsNaN(height)) frame.Height = height;
        box.GotKeyboardFocus += (_, _) => frame.BorderBrush = (Brush)FindResource("AccentText");
        box.LostKeyboardFocus += (_, _) => frame.BorderBrush = (Brush)FindResource("InputBorder");
        return frame;
    }

    private UIElement AccountsPane()
    {
        var stack = new StackPanel();
        stack.Children.Add(new TextBlock { Text = "Mail accounts", FontFamily = (FontFamily)FindResource("Display"), FontSize = 24, FontWeight = FontWeights.SemiBold });
        stack.Children.Add(new TextBlock
        {
            Text = "Connect as many as you like. Your phone only gets a push for email the AI judges urgent.",
            Foreground = (Brush)FindResource("Text2"), FontSize = 13, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 6, 0, 16)
        });
        var connect = new WrapPanel { Margin = new Thickness(0, 0, 0, 16) };
        connect.Children.Add(Glass("Connect Gmail", async b => await ConnectMailAsync(b, "gmail"), primary: true));
        connect.Children.Add(Glass("Connect Outlook", async b => await ConnectMailAsync(b, "outlook")));
        stack.Children.Add(connect);

        var list = Card();
        if (_accounts.Count == 0) list.Children.Add(EmptyRow("No accounts yet."));
        foreach (var a in _accounts)
        {
            var tone = a.Status switch { "active" => Tone.Ok, "syncing" => Tone.Active, "needs_reauth" => Tone.Warn, _ => Tone.Bad };
            var meta = $"{Cap(a.Provider)}, {AccountState(a.Status)}" + (a.LastError is { Length: > 0 } err && tone != Tone.Ok ? $": {err}" : "")
                + (a.Provider == "imap" ? ". Read-only" : "");
            var id = a.Id;
            list.Children.Add(Row(tone, a.EmailAddress, meta, null,
                action: ("Sync now", async b => { await _api!.SyncMailAccountAsync(id); b.Content = "Syncing"; })));
        }
        stack.Children.Add((UIElement)list.Parent);
        return new ScrollViewer { Content = stack, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = false };
    }

    // ---------- actions ----------

    private async Task FlagAsync(object patch, bool reopen)
    {
        if (_selectedId is not { } id) return;
        try
        {
            await _api!.UpdateThreadAsync(id, patch);
            if (reopen) _detail = await _api.GetThreadAsync(id);
            else { _selectedId = null; _detail = null; _pane = MailPane.Empty; }
            await LoadFolderAsync();
            RenderPane();
            _ = RefreshNowAsync();
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = ex.Message; }
    }

    private async Task DeleteSelectedAsync()
    {
        if (_selectedId is not { } id || _detail is null) return;
        var answer = MessageBox.Show(this, $"Move \u201C{_detail.Thread.Subject}\u201D to the trash in your mail account?\nYou can still restore it there.",
            "Delete email", MessageBoxButton.OKCancel, MessageBoxImage.Question, MessageBoxResult.Cancel);
        if (answer != MessageBoxResult.OK) return;
        try
        {
            await _api!.DeleteThreadAsync(id);
            _wsThreads = _wsThreads.Where(t => t.Id != id).ToList();
            _selectedId = null;
            _detail = null;
            ShowPane(MailPane.Empty);
            CheckedLine.Text = "Moved to trash";
            _ = RefreshNowAsync();
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = "Not deleted: " + ex.Message; }
    }

    private async Task SendReplyAsync(Button button, EmailThreadDetail detail, string to)
    {
        if (string.IsNullOrWhiteSpace(_replyText)) { CheckedLine.Text = "Write a reply first."; return; }
        button.IsEnabled = false;
        try
        {
            await _api!.SendMailAsync(new { replyToThreadId = detail.Thread.Id, to = new[] { to }, subject = ReplySubject(detail.Thread.Subject), body = _replyText.Trim() });
            _replyText = "";
            CheckedLine.Text = "Reply sent to " + to;
            RenderPane();
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = "Not sent: " + ex.Message; }
        finally { button.IsEnabled = true; }
    }

    internal static IReadOnlyList<string> SplitAddresses(string text) =>
        text.Split([',', ';', ' ', '\n', '\r', '\t'], StringSplitOptions.RemoveEmptyEntries).Select(a => a.Trim('<', '>')).ToList();

    private async Task SendNewAsync(Button button)
    {
        var to = SplitAddresses(_composeTo);
        var cc = SplitAddresses(_composeCc);
        if (_composeAccount is null) { CheckedLine.Text = "Choose an account to send from."; return; }
        if (to.Count == 0) { CheckedLine.Text = "Add at least one address in To."; return; }
        if (to.Concat(cc).FirstOrDefault(a => !a.Contains('@')) is { } bad) { CheckedLine.Text = $"\u201C{bad}\u201D is not an email address."; return; }
        button.IsEnabled = false;
        try
        {
            await _api!.SendMailAsync(new { accountId = _composeAccount, to, cc, subject = _composeSubject.Trim(), body = _composeBody });
            CheckedLine.Text = "Sent to " + string.Join(", ", to);
            _composeTo = _composeCc = _composeSubject = _composeBody = "";
            ShowPane(MailPane.Empty);
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = "Not sent: " + ex.Message; button.IsEnabled = true; }
    }

    // the server already sanitized it (no scripts); the browser shows it as the sender laid it out
    private static void OpenHtml(string messageId, string html)
    {
        var path = System.IO.Path.Combine(System.IO.Path.GetTempPath(), $"nexus-mail-{messageId}.html");
        System.IO.File.WriteAllText(path, "<!DOCTYPE html><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"script-src 'none'\">" + html);
        Process.Start(new ProcessStartInfo(path) { UseShellExecute = true });
    }

    private async Task SaveAttachmentAsync(EmailAttachment a)
    {
        try
        {
            var bytes = await _api!.DownloadAttachmentAsync(a.Id);
            var folder = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
            var name = string.Concat(a.Filename.Split(System.IO.Path.GetInvalidFileNameChars()));
            if (name.Length == 0) name = "attachment";
            var path = System.IO.Path.Combine(folder, name);
            for (var i = 1; System.IO.File.Exists(path); i++)
                path = System.IO.Path.Combine(folder, $"{System.IO.Path.GetFileNameWithoutExtension(name)} ({i}){System.IO.Path.GetExtension(name)}");
            await System.IO.File.WriteAllBytesAsync(path, bytes);
            // shows the file in Explorer instead of running it: attachments are untrusted
            Process.Start(new ProcessStartInfo("explorer.exe", $"/select,\"{path}\"") { UseShellExecute = true });
            CheckedLine.Text = "Saved to Downloads: " + System.IO.Path.GetFileName(path);
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or System.IO.IOException) { CheckedLine.Text = ex.Message; }
    }
}
