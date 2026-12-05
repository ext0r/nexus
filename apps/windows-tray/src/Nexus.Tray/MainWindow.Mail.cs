using System.Diagnostics;
using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Shapes;
using Nexus.Tray.Models;
using Nexus.Tray.Services;

namespace Nexus.Tray;

/// <summary>
/// The mail workspace: the sectioned thread list on the left, and on the right a toolbar over the open
/// thread (AI summary, then each message as the sender laid it out), a new email or the account list.
/// Only a press on Send ever sends; the summary model has no tools.
/// </summary>
public partial class MainWindow
{
    private enum MailPane { Empty, Reader, Compose, Accounts }

    // quick filters sit as chips; the rest of the folders live in the folder menu
    private static readonly (string Key, string Label, string Query, bool Chip, string Tip)[] Folders =
    [
        ("inbox", "All", "archived=false", true, "Everything in the inbox"),
        ("foryou", "For You", "archived=false&category=primary", true, "Mail from people: no newsletters, deliveries or alerts"),
        ("reply", "Needs Reply", "archived=false&needsReply=true", true, "Mail from people where the last word is not yours"),
        ("unread", "Unread", "archived=false&unreadOnly=true", true, "Only unread conversations"),
        ("starred", "Starred", "starredOnly=true", false, ""),
        ("archived", "Archived", "archived=true", false, ""),
        ("snoozed", "Snoozed", "archived=false&snoozed=true", false, ""),
        ("delivery", "Deliveries", "archived=false&category=delivery", false, ""),
        ("finance", "Finance", "archived=false&category=finance", false, ""),
        ("infrastructure", "Infrastructure", "archived=false&category=infrastructure", false, ""),
        ("newsletters", "Newsletters", "archived=false&category=newsletters", false, "")
    ];

    private string _folder = "inbox";
    private string? _search;
    private IReadOnlyList<EmailThreadSummary> _wsThreads = [];
    private bool _mailDirty = true;
    private bool _animateList;
    private int _loadVersion;
    private string? _selectedId;
    private EmailThreadDetail? _detail;
    private MailPane _pane = MailPane.Empty;
    private bool _pinnedHidden;
    private bool _listHidden;

    private StackPanel? _listPanel;
    private TextBlock? _listTitle;
    private WrapPanel? _chips;
    private Border? _listCard;
    private Border? _paneHost;
    private StackPanel? _toolActions;
    private Button? _listToggle;
    private TextBox? _mailSearch;
    private ScrollViewer? _readerScroll;
    private TextBox? _replyBox;

    // AI summaries: keyed by thread and its newest message, so a reply asks again
    private readonly Dictionary<string, string> _summaries = [];
    private readonly HashSet<string> _summarizingThreads = [];
    private readonly HashSet<string> _summaryFailed = [];
    private bool _summaryOff;
    private Border? _summaryBody;
    private string? _summaryKey;

    // drafts survive the minute refresh and switching panes
    private string _replyText = "";
    private bool _replyAll;
    private string _composeTo = "", _composeCc = "", _composeSubject = "", _composeBody = "";
    private string? _composeAccount;

    private void RenderMailWorkspace(int unread)
    {
        SetHeader("Inbox", "");
        EnsureWorkspace();
        if (_mailDirty) _ = LoadFolderAsync();
        else RenderList();
        if (_paneHost!.Child is null) RenderPane();
    }

    private Brush Res(string key) => (Brush)FindResource(key);

    private Button ToolIcon(string glyph, string label, Action click)
    {
        var b = new Button { Style = (Style)FindResource("IconButton"), Content = glyph, ToolTip = label, Width = 36, Height = 36, Margin = new Thickness(0, 0, 4, 0), Background = Brushes.Transparent, BorderBrush = Brushes.Transparent };
        System.Windows.Automation.AutomationProperties.SetName(b, label);
        b.Click += (_, _) => click();
        return b;
    }

    private void EnsureWorkspace()
    {
        if (_listPanel is not null) return;
        var grid = Workspace;
        // the list gives way first, so the reader keeps a readable width in a small window
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(2, GridUnitType.Star), MinWidth = 300, MaxWidth = 420 });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(14) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(3, GridUnitType.Star), MinWidth = 380 });

        // ----- left: header, chips, sectioned list -----
        var left = new DockPanel();
        var head = new DockPanel { Margin = new Thickness(4, 0, 0, 12) };
        var icons = new StackPanel { Orientation = Orientation.Horizontal };
        var folders = ToolIcon("folder", "Folders", () => { });
        folders.ContextMenu = FolderMenu();
        folders.Click += (_, _) => { folders.ContextMenu.PlacementTarget = folders; folders.ContextMenu.Placement = System.Windows.Controls.Primitives.PlacementMode.Bottom; folders.ContextMenu.IsOpen = true; };
        icons.Children.Add(folders);
        icons.Children.Add(ToolIcon("square-pen", "New email", () => ShowPane(MailPane.Compose)));
        icons.Children.Add(ToolIcon("user-round", "Mail accounts", () => ShowPane(MailPane.Accounts)));
        DockPanel.SetDock(icons, Dock.Right);
        head.Children.Add(icons);
        _listTitle = new TextBlock { FontSize = 18, FontWeight = FontWeights.SemiBold, VerticalAlignment = VerticalAlignment.Center, TextTrimming = TextTrimming.CharacterEllipsis };
        head.Children.Add(_listTitle);
        DockPanel.SetDock(head, Dock.Top);
        left.Children.Add(head);

        _chips = new WrapPanel { Margin = new Thickness(4, 0, 0, 6) };
        foreach (var f in Folders.Where(f => f.Chip))
        {
            var key = f.Key;
            var chip = new RadioButton { Style = (Style)FindResource("Chip"), Content = f.Label, GroupName = "MailFolder", Tag = key, ToolTip = f.Tip };
            chip.Checked += async (_, _) => await OpenFolderAsync(key);
            _chips.Children.Add(chip);
        }
        DockPanel.SetDock(_chips, Dock.Top);
        left.Children.Add(_chips);

        _listPanel = new StackPanel();
        left.Children.Add(new ScrollViewer { Content = _listPanel, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = false, Margin = new Thickness(-6, 0, -10, 0), Padding = new Thickness(0, 0, 4, 0) });

        _listCard = new Border { Style = (Style)FindResource("Card"), Child = left, Margin = new Thickness(0), Padding = new Thickness(14, 16, 14, 8) };
        grid.Children.Add(_listCard);

        // ----- right: toolbar over whatever is open -----
        var right = new DockPanel();
        var toolbar = new DockPanel { Margin = new Thickness(0, 0, 0, 10) };
        var tail = new StackPanel { Orientation = Orientation.Horizontal };
        _mailSearch = new TextBox { Style = (Style)FindResource("BareBox") };
        System.Windows.Automation.AutomationProperties.SetName(_mailSearch, "Search every account");
        var hint = new TextBlock { Text = "Search", Foreground = Res("Muted"), FontSize = 13, VerticalAlignment = VerticalAlignment.Center, IsHitTestVisible = false };
        _mailSearch.TextChanged += (_, _) => hint.Visibility = _mailSearch.Text.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
        _mailSearch.KeyDown += async (_, e) =>
        {
            if (e.Key == System.Windows.Input.Key.Enter) await SearchMailAsync(_mailSearch.Text);
            else if (e.Key == System.Windows.Input.Key.Escape) { _mailSearch.Clear(); await SearchMailAsync(""); }
        };
        var searchRow = new DockPanel { Margin = new Thickness(10, 0, 10, 0) };
        searchRow.Children.Add(new LucideIcon { Icon = "search", Size = 14, Foreground = Res("Muted"), Margin = new Thickness(0, 0, 8, 0) });
        searchRow.Children.Add(new Grid { Children = { hint, _mailSearch } });
        var searchFrame = new Border
        {
            Background = Res("InputBg"), BorderBrush = Res("InputBorder"), BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10), Height = 34, Width = 210, Child = searchRow, Margin = new Thickness(6, 0, 4, 0)
        };
        _mailSearch.GotKeyboardFocus += (_, _) => searchFrame.BorderBrush = Res("AccentText");
        _mailSearch.LostKeyboardFocus += (_, _) => searchFrame.BorderBrush = Res("InputBorder");
        tail.Children.Add(searchFrame);
        _listToggle = ToolIcon("panel-left-close", "Hide the list", ToggleList);
        _listToggle.Margin = new Thickness(0);
        tail.Children.Add(_listToggle);
        DockPanel.SetDock(tail, Dock.Right);
        toolbar.Children.Add(tail);
        _toolActions = new StackPanel { Orientation = Orientation.Horizontal };
        toolbar.Children.Add(_toolActions);
        DockPanel.SetDock(toolbar, Dock.Top);
        right.Children.Add(toolbar);
        _paneHost = new Border();
        right.Children.Add(_paneHost);

        var rightCard = new Border { Style = (Style)FindResource("Card"), Margin = new Thickness(0), Padding = new Thickness(18, 12, 18, 18), Child = right };
        Grid.SetColumn(rightCard, 2);
        grid.Children.Add(rightCard);
    }

    /// <summary>A menu row's icon; it follows the row's text colour so it brightens on hover too.</summary>
    internal static LucideIcon? MenuIcon(string? icon)
    {
        if (icon is null) return null;
        return new LucideIcon { Icon = icon, Size = 16 };
    }

    private static readonly Dictionary<string, string> FolderIcons = new()
    {
        ["starred"] = "star", ["archived"] = "archive", ["delivery"] = "package", ["finance"] = "wallet",
        ["infrastructure"] = "server", ["newsletters"] = "newspaper"
    };

    private ContextMenu FolderMenu()
    {
        var menu = new ContextMenu();
        foreach (var f in Folders.Where(f => !f.Chip))
        {
            var key = f.Key;
            var item = new MenuItem { Header = f.Label, Icon = MenuIcon(FolderIcons.GetValueOrDefault(key, "folder")) };
            item.Click += async (_, _) => await OpenFolderAsync(key);
            menu.Items.Add(item);
        }
        return menu;
    }

    private void ToggleList()
    {
        _listHidden = !_listHidden;
        var cols = Workspace.ColumnDefinitions;
        cols[0].MinWidth = _listHidden ? 0 : 300;
        cols[0].Width = _listHidden ? new GridLength(0) : new GridLength(2, GridUnitType.Star);
        cols[1].Width = new GridLength(_listHidden ? 0 : 14);
        _listCard!.Visibility = _listHidden ? Visibility.Collapsed : Visibility.Visible;
        _listToggle!.Content = _listHidden ? "panel-left-open" : "panel-left-close";
        _listToggle.ToolTip = _listHidden ? "Show the list" : "Hide the list";
        System.Windows.Automation.AutomationProperties.SetName(_listToggle, (string)_listToggle.ToolTip);
    }

    private async Task OpenFolderAsync(string key)
    {
        if (_folder == key && _search is null) return;
        _folder = key;
        _search = null;
        _mailSearch?.Clear();
        _animateList = true; // a new list, not the minute refresh of the same one
        await LoadFolderAsync();
    }

    private async Task LoadFolderAsync()
    {
        if (_api is null) return;
        var version = ++_loadVersion;
        var folder = Folders.FirstOrDefault(f => f.Key == _folder).Query ?? "archived=false";
        RenderList(loading: _wsThreads.Count == 0);
        try
        {
            var list = (await _api.GetThreadsAsync(_search, folder)).Threads;
            if (version != _loadVersion) return; // a newer folder or search won
            _animateList |= _wsThreads.Count == 0; // first arrival
            _wsThreads = list;
            _mailDirty = false;
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or System.Text.Json.JsonException)
        {
            if (version != _loadVersion) return;
            CheckedLine.Text = "Could not load mail: " + ex.Message;
            if (_wsThreads.Count == 0) { RenderListMessage("Mail did not load. " + ex.Message + " Press Refresh at the top right to try again."); return; }
        }
        RenderList();
    }

    private async Task SearchMailAsync(string text)
    {
        _search = string.IsNullOrWhiteSpace(text) ? null : text.Trim();
        EnsureWorkspace();
        if (_mailSearch is not null && _mailSearch.Text != (_search ?? "")) _mailSearch.Text = _search ?? "";
        _animateList = true;
        await LoadFolderAsync();
    }

    private void RenderListMessage(string text)
    {
        _listPanel!.Children.Clear();
        _listPanel.Children.Add(EmptyRow(text));
    }

    private void RenderList(bool loading = false)
    {
        if (_listPanel is null || _chips is null || _listTitle is null) return;
        var current = Folders.FirstOrDefault(f => f.Key == _folder);
        _listTitle.Inlines.Clear();
        _listTitle.Inlines.Add(new System.Windows.Documents.Run(_search is null ? current.Label ?? "All" : "Search"));
        var unreadHere = _wsThreads.Count(t => t.UnreadCount > 0);
        _listTitle.Inlines.Add(new System.Windows.Documents.Run(_search is not null ? $"  \u201C{_search}\u201D" : loading ? "" : unreadHere > 0 ? $"  {unreadHere} unread" : $"  {_wsThreads.Count}") { Foreground = Res("Muted"), FontWeight = FontWeights.Normal, FontSize = 13 });
        foreach (RadioButton chip in _chips.Children) chip.IsChecked = _search is null && (string)chip.Tag == _folder;
        _listPanel.Children.Clear();

        if (loading)
        {
            _listPanel.Children.Add(EmptyRow("Loading your mail..."));
            return;
        }

        if (_search is not null)
        {
            var bar = new DockPanel { Margin = new Thickness(6, 0, 6, 8) };
            var clear = new Button { Style = (Style)FindResource("GhostButton"), Content = "Clear search" };
            clear.Click += async (_, _) => await SearchMailAsync("");
            DockPanel.SetDock(clear, Dock.Right);
            bar.Children.Add(clear);
            bar.Children.Add(new TextBlock { Text = "Every account, archived mail included", Foreground = Res("Text2"), FontSize = 12, VerticalAlignment = VerticalAlignment.Center, TextWrapping = TextWrapping.Wrap });
            _listPanel.Children.Add(bar);
        }

        if (_wsThreads.Count == 0)
        {
            _listPanel.Children.Add(EmptyRow(
                _search is not null ? $"Nothing matches \u201C{_search}\u201D in any account."
                : _accounts.Count == 0 ? "No mail account yet. Use the accounts button above to connect Gmail or Outlook."
                : _folder == "reply" ? "Nobody is waiting on you."
                : _folder == "inbox" ? "Your inbox is empty." : $"Nothing in {current.Label}."));
            return;
        }

        var rows = new List<UIElement>();
        var pinned = _folder != "starred" && _search is null ? _wsThreads.Where(t => t.IsStarred).ToList() : [];
        if (pinned.Count > 0)
        {
            _listPanel.Children.Add(SectionHead("Pinned", _pinnedHidden ? "Show" : "Hide", () => { _pinnedHidden = !_pinnedHidden; _animateList = false; RenderList(); }));
            if (!_pinnedHidden) foreach (var t in pinned) rows.Add(Add(ThreadItem(t)));
        }
        foreach (var group in _wsThreads.Where(t => !pinned.Contains(t)).GroupBy(t => DayGroup(t.LastMessageAt, DateTime.Today)))
        {
            _listPanel.Children.Add(SectionHead(group.Key, null, null));
            foreach (var t in group) rows.Add(Add(ThreadItem(t)));
        }

        // a fresh list arrives as a list: the first rows settle in one after another, capped
        if (_animateList)
            for (var i = 0; i < Math.Min(rows.Count, 8); i++) Motion.RiseIn(rows[i], i * 35, 8, 420);
        _animateList = false;

        UIElement Add(UIElement e) { _listPanel.Children.Add(e); return e; }
    }

    internal static string DayGroup(string lastMessageAt, DateTime today)
    {
        if (!DateTime.TryParse(lastMessageAt, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var at)) return "Earlier";
        var day = at.ToLocalTime().Date;
        return day >= today ? "Today" : day == today.AddDays(-1) ? "Yesterday" : day > today.AddDays(-7) ? "This week" : "Earlier";
    }

    private UIElement SectionHead(string label, string? action, Action? run)
    {
        var row = new DockPanel { Margin = new Thickness(12, 10, 8, 4) };
        if (action is not null && run is not null)
        {
            var b = new Button { Style = (Style)FindResource("GhostButton"), Content = action, MinHeight = 24, FontSize = 12 };
            System.Windows.Automation.AutomationProperties.SetName(b, $"{action} {label}");
            b.Click += (_, _) => run();
            DockPanel.SetDock(b, Dock.Right);
            row.Children.Add(b);
        }
        row.Children.Add(new TextBlock { Text = label, FontSize = 12, FontWeight = FontWeights.SemiBold, Foreground = Res("Muted"), VerticalAlignment = VerticalAlignment.Center });
        return row;
    }

    private Button ThreadItem(EmailThreadSummary t)
    {
        var unread = t.UnreadCount > 0;
        var name = SenderName(t);
        var time = DateTime.TryParse(t.LastMessageAt, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var at) ? ShortTime(at) : "";

        var grid = new Grid();
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        // avatar with the unread dot on its shoulder
        var avatar = Avatar(name, 38, emphasized: false, Address(t.Participants.FirstOrDefault() ?? ""));
        if (unread)
            avatar.Children.Add(new Ellipse
            {
                Width = 11, Height = 11, Fill = Res("AccentText"), Stroke = Res("CardFill"), StrokeThickness = 2,
                HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Bottom, Margin = new Thickness(0, 0, -2, -2), ToolTip = "Unread"
            });
        grid.Children.Add(avatar);

        var text = new StackPanel();
        text.Children.Add(new TextBlock { Text = name, FontSize = 13, FontWeight = unread ? FontWeights.SemiBold : FontWeights.Normal, Foreground = unread ? Res("Text") : Res("Text2"), TextTrimming = TextTrimming.CharacterEllipsis });
        text.Children.Add(new TextBlock { Text = t.Subject, FontSize = 13.5, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 2, 0, 0), Foreground = unread ? Res("Text") : Res("Text2"), TextTrimming = TextTrimming.CharacterEllipsis });
        text.Children.Add(new TextBlock { Text = SnippetText(t.Snippet), FontSize = 12.5, Margin = new Thickness(0, 3, 0, 0), Foreground = Res("Muted"), TextWrapping = TextWrapping.Wrap, TextTrimming = TextTrimming.CharacterEllipsis, MaxHeight = 36, LineHeight = 18 });
        Grid.SetColumn(text, 1);
        grid.Children.Add(text);

        var side = new StackPanel { Margin = new Thickness(10, 0, 0, 0), HorizontalAlignment = HorizontalAlignment.Right };
        side.Children.Add(new TextBlock { Text = time, FontSize = 11.5, Foreground = unread ? Res("Text") : Res("Muted"), HorizontalAlignment = HorizontalAlignment.Right });
        var marks = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 8, 0, 0) };
        if (t.IsStarred) marks.Children.Add(new LucideIcon { Icon = "star:fill", Size = 13, Foreground = new SolidColorBrush(ChartPaint.Pink), VerticalAlignment = VerticalAlignment.Center, ToolTip = "Starred" });
        if (t.MessageCount > 1)
            marks.Children.Add(new Border
            {
                Background = Res("SurfaceRaised"), BorderBrush = Res("BorderStrong"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(7),
                Padding = new Thickness(6, 0, 6, 1), Margin = new Thickness(6, 0, 0, 0), ToolTip = $"{t.MessageCount} messages",
                Child = new TextBlock { Text = t.MessageCount.ToString(CultureInfo.CurrentCulture), FontSize = 11, Foreground = Res("Text2") }
            });
        side.Children.Add(marks);
        Grid.SetColumn(side, 2);
        grid.Children.Add(side);

        var b = new Button { Style = (Style)FindResource("ListItem"), Content = grid, Tag = t.Id == _selectedId ? "selected" : null };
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
        if (_selectedId != id) { _replyText = ""; _replyAll = false; }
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
        if (_paneHost is null || _toolActions is null) return;
        _toolActions.Children.Clear();
        _summaryBody = null;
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
        stack.Children.Add(new LucideIcon { Icon = "mail", Size = 40, Foreground = Res("Muted"), HorizontalAlignment = HorizontalAlignment.Center });
        stack.Children.Add(new TextBlock { Text = "Pick an email to read it", FontFamily = (FontFamily)FindResource("Display"), FontSize = 22, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 16, 0, 6) });
        stack.Children.Add(new TextBlock
        {
            Text = "Nexus summarizes each conversation when you open it. Search covers every connected account, archived mail included.",
            Foreground = Res("Text2"), FontSize = 13, TextWrapping = TextWrapping.Wrap, TextAlignment = TextAlignment.Center
        });
        return stack;
    }

    private UIElement ReaderPane()
    {
        var thread = _wsThreads.FirstOrDefault(t => t.Id == _selectedId) ?? _detail?.Thread;
        if (_detail is null || thread is null)
            return new TextBlock { Text = "Opening...", Foreground = Res("Muted"), FontSize = 13, Margin = new Thickness(4, 8, 0, 0) };
        var detail = _detail;

        // toolbar actions for this thread
        var archived = _folder == "archived" && _search is null;
        _toolActions!.Children.Add(ToolIcon(archived ? "archive-restore" : "archive", archived ? "Move to inbox" : "Archive", () => _ = FlagAsync(new { isArchived = !archived }, reopen: false)));
        _toolActions.Children.Add(ToolIcon(detail.Thread.IsStarred ? "star:fill" : "star", detail.Thread.IsStarred ? "Unstar" : "Star", () => _ = FlagAsync(new { isStarred = !detail.Thread.IsStarred }, reopen: true)));
        _toolActions.Children.Add(new Border { Width = 1, Height = 18, Background = Res("Border"), Margin = new Thickness(4, 0, 8, 0) });
        _toolActions.Children.Add(ToolIcon("reply", "Reply", () => StartReply(all: false)));
        if (ReplyAllAddresses(detail).Count > 1) _toolActions.Children.Add(ToolIcon("reply-all", "Reply all", () => StartReply(all: true)));
        _toolActions.Children.Add(ToolIcon("forward", "Forward", () => Forward(detail)));
        var more = ToolIcon("ellipsis", "More", () => { });
        more.ContextMenu = new ContextMenu();
        AddMenu(more.ContextMenu, "Mark unread", () => _ = FlagAsync(new { isRead = false }, reopen: false), "mail");
        AddMenu(more.ContextMenu, "Delete", () => _ = DeleteSelectedAsync(), "trash-2");
        AddReaderExtras(detail, _toolActions, more.ContextMenu);
        more.Click += (_, _) => { more.ContextMenu.PlacementTarget = more; more.ContextMenu.Placement = System.Windows.Controls.Primitives.PlacementMode.Bottom; more.ContextMenu.IsOpen = true; };
        _toolActions.Children.Add(more);

        var dock = new DockPanel();

        // reply box at the bottom
        List<string> to = _replyAll ? ReplyAllAddresses(detail) : ReplyAddress(detail) is { } single ? [single] : [];
        var replyArea = new StackPanel { Margin = new Thickness(0, 12, 0, 0) };
        if (to.Count > 0)
        {
            var frame = MultiLine(_replyText, _replyAll ? "Reply to everyone" : "Write a reply", 92, v => _replyText = v);
            _replyBox = (TextBox)((Grid)frame.Child).Children[1];
            replyArea.Children.Add(frame);
            var send = Glass(_replyAll ? "Send to all" : "Send reply", async b => await SendReplyAsync(b, detail, to), primary: true);
            var row = new DockPanel { Margin = new Thickness(0, 10, 0, 0) };
            DockPanel.SetDock(send, Dock.Right);
            send.Margin = new Thickness(0);
            row.Children.Add(send);
            // the model only fills this box; typed text first becomes its instruction
            var draft = Glass("Draft with AI", async b => await DraftReplyAsync(b, detail));
            draft.ToolTip = "Writes a reply you can edit. Type a few words first to steer it, e.g. \"yes, but Friday instead\".";
            draft.Content = new StackPanel { Orientation = Orientation.Horizontal, Children = { new LucideIcon { Icon = "sparkles", Size = 15, Margin = new Thickness(0, 0, 6, 0), VerticalAlignment = VerticalAlignment.Center, Foreground = Res("AccentText") }, new TextBlock { Text = "Draft with AI", VerticalAlignment = VerticalAlignment.Center } } };
            System.Windows.Automation.AutomationProperties.SetName(draft, "Draft with AI");
            draft.Margin = new Thickness(0, 0, 8, 0);
            var later = MenuTool("clock", "Send later", SendLaterMenu((at, label) => SendReplyAsync(send, detail, to, at, label)));
            later.Margin = new Thickness(0, 0, 8, 0);
            DockPanel.SetDock(later, Dock.Right);
            row.Children.Add(later);
            DockPanel.SetDock(draft, Dock.Right);
            row.Children.Add(draft);
            var templates = TemplatesTool(() => _replyText, text => { _replyText = string.IsNullOrWhiteSpace(_replyText) ? text : _replyText.TrimEnd() + "\n\n" + text; RenderPane(); });
            templates.Margin = new Thickness(0, 0, 8, 0);
            DockPanel.SetDock(templates, Dock.Right);
            row.Children.Add(templates);
            row.Children.Add(new TextBlock { Text = "To " + string.Join(", ", to), Foreground = Res("Muted"), FontSize = 12, VerticalAlignment = VerticalAlignment.Center, TextTrimming = TextTrimming.CharacterEllipsis });
            replyArea.Children.Add(row);
        }
        else replyArea.Children.Add(Note("This email has no address to reply to."));
        DockPanel.SetDock(replyArea, Dock.Bottom);
        dock.Children.Add(replyArea);

        // the conversation: subject, AI summary, then each message
        var body = new StackPanel { Margin = new Thickness(0, 0, 10, 0) };
        body.Children.Add(new TextBlock { Text = detail.Thread.Subject, FontFamily = (FontFamily)FindResource("Display"), FontSize = 28, FontWeight = FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap, LineHeight = 34, Margin = new Thickness(4, 6, 0, 0) });
        var meta = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(4, 10, 0, 16) };
        var chip = CategoryChip(detail.Thread.Category);
        chip.Margin = new Thickness(0, 0, 10, 0);
        meta.Children.Add(chip);
        meta.Children.Add(new TextBlock { Text = detail.Messages.Count == 1 ? "1 message" : $"{detail.Messages.Count} messages", Foreground = Res("Muted"), FontSize = 12, VerticalAlignment = VerticalAlignment.Center });
        body.Children.Add(meta);
        if (!_summaryOff) body.Children.Add(SummaryCard(detail));
        if (DeadlineCard(detail) is { } deadlines) body.Children.Add(deadlines);
        foreach (var m in detail.Messages) body.Children.Add(MessageCard(m, detail));
        _readerScroll = new ScrollViewer { Content = body, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = false };
        dock.Children.Add(_readerScroll);
        return dock;
    }

    private static void AddMenu(ContextMenu menu, string label, Action run, string? icon = null)
    {
        var item = new MenuItem { Header = label, Icon = MenuIcon(icon) };
        item.Click += (_, _) => run();
        menu.Items.Add(item);
    }

    // ---------- AI summary ----------

    /// <summary>The one gradient in the reader: it marks words the AI wrote, not the sender.</summary>
    private Border SummaryCard(EmailThreadDetail detail)
    {
        var head = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 0, 8) };
        head.Children.Add(new LucideIcon { Icon = "message-square", Size = 15, Foreground = Res("AccentText"), Margin = new Thickness(0, 0, 8, 0), VerticalAlignment = VerticalAlignment.Center });
        head.Children.Add(new TextBlock { Text = "Conversation Summary", FontSize = 13, FontWeight = FontWeights.SemiBold, VerticalAlignment = VerticalAlignment.Center });
        _summaryBody = new Border();
        var stack = new StackPanel { Children = { head, _summaryBody } };
        var card = new Border
        {
            BorderThickness = new Thickness(1.5), CornerRadius = new CornerRadius(16), Padding = new Thickness(16, 14, 16, 14), Margin = new Thickness(0, 0, 0, 14),
            Background = Res("Surface"),
            BorderBrush = new LinearGradientBrush(Color.FromRgb(0x6E, 0x8B, 0xFF), ChartPaint.Pink, new Point(0, 0), new Point(1, 1)),
            Child = stack
        };
        _summaryKey = detail.Thread.Id + "|" + detail.Thread.LastMessageAt;
        ShowSummary();
        if (!_summaries.ContainsKey(_summaryKey) && !_summaryFailed.Contains(_summaryKey)) _ = SummarizeAsync(detail.Thread.Id, _summaryKey);
        return card;
    }

    private void ShowSummary()
    {
        if (_summaryBody is null || _summaryKey is null) return;
        if (_summaries.TryGetValue(_summaryKey, out var text))
        {
            var t = new TextBlock { Text = text, FontSize = 14, LineHeight = 21, Foreground = Res("Text"), TextWrapping = TextWrapping.Wrap };
            _summaryBody.Child = t;
            Motion.RiseIn(t, 0, 4, 360);
        }
        else if (_summaryFailed.Contains(_summaryKey))
        {
            var row = new DockPanel();
            var retry = new Button { Style = (Style)FindResource("GhostButton"), Content = "Try again", MinHeight = 28 };
            var key = _summaryKey;
            retry.Click += (_, _) => { _summaryFailed.Remove(key); ShowSummary(); _ = SummarizeAsync(key.Split('|')[0], key); };
            DockPanel.SetDock(retry, Dock.Right);
            row.Children.Add(retry);
            row.Children.Add(new TextBlock { Text = "Summary unavailable right now. The emails below are complete.", FontSize = 13, Foreground = Res("Text2"), TextWrapping = TextWrapping.Wrap, VerticalAlignment = VerticalAlignment.Center });
            _summaryBody.Child = row;
        }
        else
        {
            // reading lines while the model works; they say what is coming
            var lines = new StackPanel { ToolTip = "Summarizing this conversation" };
            System.Windows.Automation.AutomationProperties.SetName(lines, "Summarizing this conversation");
            foreach (var w in new[] { 1.0, 0.92, 0.58 })
                lines.Children.Add(new Border { Height = 9, CornerRadius = new CornerRadius(4.5), Background = Res("BorderStrong"), Margin = new Thickness(0, 5, 0, 5), HorizontalAlignment = HorizontalAlignment.Left, Width = 420 * w, MaxWidth = 9999 });
            _summaryBody.Child = lines;
            Motion.RiseIn(lines, 0, 0, 300);
        }
    }

    private async Task SummarizeAsync(string threadId, string key)
    {
        if (_api is null || !_summarizingThreads.Add(key)) return;
        try
        {
            var result = await _api.GetThreadSummaryAsync(threadId);
            _summaries[key] = result.Summary;
        }
        catch (NexusApiException ex) when (ex.Status == 503)
        {
            _summaryOff = true; // no model configured on the server: stop asking this session
            if (_summaryKey == key && _summaryBody?.Parent is StackPanel { Parent: Border card }) card.Visibility = Visibility.Collapsed;
            return;
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or System.Text.Json.JsonException)
        {
            _summaryFailed.Add(key);
        }
        finally { _summarizingThreads.Remove(key); }
        if (_summaryKey == key) ShowSummary(); // dropped when another thread is open by now
    }

    // ---------- one message ----------

    private UIElement MessageCard(EmailMessage m, EmailThreadDetail detail)
    {
        var when = DateTime.TryParse(m.ReceivedAt, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var at) ? at.ToLocalTime() : (DateTime?)null;
        var name = DisplayName(m.FromAddr);
        var address = Address(m.FromAddr);

        // header: who, to whom (expands to the full addresses), when
        var head = new DockPanel { Margin = new Thickness(0, 0, 0, 12) };
        head.Children.Add(Avatar(name, 36, emphasized: false, address));
        var whenText = new TextBlock { Text = when is { } w ? ShortTime(w.ToUniversalTime()) : "", FontSize = 12, Foreground = Res("Muted"), VerticalAlignment = VerticalAlignment.Top, ToolTip = LongWhen(when) };
        DockPanel.SetDock(whenText, Dock.Right);
        head.Children.Add(whenText);
        var who = new StackPanel();
        who.Children.Add(new TextBlock { Text = name, FontSize = 14, FontWeight = FontWeights.SemiBold, TextTrimming = TextTrimming.CharacterEllipsis });
        var details = new StackPanel { Visibility = Visibility.Collapsed, Margin = new Thickness(0, 6, 0, 0) };
        void Line(string label, string value) { if (value.Length > 0) details.Children.Add(new TextBlock { Text = $"{label}  {value}", FontSize = 12, Foreground = Res("Text2"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 1, 0, 1) }); }
        Line("From", m.FromAddr);
        Line("To", string.Join(", ", m.ToAddrs));
        Line("Cc", string.Join(", ", m.Cc));
        Line("Date", LongWhen(when) ?? "");
        var toLine = m.ToAddrs.Count == 0 ? "No recipients" : "To: " + string.Join(", ", m.ToAddrs.Take(2).Select(DisplayName)) + (m.ToAddrs.Count > 2 ? $" +{m.ToAddrs.Count - 2}" : "");
        var toggle = new Button { Style = (Style)FindResource("GhostButton"), MinHeight = 22, Padding = new Thickness(0), Margin = new Thickness(-12, 0, 0, 0), HorizontalAlignment = HorizontalAlignment.Left, FontSize = 12 };
        var toText = new TextBlock { Text = toLine + "  \u203A", FontSize = 12 };
        toggle.Content = toText;
        System.Windows.Automation.AutomationProperties.SetName(toggle, "Show sender and recipient details");
        toggle.Click += (_, _) =>
        {
            var open = details.Visibility != Visibility.Visible;
            details.Visibility = open ? Visibility.Visible : Visibility.Collapsed;
            toText.Text = toLine + (open ? "  \u2039" : "  \u203A");
            if (open) Motion.RiseIn(details, 0, 4, 240);
        };
        who.Children.Add(toggle);
        who.Children.Add(details);
        head.Children.Add(who);

        var stack = new StackPanel();
        stack.Children.Add(head);

        // body: the sender's own layout when there is HTML, the text otherwise; long ones fold
        var seeMore = new Button { Style = (Style)FindResource("GhostButton"), Content = "See more", HorizontalAlignment = HorizontalAlignment.Left, Margin = new Thickness(-12, 6, 0, 0), Visibility = Visibility.Collapsed, FontSize = 13, Foreground = Res("AccentText") };
        var expanded = false;
        const double fold = 320;
        if (m.BodyHtmlSanitized is { Length: > 0 } html && MailRenderer.CanRender(html))
        {
            double full = 0;
            FrameworkElement? view = null;
            var frame = new Border { CornerRadius = new CornerRadius(12), Background = Brushes.White, ClipToBounds = true };
            void Fit()
            {
                if (view is null) return;
                view.Height = expanded ? full : Math.Min(full, fold);
                seeMore.Visibility = full > fold + 24 ? Visibility.Visible : Visibility.Collapsed;
            }
            view = MailRenderer.Create(html, h => { full = h; Fit(); }, () => _readerScroll);
            frame.Child = view;
            frame.SizeChanged += (_, e) => frame.Clip = new RectangleGeometry(new Rect(e.NewSize), 12, 12);
            seeMore.Click += (_, _) => { expanded = !expanded; seeMore.Content = expanded ? "See less" : "See more"; Fit(); };
            stack.Children.Add(frame);
        }
        else
        {
            var text = CleanBody(m.BodyText);
            var box = new TextBox
            {
                Text = text, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled, VerticalScrollBarVisibility = ScrollBarVisibility.Disabled,
                IsReadOnly = true, TextWrapping = TextWrapping.Wrap, Style = (Style)FindResource("BareBox"),
                Foreground = Res("Text2"), FontSize = 14, Height = double.NaN, MaxHeight = fold
            };
            var lines = text.Count(c => c == '\n');
            if (text.Length > 900 || lines > 12) seeMore.Visibility = Visibility.Visible;
            seeMore.Click += (_, _) => { expanded = !expanded; seeMore.Content = expanded ? "See less" : "See more"; box.MaxHeight = expanded ? double.PositiveInfinity : fold; };
            stack.Children.Add(box);
        }
        stack.Children.Add(seeMore);

        if (m.Attachments.Count > 0)
        {
            var files = new WrapPanel { Margin = new Thickness(0, 10, 0, 0) };
            foreach (var a in m.Attachments)
            {
                var att = a;
                files.Children.Add(ActionButton("paperclip", $"{att.Filename} ({SizeLabel(att.SizeBytes)})", async () => await SaveAttachmentAsync(att)));
            }
            stack.Children.Add(files);
        }

        // footer: everyone in the conversation, reply to this sender, more
        var footer = new DockPanel { Margin = new Thickness(0, 12, 0, 0) };
        var tools = new StackPanel { Orientation = Orientation.Horizontal };
        if (address is not null && !IsMine(address))
            tools.Children.Add(ToolIcon("reply", "Reply to " + name, () => StartReply(all: false)));
        var more = ToolIcon("ellipsis", "More for this message", () => { });
        more.ContextMenu = new ContextMenu();
        if (m.BodyHtmlSanitized is { Length: > 0 } h2) AddMenu(more.ContextMenu, "Open in browser", () => OpenHtml(m.Id, h2), "external-link");
        AddMenu(more.ContextMenu, "Copy text", () => Clipboard.SetText(CleanBody(m.BodyText)), "copy");
        more.Click += (_, _) => { more.ContextMenu.PlacementTarget = more; more.ContextMenu.Placement = System.Windows.Controls.Primitives.PlacementMode.Bottom; more.ContextMenu.IsOpen = true; };
        tools.Children.Add(more);
        DockPanel.SetDock(tools, Dock.Right);
        footer.Children.Add(tools);
        footer.Children.Add(Participants(detail));
        stack.Children.Add(footer);

        return new Border
        {
            Child = stack, Background = Res("SurfaceRaised"), BorderBrush = Res("Border"), BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(16), Padding = new Thickness(18, 16, 14, 10), Margin = new Thickness(0, 0, 0, 12)
        };
    }

    /// <summary>Up to four overlapping initials for the people in the thread.</summary>
    private UIElement Participants(EmailThreadDetail detail)
    {
        var people = detail.Messages.SelectMany(m => m.ToAddrs.Prepend(m.FromAddr).Concat(m.Cc))
            .Where(a => a.Length > 0).DistinctBy(a => Address(a) ?? a, StringComparer.OrdinalIgnoreCase).ToList();
        var row = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center, ToolTip = string.Join("\n", people) };
        System.Windows.Automation.AutomationProperties.SetName(row, $"{people.Count} people in this conversation");
        foreach (var (p, i) in people.Take(4).Select((p, i) => (p, i)))
        {
            var a = Avatar(DisplayName(p), 24, emphasized: false, Address(p));
            a.Margin = new Thickness(i == 0 ? 0 : -7, 0, 0, 0);
            ((Ellipse)a.Children[0]).Stroke = Res("SurfaceRaised");
            ((Ellipse)a.Children[0]).StrokeThickness = 2;
            row.Children.Add(a);
        }
        row.Children.Add(new TextBlock { Text = people.Count == 1 ? "1 person" : $"{people.Count} people", FontSize = 12, Foreground = Res("Muted"), Margin = new Thickness(8, 0, 0, 0), VerticalAlignment = VerticalAlignment.Center });
        return row;
    }

    private Button ActionButton(string glyph, string label, Func<Task> run)
    {
        var content = new StackPanel { Orientation = Orientation.Horizontal };
        content.Children.Add(new LucideIcon { Icon = glyph, Size = 15, Margin = new Thickness(0, 0, 8, 0) });
        content.Children.Add(new TextBlock { Text = label, VerticalAlignment = VerticalAlignment.Center });
        var b = new Button { Style = (Style)FindResource("GlassButton"), Content = content, Margin = new Thickness(0, 0, 8, 8), Height = 34, Padding = new Thickness(12, 0, 14, 0) };
        System.Windows.Automation.AutomationProperties.SetName(b, label);
        b.Click += async (_, _) =>
        {
            b.IsEnabled = false;
            try { await run(); } finally { b.IsEnabled = true; }
        };
        return b;
    }

    // "t" inside a custom format is only the AM/PM letter, so date and time are formatted apart
    private static string LongWhen(DateTime? local) => local is { } d
        ? d.ToString("D", CultureInfo.CurrentCulture) + ", " + d.ToString("t", CultureInfo.CurrentCulture) : "";

    /// <summary>Drops newsletter preheader padding (invisible characters) and runs of blank lines.</summary>
    internal static string CleanBody(string text)
    {
        var visible = System.Text.RegularExpressions.Regex.Replace(text, "[\u034F\u200B-\u200D\u00AD\uFEFF]", "");
        visible = System.Text.RegularExpressions.Regex.Replace(visible, @"(?m)(?:^[^\s{}][^\n{}]*,[ \t]*\r?\n)*[^\n{}]*\{[^{}]*\}", ""); // selector lists span lines
        visible = System.Text.RegularExpressions.Regex.Replace(visible, "[ \t\u00A0]+\r?\n", "\n");
        return System.Text.RegularExpressions.Regex.Replace(visible, "\n{3,}", "\n\n").Trim();
    }

    /// <summary>Snippets synced before the server learned to drop style blocks still carry CSS rules; show the words only.</summary>
    internal static string SnippetText(string snippet)
    {
        snippet = System.Text.RegularExpressions.Regex.Replace(snippet, @"<!--.*?(-->|$)", " "); // conditional comments from Outlook-style HTML
        var words = System.Text.RegularExpressions.Regex.Replace(snippet, @"[^{}]*\{[^{}]*(\}|$)", " ");
        // a selector cut off by the snippet length (".Rea") is CSS too
        if (words != snippet) words = System.Text.RegularExpressions.Regex.Replace(words, @"(^|\s)[.#@][\w.#:-]*", " ");
        words = System.Text.RegularExpressions.Regex.Replace(CleanBody(words), @"\s+", " ").Trim();
        return words.Length > 0 ? words : "(no preview)";
    }

    internal static string SizeLabel(long bytes) => bytes >= 1024 * 1024 ? $"{bytes / 1048576.0:0.0} MB" : $"{Math.Max(1, bytes / 1024)} KB";

    private bool IsMine(string address) => _accounts.Any(a => string.Equals(a.EmailAddress, address, StringComparison.OrdinalIgnoreCase));

    /// <summary>Who a reply goes to: the last sender, unless that was me, then whoever I last wrote to.</summary>
    private string? ReplyAddress(EmailThreadDetail detail)
    {
        foreach (var m in detail.Messages.Reverse())
        {
            var from = Address(m.FromAddr);
            if (from is not null && !IsMine(from)) return from;
            var to = m.ToAddrs.Select(Address).FirstOrDefault(x => x is not null && !IsMine(x));
            if (to is not null) return to;
        }
        return null;
    }

    /// <summary>Reply all: everyone on the newest message except my own addresses.</summary>
    private List<string> ReplyAllAddresses(EmailThreadDetail detail)
    {
        var last = detail.Messages.LastOrDefault();
        if (last is null) return [];
        var all = last.ToAddrs.Prepend(last.FromAddr).Concat(last.Cc).Select(Address)
            .Where(a => a is not null && !IsMine(a)).Select(a => a!).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        if (ReplyAddress(detail) is { } first && !all.Contains(first, StringComparer.OrdinalIgnoreCase)) all.Insert(0, first);
        return all;
    }

    private void StartReply(bool all)
    {
        if (_replyAll != all) { _replyAll = all; RenderPane(); }
        _replyBox?.Focus();
    }

    private void Forward(EmailThreadDetail detail)
    {
        var last = detail.Messages.LastOrDefault();
        if (last is null) return;
        _composeTo = _composeCc = "";
        _composeSubject = detail.Thread.Subject.StartsWith("fwd:", StringComparison.OrdinalIgnoreCase) ? detail.Thread.Subject : "Fwd: " + detail.Thread.Subject;
        _composeBody = "\n\n---------- Forwarded message ----------\n" +
            $"From: {last.FromAddr}\nDate: {LongWhen(DateTime.TryParse(last.ReceivedAt, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var sent) ? sent.ToLocalTime() : null)}\nSubject: {last.Subject}\nTo: {string.Join(", ", last.ToAddrs)}\n\n" + CleanBody(last.BodyText);
        ShowPane(MailPane.Compose);
    }

    private UIElement ComposePane()
    {
        var sendable = _accounts.Where(a => a.Provider is "gmail" or "outlook").ToList();
        if (_composeAccount is null || sendable.All(a => a.Id != _composeAccount)) _composeAccount = sendable.FirstOrDefault()?.Id;

        var dock = new DockPanel();
        var head = new StackPanel();
        head.Children.Add(new TextBlock { Text = "New email", FontFamily = (FontFamily)FindResource("Display"), FontSize = 24, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 4, 0, 14) });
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
        var later = MenuTool("clock", "Send later", SendLaterMenu((at, label) => SendNewAsync(send, at, label)));
        later.Margin = new Thickness(0, 0, 8, 0);
        buttons.Children.Add(later);
        var templates = TemplatesTool(() => _composeBody, text => { _composeBody = string.IsNullOrWhiteSpace(_composeBody) ? text : _composeBody.TrimEnd() + "\n\n" + text; RenderPane(); });
        templates.Margin = new Thickness(0, 0, 8, 0);
        buttons.Children.Add(templates);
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
        var hint = new TextBlock { Text = placeholder, Foreground = Res("Muted"), FontSize = 14, IsHitTestVisible = false, Margin = new Thickness(3, 1, 0, 0), Visibility = value.Length == 0 ? Visibility.Visible : Visibility.Collapsed };
        box.TextChanged += (_, _) => { changed(box.Text); hint.Visibility = box.Text.Length == 0 ? Visibility.Visible : Visibility.Collapsed; };
        var frame = new Border
        {
            Background = Res("InputBg"), BorderBrush = Res("InputBorder"), BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(12), Padding = new Thickness(12, 10, 12, 10),
            Child = new Grid { Children = { hint, box } }
        };
        if (!double.IsNaN(height)) frame.Height = height;
        box.GotKeyboardFocus += (_, _) => frame.BorderBrush = Res("AccentText");
        box.LostKeyboardFocus += (_, _) => frame.BorderBrush = Res("InputBorder");
        return frame;
    }

    private UIElement AccountsPane()
    {
        var stack = new StackPanel();
        stack.Children.Add(new TextBlock { Text = "Mail accounts", FontFamily = (FontFamily)FindResource("Display"), FontSize = 24, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 4, 0, 0) });
        stack.Children.Add(new TextBlock
        {
            Text = "Connect as many as you like. Your phone only gets a push for email the AI judges urgent.",
            Foreground = Res("Text2"), FontSize = 13, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 6, 0, 16)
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

    private async Task SendReplyAsync(Button button, EmailThreadDetail detail, IReadOnlyList<string> to, DateTimeOffset? at = null, string? when = null)
    {
        if (string.IsNullOrWhiteSpace(_replyText)) { CheckedLine.Text = "Write a reply first."; _replyBox?.Focus(); return; }
        button.IsEnabled = false;
        try
        {
            await _api!.SendMailAsync(at is { } sendAt
                ? new { replyToThreadId = detail.Thread.Id, to, subject = ReplySubject(detail.Thread.Subject), body = _replyText.Trim(), sendAt = sendAt.ToUniversalTime().ToString("o") }
                : new { replyToThreadId = detail.Thread.Id, to, subject = ReplySubject(detail.Thread.Subject), body = _replyText.Trim() } as object);
            _replyText = "";
            CheckedLine.Text = at is null ? "Reply sent to " + string.Join(", ", to) : "Reply scheduled: " + when + ". Cancel it in Tasks.";
            if (at is not null) _ = LoadScheduledAsync();
            RenderPane();
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = "Not sent: " + ex.Message; }
        finally { button.IsEnabled = true; }
    }

    internal static IReadOnlyList<string> SplitAddresses(string text) =>
        text.Split([',', ';', ' ', '\n', '\r', '\t'], StringSplitOptions.RemoveEmptyEntries).Select(a => a.Trim('<', '>')).ToList();

    private async Task SendNewAsync(Button button, DateTimeOffset? at = null, string? when = null)
    {
        var to = SplitAddresses(_composeTo);
        var cc = SplitAddresses(_composeCc);
        if (_composeAccount is null) { CheckedLine.Text = "Choose an account to send from."; return; }
        if (to.Count == 0) { CheckedLine.Text = "Add at least one address in To."; return; }
        if (to.Concat(cc).FirstOrDefault(a => !a.Contains('@')) is { } bad) { CheckedLine.Text = $"\u201C{bad}\u201D is not an email address."; return; }
        button.IsEnabled = false;
        try
        {
            // sendAt is left out entirely for Send now: the server refuses a null
            await _api!.SendMailAsync(at is { } sendAt
                ? new { accountId = _composeAccount, to, cc, subject = _composeSubject.Trim(), body = _composeBody, sendAt = sendAt.ToUniversalTime().ToString("o") }
                : new { accountId = _composeAccount, to, cc, subject = _composeSubject.Trim(), body = _composeBody } as object);
            CheckedLine.Text = at is null ? "Sent to " + string.Join(", ", to) : "Scheduled: " + when + ". Cancel it in Tasks.";
            if (at is not null) _ = LoadScheduledAsync();
            _composeTo = _composeCc = _composeSubject = _composeBody = "";
            ShowPane(MailPane.Empty);
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = "Not sent: " + ex.Message; button.IsEnabled = true; }
    }

    // the server already sanitized it (no scripts); the browser shows it as the sender laid it out
    private static void OpenHtml(string messageId, string html)
    {
        var path = System.IO.Path.Combine(System.IO.Path.GetTempPath(), $"nexus-mail-{messageId}.html");
        System.IO.File.WriteAllText(path, MailRenderer.Document(html));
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
