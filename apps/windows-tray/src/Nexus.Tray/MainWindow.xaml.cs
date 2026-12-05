using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Interop;
using System.Windows.Media.Imaging;
using System.Windows.Media;
using System.Windows.Shapes;
using System.Windows.Threading;
using Nexus.Tray.Models;
using Nexus.Tray.Services;

namespace Nexus.Tray;

public partial class MainWindow : Window
{
    private readonly SessionStore _store = new(SessionStore.DefaultPath);
    private readonly DispatcherTimer _poll = new() { Interval = TimeSpan.FromSeconds(60) };
    private NexusApiClient? _api;
    private RemoteControlAgent? _control;
    private string? _challengeToken;
    private string _displayName = "";
    private IReadOnlyList<PackageSummary> _packages = [];
    private IReadOnlyList<EmailThreadSummary> _threads = [];
    private Dictionary<string, string>? _lastPackageStatus;
    private HashSet<string>? _lastUnread;
    private bool _refreshing;

    public Action<string, string>? Notify { get; set; }
    public event Action? HiddenToTray;

    public MainWindow()
    {
        InitializeComponent();
        _poll.Tick += async (_, _) => await RefreshNowAsync();
        SourceInitialized += (_, _) => UseDarkTitleBar();
        Loaded += async (_, _) => await ResumeOrShowSignInAsync();
    }

    // ---------- window behaviour: close hides to the tray ----------

    protected override void OnClosing(CancelEventArgs e)
    {
        if (!App.IsQuitting)
        {
            e.Cancel = true;
            Hide();
            HiddenToTray?.Invoke();
            return;
        }
        _poll.Stop();
        base.OnClosing(e);
    }

    // ---------- session ----------

    private async Task ResumeOrShowSignInAsync()
    {
        var saved = _store.Load();
        if (saved is not null && Uri.TryCreate(saved.ServerUrl, UriKind.Absolute, out var url))
        {
            ServerBox.Text = saved.ServerUrl;
            try
            {
                var api = CreateClient(url);
                api.UseRefreshToken(saved.RefreshToken);
                var user = await api.ResumeAsync();
                if (user is not null)
                {
                    _api = api;
                    await EnterDashboardAsync(user.DisplayName);
                    return;
                }
                api.Dispose();
            }
            catch (Exception)
            {
                // server unreachable or URL no longer valid: fall through to sign in
            }
        }
        ShowSignIn();
    }

    private NexusApiClient CreateClient(Uri url)
    {
        var api = new NexusApiClient(url);
        api.RefreshTokenRotated += token =>
            _store.Save(new SavedSession(api.ServerUrl.ToString(), token, _displayName));
        return api;
    }

    private void ShowSignIn()
    {
        _poll.Stop();
        _control?.Dispose();
        _control = null;
        DashboardView.Visibility = Visibility.Collapsed;
        SignInView.Visibility = Visibility.Visible;
        PasswordStep.Visibility = Visibility.Visible;
        CodeStep.Visibility = Visibility.Collapsed;
        Motion.RiseIn(Beam, 0, 0, 1300);
        Motion.RiseIn(SignInHero, 100);
        Motion.RiseIn(SignInCard, 300, 48, 900);
    }

    private async void SignIn_Click(object sender, RoutedEventArgs e)
    {
        SignInError.Text = "";
        if (!Uri.TryCreate(ServerBox.Text.Trim(), UriKind.Absolute, out var url))
        {
            Fail("Enter the full server address, starting with https://");
            return;
        }
        if (UsernameBox.Text.Trim().Length == 0 || PasswordBox.Password.Length == 0)
        {
            Fail("Enter your username and password.");
            return;
        }

        NexusApiClient api;
        try { api = CreateClient(url); }
        catch (ArgumentException ex) { Fail(ex.Message); return; }

        await RunBusy(SignInButton, async () =>
        {
            var step = await api.SignInAsync(UsernameBox.Text.Trim(), PasswordBox.Password);
            PasswordBox.Clear();
            _api?.Dispose();
            _api = api;
            if (step is NeedsTwoFactor challenge)
            {
                _challengeToken = challenge.ChallengeToken;
                PasswordStep.Visibility = Visibility.Collapsed;
                CodeStep.Visibility = Visibility.Visible;
                Motion.SlideIn(CodeStep);
                CodeBox.Focus();
            }
            else if (step is SignedIn signedIn)
            {
                await EnterDashboardAsync(signedIn.Tokens.User.DisplayName);
            }
        });
        if (!ReferenceEquals(_api, api)) api.Dispose(); // sign-in failed: drop the unused client
    }

    private async void Verify_Click(object sender, RoutedEventArgs e)
    {
        SignInError.Text = "";
        if (_api is null || _challengeToken is null) { Back_Click(sender, e); return; }
        var code = CodeBox.Text.Trim();
        if (code.Length != 6 || !code.All(char.IsDigit)) { Fail("Enter the 6-digit code."); return; }

        await RunBusy(VerifyButton, async () =>
        {
            var tokens = await _api.VerifyTwoFactorAsync(_challengeToken, code);
            _challengeToken = null;
            CodeBox.Clear();
            await EnterDashboardAsync(tokens.User.DisplayName);
        });
    }

    private void Back_Click(object sender, RoutedEventArgs e)
    {
        _challengeToken = null;
        CodeBox.Clear();
        CodeStep.Visibility = Visibility.Collapsed;
        PasswordStep.Visibility = Visibility.Visible;
        Motion.SlideIn(PasswordStep);
    }

    private async Task RunBusy(Button button, Func<Task> work)
    {
        button.IsEnabled = false;
        Busy.Visibility = Visibility.Visible;
        try
        {
            await work();
        }
        catch (NexusApiException ex)
        {
            Fail(ex.Message);
        }
        catch (HttpRequestException)
        {
            Fail("Could not reach the server. Check the address and your connection.");
        }
        catch (TaskCanceledException)
        {
            Fail("The server took too long to answer.");
        }
        finally
        {
            button.IsEnabled = true;
            Busy.Visibility = Visibility.Hidden;
        }
    }

    private void Fail(string message)
    {
        SignInError.Text = message;
        Motion.Shake(SignInCard);
    }

    public async Task SignOutAsync()
    {
        if (_api is not null) await _api.SignOutAsync();
        _api?.Dispose();
        _api = null;
        _store.Clear();
        _lastPackageStatus = null;
        _lastUnread = null;
        Rows.Children.Clear();
        ShowSignIn();
    }

    private async void SignOut_Click(object sender, RoutedEventArgs e) => await SignOutAsync();

    // ---------- dashboard ----------

    private IReadOnlyList<EmailAccountSummary> _accounts = [];
    private IReadOnlyList<PcHostSummary> _hosts = [];
    private PcLiveSnapshot? _live;
    private IReadOnlyList<XccNodeSummary> _servers = [];

    private async Task EnterDashboardAsync(string displayName)
    {
        _displayName = displayName;
        UserLine.Text = displayName;
        SignInView.Visibility = Visibility.Collapsed;
        DashboardView.Visibility = Visibility.Visible;
        Motion.RiseIn(DashboardView, 0, 24, 700);
        _poll.Start();
        _control?.Dispose();
        _control = new RemoteControlAgent(_api!, (title, body) => Dispatcher.BeginInvoke(() => Notify?.Invoke(title, body)));
        await RefreshNowAsync();
    }

    /// <summary>Optional sections (no PC agent yet, no servers) must not take the whole refresh down.</summary>
    private static async Task<T?> Optional<T>(Task<T> task) where T : class
    {
        try { return await task; }
        catch (NexusApiException ex) when (ex.Status is 403 or 404) { return null; }
    }

    public void ShowError(string message) => CheckedLine.Text = message;

    public async Task RefreshNowAsync()
    {
        if (_api is null || _refreshing) return;
        _refreshing = true;
        try
        {
            var packagesTask = _api.GetPackagesAsync();
            var threadsTask = _api.GetThreadsAsync();
            var accountsTask = Optional(_api.GetMailAccountsAsync());
            var hostsTask = Optional(_api.GetPcStatusAsync());
            var serversTask = Optional(_api.GetServersAsync());
            _packages = (await packagesTask).Packages;
            _threads = (await threadsTask).Threads;
            _accounts = (await accountsTask)?.Accounts ?? [];
            _hosts = (await hostsTask)?.Hosts ?? [];
            _servers = (await serversTask)?.Nodes ?? [];
            _live = _hosts.Count > 0 ? await Optional(_api.GetPcLiveAsync(_hosts[0].Id)) : null;

            foreach (var p in Tracking.PackageChanges(_lastPackageStatus, _packages))
                Notify?.Invoke(Tracking.PackageTitle(p), Tracking.PackageState(p.Status).Label);
            var fresh = Tracking.NewUnread(_lastUnread, _threads);
            if (fresh.Count == 1) Notify?.Invoke("New mail", fresh[0].Subject);
            else if (fresh.Count > 1) Notify?.Invoke("New mail", $"{fresh.Count} new unread threads");

            _lastPackageStatus = _packages.ToDictionary(p => p.Id, p => p.Status);
            _lastUnread = _threads.Where(t => t.UnreadCount > 0).Select(t => t.Id).ToHashSet();

            CheckedLine.Text = "Checked " + DateTime.Now.ToString("t", CultureInfo.CurrentCulture);
            RenderView();
            Motion.Scan(ScanStreak, Panel.ActualWidth);
        }
        catch (NexusApiException ex) when (ex.Status == 401)
        {
            await SignOutAsync(); // session revoked elsewhere
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException)
        {
            CheckedLine.Text = "Could not reach the server. Retrying in a minute.";
        }
        finally
        {
            _refreshing = false;
        }
    }

    private async void Refresh_Click(object sender, RoutedEventArgs e) => await RefreshNowAsync();

    private void Nav_Checked(object sender, RoutedEventArgs e)
    {
        if (Rows is null) return; // fires during InitializeComponent
        RenderView();
        Motion.SlideIn(Rows);
    }

    private void RenderView()
    {
        Rows.Children.Clear();
        var unread = _threads.Count(t => t.UnreadCount > 0);
        InboxNavText.Text = unread > 0 ? $"Inbox  {unread}" : "Inbox";

        if (NavInbox.IsChecked == true) RenderInbox(unread);
        else if (NavPackages.IsChecked == true) RenderPackages();
        else if (NavPc.IsChecked == true) RenderPc();
        else if (NavServers.IsChecked == true) RenderServers();
        else if (NavAsk.IsChecked == true) RenderAssistant();
        else if (NavControl.IsChecked == true) RenderControl();
        else RenderOverview(unread);
    }

    // Overview answers one question: does anything need me right now?
    private void RenderOverview(int unread)
    {
        SetHeader("Right now", "What changed across mail, packages, this PC and your servers.");
        var moving = _packages.Where(p => p.Status is "out_for_delivery" or "exception").ToList();
        var troubled = _servers.Where(s => s.Status != "online").ToList();
        var pc = _hosts.FirstOrDefault();

        var list = Card();
        if (unread == 0 && moving.Count == 0 && troubled.Count == 0 && pc?.Status != "offline")
            list.Children.Add(EmptyRow("Nothing needs you. Mail is read, no package is out for delivery and every machine is online."));
        if (unread > 0)
            list.Children.Add(Row(Tone.Active, unread == 1 ? "1 unread thread" : $"{unread} unread threads",
                _threads.First(t => t.UnreadCount > 0).Subject, null, () => NavInbox.IsChecked = true));
        foreach (var p in moving)
        {
            var (label, tone) = Tracking.PackageState(p.Status);
            list.Children.Add(Row(tone, Tracking.PackageTitle(p), label, p.TrackingUrl));
        }
        foreach (var s in troubled)
            list.Children.Add(Row(ServerTone(s.Status), s.Name, Cap(s.Status) + LastSeen(s.LastHeartbeatAt), null, () => NavServers.IsChecked = true));
        if (pc?.Status == "offline")
            list.Children.Add(Row(Tone.Off, pc.Hostname, "Offline" + LastSeen(pc.LastHeartbeatAt), null, () => NavPc.IsChecked = true));
        Rows.Children.Add((UIElement)list.Parent);

        Rows.Children.Add(Section("At a glance"));
        var glance = Card();
        glance.Children.Add(Row(Tone.Off, "Mail", $"{_accounts.Count} account{(_accounts.Count == 1 ? "" : "s")} connected, {unread} unread", null, () => NavInbox.IsChecked = true));
        glance.Children.Add(Row(Tone.Off, "Packages", $"{_packages.Count} tracked, {_packages.Count(p => p.Status == "delivered")} delivered", null, () => NavPackages.IsChecked = true));
        glance.Children.Add(Row(pc is null ? Tone.Off : pc.Status == "online" ? Tone.Ok : Tone.Off, "This PC",
            pc is null ? "No agent paired" : pc.LatestMetric is { } m ? $"CPU {m.CpuPct:0}%, RAM {Pct(m.RamUsedMb, m.RamTotalMb):0}%" : Cap(pc.Status), null, () => NavPc.IsChecked = true));
        glance.Children.Add(Row(troubled.Count == 0 && _servers.Count > 0 ? Tone.Ok : _servers.Count == 0 ? Tone.Off : Tone.Warn, "Servers",
            $"{_servers.Count(s => s.Status == "online")} of {_servers.Count} online", null, () => NavServers.IsChecked = true));
        Rows.Children.Add((UIElement)glance.Parent);
    }

    private void RenderInbox(int unread)
    {
        SetHeader("Inbox", unread > 0 ? $"{unread} unread across every connected account." : "Every connected account, in one list.");

        var connect = new WrapPanel { Margin = new Thickness(0, 0, 0, 14) };
        connect.Children.Add(Glass("Connect Gmail", async b => await ConnectMailAsync(b, "gmail"), primary: true));
        connect.Children.Add(Glass("Connect Outlook", async b => await ConnectMailAsync(b, "outlook")));
        Rows.Children.Add(connect);

        if (_accounts.Count > 0)
        {
            var accounts = Card();
            foreach (var a in _accounts)
            {
                var tone = a.Status switch { "active" => Tone.Ok, "syncing" => Tone.Active, "needs_reauth" => Tone.Warn, _ => Tone.Bad };
                var meta = $"{Cap(a.Provider)}, {AccountState(a.Status)}" + (a.LastError is { Length: > 0 } err && tone != Tone.Ok ? $": {err}" : "");
                accounts.Children.Add(Row(tone, a.EmailAddress, meta, null,
                    action: ("Sync now", async b => { await _api!.SyncMailAccountAsync(a.Id); b.Content = "Syncing"; })));
            }
            Rows.Children.Add((UIElement)accounts.Parent);
        }

        var search = new TextBox { Text = _mailSearch ?? "", Width = 360, ToolTip = "Search every account, archived mail included", Margin = new Thickness(0, 0, 8, 0) };
        search.KeyDown += async (_, e) => { if (e.Key == System.Windows.Input.Key.Enter) await SearchMailAsync(search.Text); };
        var searchBar = new WrapPanel { Margin = new Thickness(0, 0, 0, 14) };
        searchBar.Children.Add(search);
        searchBar.Children.Add(Glass("Search all accounts", async _ => await SearchMailAsync(search.Text)));
        if (_mailSearch is not null) searchBar.Children.Add(Glass("Back to inbox", async _ => await SearchMailAsync("")));
        Rows.Children.Add(searchBar);

        var list = _mailSearch is null ? _threads : _searchResults;
        var threads = Card();
        if (list.Count == 0)
            threads.Children.Add(EmptyRow(_mailSearch is not null ? $"Nothing matches \"{_mailSearch}\"."
                : _accounts.Count == 0 ? "No mail yet. Connect Gmail or Outlook above; you can add as many accounts as you like."
                : "No threads yet. The first sync can take a minute."));
        foreach (var t in list)
        {
            var from = t.Participants.Count > 0 ? t.Participants[0] : "";
            var star = t.IsStarred ? "★ " : "";
            threads.Children.Add(Row(t.UnreadCount > 0 ? Tone.Active : Tone.Off, star + t.Subject, from + "  ·  " + t.Snippet, null,
                open: async () => await ToggleThreadAsync(t.Id), bold: t.UnreadCount > 0));
            if (_openThread == t.Id) threads.Children.Add(ThreadReader(t));
        }
        Rows.Children.Add((UIElement)threads.Parent);
    }

    private string? _mailSearch;
    private IReadOnlyList<EmailThreadSummary> _searchResults = [];
    private string? _openThread;
    private EmailThreadDetail? _threadDetail;

    private async Task SearchMailAsync(string text)
    {
        _openThread = null;
        if (string.IsNullOrWhiteSpace(text)) { _mailSearch = null; RenderView(); return; }
        _mailSearch = text.Trim();
        try { _searchResults = (await _api!.GetThreadsAsync(_mailSearch)).Threads; }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { _searchResults = []; CheckedLine.Text = "Search failed: " + ex.Message; }
        RenderView();
    }

    private async Task ToggleThreadAsync(string id)
    {
        if (_openThread == id) { _openThread = null; RenderView(); return; }
        _openThread = id;
        _threadDetail = null;
        RenderView();
        try
        {
            _threadDetail = await _api!.GetThreadAsync(id);
            if (_threadDetail.Thread.UnreadCount > 0)
            {
                await _api.UpdateThreadAsync(id, new { isRead = true });
                _threads = _threads.Select(t => t.Id == id ? t with { UnreadCount = 0 } : t).ToList();
                _searchResults = _searchResults.Select(t => t.Id == id ? t with { UnreadCount = 0 } : t).ToList();
            }
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or System.Text.Json.JsonException)
        {
            CheckedLine.Text = "Could not open that email: " + ex.Message;
        }
        if (_openThread == id && NavInbox.IsChecked == true) RenderView();
    }

    /// <summary>The open thread: every message as plain text, attachments, and the actions that mirror to Gmail or Outlook.</summary>
    private UIElement ThreadReader(EmailThreadSummary t)
    {
        var stack = new StackPanel { Margin = new Thickness(40, 4, 16, 16) };
        var detail = _threadDetail?.Thread.Id == t.Id ? _threadDetail : null;
        if (detail is null)
        {
            stack.Children.Add(new TextBlock { Text = "Opening...", Foreground = (Brush)FindResource("Muted"), FontSize = 12 });
            return stack;
        }

        var actions = new WrapPanel { Margin = new Thickness(0, 0, 0, 10) };
        actions.Children.Add(Glass(detail.Thread.IsStarred ? "Unstar" : "Star", async _ => await FlagThreadAsync(t.Id, new { isStarred = !detail.Thread.IsStarred })));
        actions.Children.Add(Glass("Archive", async _ => await FlagThreadAsync(t.Id, new { isArchived = true }, close: true)));
        actions.Children.Add(Glass("Mark unread", async _ => await FlagThreadAsync(t.Id, new { isRead = false }, close: true)));
        stack.Children.Add(actions);

        foreach (var m in detail.Messages)
        {
            var when = DateTime.TryParse(m.ReceivedAt, out var at) ? at.ToLocalTime().ToString("ddd d MMM, t", CultureInfo.CurrentCulture) : "";
            stack.Children.Add(new TextBlock { Text = m.FromAddr, FontSize = 13, FontWeight = FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap });
            stack.Children.Add(new TextBlock { Text = when + (m.ToAddrs.Count > 0 ? "  ·  to " + string.Join(", ", m.ToAddrs) : ""), FontSize = 12, Foreground = (Brush)FindResource("Muted"), Margin = new Thickness(0, 2, 0, 8), TextWrapping = TextWrapping.Wrap });
            stack.Children.Add(new TextBox
            {
                Text = m.BodyText.Trim(),
                IsReadOnly = true,
                TextWrapping = TextWrapping.Wrap,
                BorderThickness = new Thickness(0),
                Background = Brushes.Transparent,
                Foreground = (Brush)FindResource("Text2"),
                FontSize = 13,
                MaxHeight = 480,
                VerticalScrollBarVisibility = ScrollBarVisibility.Auto
            });
            var extras = new WrapPanel { Margin = new Thickness(0, 10, 0, 18) };
            if (m.BodyHtmlSanitized is { Length: > 0 } html)
                extras.Children.Add(Glass("View formatted", _ => { OpenHtml(m.Id, html); return Task.CompletedTask; }));
            foreach (var a in m.Attachments)
                extras.Children.Add(Glass($"{a.Filename} ({a.SizeBytes / 1024.0:0} KB)", async b => await SaveAttachmentAsync(b, a)));
            stack.Children.Add(extras);
        }
        return stack;
    }

    private async Task FlagThreadAsync(string id, object patch, bool close = false)
    {
        try
        {
            await _api!.UpdateThreadAsync(id, patch);
            if (close) _openThread = null;
            else _threadDetail = await _api.GetThreadAsync(id);
            if (_mailSearch is not null) _searchResults = (await _api.GetThreadsAsync(_mailSearch)).Threads;
            await RefreshNowAsync();
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = ex.Message; }
        RenderView();
    }

    // the server already sanitized it (no scripts); the browser shows it as the sender laid it out
    private static void OpenHtml(string messageId, string html)
    {
        var path = System.IO.Path.Combine(System.IO.Path.GetTempPath(), $"nexus-mail-{messageId}.html");
        System.IO.File.WriteAllText(path, "<!DOCTYPE html><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"script-src 'none'\">" + html);
        Process.Start(new ProcessStartInfo(path) { UseShellExecute = true });
    }

    private async Task SaveAttachmentAsync(Button button, EmailAttachment a)
    {
        try
        {
            button.IsEnabled = false;
            var bytes = await _api!.DownloadAttachmentAsync(a.Id);
            var folder = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile) + "\\Downloads";
            var name = string.Concat(a.Filename.Split(System.IO.Path.GetInvalidFileNameChars()));
            var path = System.IO.Path.Combine(folder, name.Length > 0 ? name : "attachment");
            for (var i = 1; System.IO.File.Exists(path); i++) path = System.IO.Path.Combine(folder, $"{System.IO.Path.GetFileNameWithoutExtension(name)} ({i}){System.IO.Path.GetExtension(name)}");
            await System.IO.File.WriteAllBytesAsync(path, bytes);
            // shows the file in Explorer instead of running it: attachments are untrusted
            Process.Start(new ProcessStartInfo("explorer.exe", $"/select,\"{path}\"") { UseShellExecute = true });
            CheckedLine.Text = "Saved to Downloads: " + System.IO.Path.GetFileName(path);
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or System.IO.IOException) { CheckedLine.Text = ex.Message; }
        finally { button.IsEnabled = true; }
    }

    private async Task ConnectMailAsync(Button button, string provider)
    {
        try
        {
            button.IsEnabled = false;
            var start = await _api!.StartMailOAuthAsync(provider);
            if (Uri.TryCreate(start.AuthorizationUrl, UriKind.Absolute, out var url) && url.Scheme == Uri.UriSchemeHttps)
            {
                Process.Start(new ProcessStartInfo(url.ToString()) { UseShellExecute = true });
                CheckedLine.Text = "Finish signing in in your browser, then press Refresh.";
            }
        }
        catch (NexusApiException ex)
        {
            CheckedLine.Text = ex.Message; // e.g. OAuth keys not set on the server yet
        }
        finally
        {
            button.IsEnabled = true;
        }
    }

    private void RenderPackages()
    {
        SetHeader("Packages", "Found in your mail automatically, or added here by tracking number.");

        var add = new DockPanel { Margin = new Thickness(0, 0, 0, 14), LastChildFill = true };
        var number = new TextBox { Width = 260, Margin = new Thickness(0, 0, 8, 0), ToolTip = "Tracking number" };
        var label = new TextBox { Width = 200, Margin = new Thickness(0, 0, 8, 0), ToolTip = "Label (optional)" };
        add.Children.Add(Field("Tracking number", number));
        add.Children.Add(Field("Label, optional", label));
        var addButton = Glass("Add package", async b =>
        {
            if (number.Text.Trim().Length < 6) { CheckedLine.Text = "Tracking numbers are at least 6 characters."; return; }
            try
            {
                await _api!.AddPackageAsync(number.Text.Trim(), label.Text);
                number.Clear(); label.Clear();
                await RefreshNowAsync();
            }
            catch (NexusApiException ex) { CheckedLine.Text = ex.Message; }
        }, primary: true);
        addButton.VerticalAlignment = VerticalAlignment.Bottom;
        addButton.HorizontalAlignment = HorizontalAlignment.Left;
        add.Children.Add(addButton);
        Rows.Children.Add(add);

        var list = Card();
        if (_packages.Count == 0) list.Children.Add(EmptyRow("No packages yet. Shipping emails add them on their own, or add a tracking number above."));
        foreach (var p in _packages)
        {
            var (state, tone) = Tracking.PackageState(p.Status);
            var eta = p.EstimatedDeliveryAt is not null && DateTime.TryParse(p.EstimatedDeliveryAt, out var when)
                ? ", due " + when.ToLocalTime().ToString("ddd d MMM", CultureInfo.CurrentCulture) : "";
            var open = _expandedPackage == p.Id;
            list.Children.Add(Row(tone, Tracking.PackageTitle(p), $"{p.CarrierName}, {state}{eta}  ·  {(open ? "Hide" : "Show")} history", null,
                open: async () => await TogglePackageAsync(p.Id)));
            if (open) list.Children.Add(PackageHistory(p));
        }
        Rows.Children.Add((UIElement)list.Parent);
    }

    private void RenderPc()
    {
        var host = _hosts.FirstOrDefault();
        if (host is null)
        {
            SetHeader("This PC", "Live load, temperatures and the busiest processes.");
            var empty = Card();
            empty.Children.Add(EmptyRow("No PC agent is paired yet. Install Nexus Agent with a pairing code from the web console (PC, then Pair this PC)."));
            Rows.Children.Add((UIElement)empty.Parent);
            return;
        }

        SetHeader(host.Hostname, $"{host.OsVersion}. {Cap(host.Status)}{LastSeen(host.LastHeartbeatAt)}.");
        if (host.LatestMetric is { } m)
        {
            var meters = new UniformGrid { Columns = 2, Margin = new Thickness(0, 0, 0, 4) };
            meters.Children.Add(Meter("CPU", m.CpuPct, m.CpuTempC is { } ct ? $"{m.CpuPct:0}%  ·  {ct:0}°C" : $"{m.CpuPct:0}%", host.CpuModel));
            meters.Children.Add(Meter("Memory", Pct(m.RamUsedMb, m.RamTotalMb), $"{m.RamUsedMb / 1024:0.0} of {m.RamTotalMb / 1024:0} GB", ""));
            meters.Children.Add(Meter("GPU", m.GpuPct ?? 0, m.GpuPct is null ? "No reading" : $"{m.GpuPct:0}%" + (m.GpuTempC is { } gt ? $"  ·  {gt:0}°C" : ""), host.GpuModel));
            meters.Children.Add(Meter("Disk", m.DiskUsedPct, $"{m.DiskUsedPct:0}% used", $"Up {Kbps(m.NetUpKbps)}, down {Kbps(m.NetDownKbps)}"));
            Rows.Children.Add(meters);
        }

        if (_live is { Processes.Count: > 0 })
        {
            Rows.Children.Add(Section("Busiest processes"));
            var procs = Card();
            foreach (var p in _live.Processes.OrderByDescending(p => p.CpuPct).Take(10))
                procs.Children.Add(Row(Tone.Off, p.ProcessName, $"CPU {p.CpuPct:0.0}%, {p.RamMb:0} MB" + (p.GpuPct is > 0 ? $", GPU {p.GpuPct:0}%" : ""), null));
            Rows.Children.Add((UIElement)procs.Parent);
        }
        if (_live is { DisksHealth.Count: > 0 })
        {
            Rows.Children.Add(Section("Drives"));
            var disks = Card();
            foreach (var d in _live.DisksHealth)
            {
                var ok = d.HealthStatus.Equals("healthy", StringComparison.OrdinalIgnoreCase) || d.HealthStatus.Equals("ok", StringComparison.OrdinalIgnoreCase);
                disks.Children.Add(Row(ok ? Tone.Ok : Tone.Warn, $"{d.Mount}  {d.Name}", $"{d.UsedGb:0} of {d.TotalGb:0} GB, {d.HealthStatus}" + (d.TemperatureC is { } t ? $", {t:0}°C" : ""), null));
            }
            Rows.Children.Add((UIElement)disks.Parent);
        }
    }

    private string? _expandedPackage;
    private PackageDetail? _packageDetail;

    private async Task TogglePackageAsync(string id)
    {
        if (_expandedPackage == id) { _expandedPackage = null; RenderView(); return; }
        _expandedPackage = id;
        _packageDetail = null;
        RenderView();
        try { _packageDetail = await _api!.GetPackageAsync(id); }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or System.Text.Json.JsonException) { CheckedLine.Text = "Could not load the tracking history."; }
        if (_expandedPackage == id && NavPackages.IsChecked == true) RenderView();
    }

    /// <summary>Every scan, newest first: the dot is filled for the latest step only.</summary>
    private UIElement PackageHistory(PackageSummary p)
    {
        var stack = new StackPanel { Margin = new Thickness(40, 0, 16, 14) };
        var detail = _packageDetail?.Package.Id == p.Id ? _packageDetail : null;
        if (detail is null)
            stack.Children.Add(new TextBlock { Text = "Loading history...", Foreground = (Brush)FindResource("Muted"), FontSize = 12 });
        else if (detail.Events.Count == 0)
            stack.Children.Add(new TextBlock
            {
                Text = "No scans yet. Steps appear from shipping emails, and every carrier scan shows up once the carrier's API key is on the server.",
                Foreground = (Brush)FindResource("Muted"), FontSize = 12, TextWrapping = TextWrapping.Wrap
            });
        else
        {
            var first = true;
            foreach (var ev in detail.Events.OrderByDescending(e => e.OccurredAt))
            {
                var when = DateTime.TryParse(ev.OccurredAt, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var at)
                    ? at.ToLocalTime().ToString("ddd d MMM, t", CultureInfo.CurrentCulture) : ev.OccurredAt;
                var dot = new Ellipse { Width = 8, Height = 8, Margin = new Thickness(0, 5, 12, 0), VerticalAlignment = VerticalAlignment.Top, Stroke = (Brush)FindResource("AccentText"), StrokeThickness = 1.5 };
                if (first) dot.Fill = (Brush)FindResource("AccentText");
                var text = new StackPanel();
                text.Children.Add(new TextBlock { Text = ev.Description.Length > 0 ? ev.Description : Tracking.PackageState(ev.Status).Label, FontSize = 13, TextWrapping = TextWrapping.Wrap, FontWeight = first ? FontWeights.SemiBold : FontWeights.Normal });
                text.Children.Add(new TextBlock { Text = ev.Location is { Length: > 0 } loc ? $"{when}  ·  {loc}" : when, FontSize = 12, Foreground = (Brush)FindResource("Muted") });
                var line = new DockPanel { Margin = new Thickness(0, 0, 0, 10) };
                line.Children.Add(dot);
                line.Children.Add(text);
                stack.Children.Add(line);
                first = false;
            }
        }
        if (p.TrackingUrl is { } url && Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps)
        {
            var link = new Button { Content = "Open carrier page", Style = (Style)FindResource("GhostButton"), HorizontalAlignment = HorizontalAlignment.Left };
            link.Click += (_, _) => Process.Start(new ProcessStartInfo(uri.ToString()) { UseShellExecute = true });
            stack.Children.Add(link);
        }
        return stack;
    }

    private void RenderServers()
    {
        SetHeader("Servers", "Every machine running the Nexus server agent.");
        if (_servers.Count == 0)
        {
            var empty = Card();
            empty.Children.Add(EmptyRow("No servers yet. Install the XCC agent on a Linux machine with a pairing code from the web console."));
            Rows.Children.Add((UIElement)empty.Parent);
            return;
        }
        foreach (var s in _servers)
        {
            var card = Card();
            card.Children.Add(Row(ServerTone(s.Status), s.Name, $"{s.Hostname}, {Cap(s.Status)}{LastSeen(s.LastHeartbeatAt)}", null, bold: true));
            if (s.LatestMetric is { } m)
            {
                var meters = new UniformGrid { Columns = 3, Margin = new Thickness(12, 0, 12, 8) };
                meters.Children.Add(Meter("CPU", m.CpuPct, $"{m.CpuPct:0}%  ·  load {m.Load1m:0.00}", $"{s.CpuCores} cores", compact: true));
                meters.Children.Add(Meter("Memory", Pct(m.RamUsedMb, m.RamTotalMb), $"{m.RamUsedMb / 1024:0.0} of {m.RamTotalMb / 1024:0.0} GB", "", compact: true));
                meters.Children.Add(Meter("Disk", Pct(m.DiskUsedGb, m.DiskTotalGb), $"{m.DiskUsedGb:0} of {m.DiskTotalGb:0} GB", "", compact: true));
                card.Children.Add(meters);
            }
            var down = s.Services.Where(x => x.ActiveState != "active").ToList();
            foreach (var svc in down)
                card.Children.Add(Row(Tone.Bad, svc.UnitName, $"{svc.ActiveState} ({svc.SubState})", null));
            if (s.Services.Count > 0 && down.Count == 0)
                card.Children.Add(Row(Tone.Ok, $"{s.Services.Count} watched services", "All running", null));
            Rows.Children.Add((UIElement)card.Parent);
        }
    }

    // ---------- assistant ----------

    private readonly List<ChatTurn> _chat = [];
    private readonly List<(bool FromUser, string Text, IReadOnlyList<AssistantAction> Actions, bool Error, IReadOnlyList<PendingControl> Pending, IReadOnlyList<PendingControl> Shots)> _bubbles = [];
    private readonly Dictionary<string, string> _decided = [];
    private bool _thinking;

    private void RenderAssistant()
    {
        SetHeader("Ask Nexus", "Reads your mail, packages, PC and servers. It can mark mail read, star, archive and track packages; it cannot send or delete.");

        var input = new TextBox { Height = double.NaN, MinHeight = 44, AcceptsReturn = false, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 8, 0), VerticalContentAlignment = VerticalAlignment.Center };
        var send = Glass("Send", async _ => await SendChatAsync(input.Text), primary: true);
        send.IsEnabled = !_thinking;
        input.KeyDown += async (_, e) => { if (e.Key == System.Windows.Input.Key.Enter) await SendChatAsync(input.Text); };
        var bar = new DockPanel { Margin = new Thickness(0, 0, 0, 14) };
        DockPanel.SetDock(send, Dock.Right);
        bar.Children.Add(send);
        bar.Children.Add(input);

        if (_bubbles.Count == 0)
        {
            var prompts = new WrapPanel { Margin = new Thickness(0, 0, 0, 14) };
            foreach (var p in new[] { "Brief me: what needs my attention?", "Summarize my unread email", "Where are my packages?", "How is my PC doing?", "Are my servers OK?" })
            {
                var b = Glass(p, async _ => await SendChatAsync(p));
                b.Margin = new Thickness(0, 0, 8, 8);
                prompts.Children.Add(b);
            }
            Rows.Children.Add(prompts);
        }

        foreach (var (fromUser, text, actions, error, pending, shots) in _bubbles)
        {
            var stack = new StackPanel();
            stack.Children.Add(new TextBlock
            {
                Text = text,
                TextWrapping = TextWrapping.Wrap,
                FontSize = 14,
                Foreground = (Brush)FindResource(error ? "CriticalText" : "Text")
            });
            foreach (var a in actions)
                stack.Children.Add(new TextBlock { Text = "✓ " + a.Summary, FontSize = 12, Margin = new Thickness(0, 6, 0, 0), Foreground = (Brush)FindResource("AccentText") });
            foreach (var p in pending) stack.Children.Add(ConfirmBox(p));
            foreach (var shot in shots) stack.Children.Add(Screenshot(shot.Id, shot.Summary));
            Rows.Children.Add(new Border
            {
                Child = stack,
                Padding = new Thickness(14, 10, 14, 10),
                Margin = new Thickness(fromUser ? 120 : 0, 0, fromUser ? 0 : 120, 10),
                HorizontalAlignment = fromUser ? HorizontalAlignment.Right : HorizontalAlignment.Left,
                CornerRadius = new CornerRadius(14),
                Background = fromUser ? new SolidColorBrush(Color.FromRgb(0x23, 0x1E, 0x2B)) : (Brush)FindResource("Surface"),
                BorderBrush = fromUser ? new SolidColorBrush(Color.FromRgb(0x36, 0x2E, 0x45)) : (Brush)FindResource("Border"),
                BorderThickness = new Thickness(1)
            });
        }
        if (_thinking)
            Rows.Children.Add(new TextBlock { Text = "Thinking...", Foreground = (Brush)FindResource("Muted"), Margin = new Thickness(2, 0, 0, 10) });

        Rows.Children.Add(bar);
        Dispatcher.BeginInvoke(() => { input.Focus(); (Rows.Parent as ScrollViewer)?.ScrollToEnd(); }, DispatcherPriority.Loaded);
    }

    private async Task SendChatAsync(string text)
    {
        var content = text.Trim();
        if (content.Length == 0 || _thinking || _api is null) return;
        _chat.Add(new ChatTurn("user", content));
        _bubbles.Add((true, content, [], false, [], []));
        _thinking = true;
        RenderView();
        try
        {
            var reply = await _api.ChatAsync(_chat.TakeLast(20).ToList());
            _chat.Add(new ChatTurn("assistant", reply.Reply));
            _bubbles.Add((false, reply.Reply, reply.Actions, false, reply.Pending ?? [], reply.Screenshots ?? []));
            if (reply.Actions.Count > 0) _ = RefreshNowAsync();
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException)
        {
            _chat.RemoveAt(_chat.Count - 1);
            _bubbles.Add((false, ex is HttpRequestException ? "Could not reach the server." : ex.Message, [], true, [], []));
        }
        finally
        {
            _thinking = false;
            if (NavAsk.IsChecked == true) RenderView();
        }
    }

    // ---------- remote control ----------

    private IReadOnlyList<ControlDevice> _devices = [];
    private string _closeAppText = "";
    private readonly List<PendingControl> _controlShots = [];
    private readonly Dictionary<string, BitmapImage> _shotCache = [];

    /// <summary>A command the assistant prepared: nothing happens on the machine until Confirm.</summary>
    private UIElement ConfirmBox(PendingControl p)
    {
        var panel = new DockPanel { Margin = new Thickness(0, 10, 0, 0) };
        if (_decided.TryGetValue(p.Id, out var outcome))
        {
            panel.Children.Add(new TextBlock { Text = outcome + ": " + p.Summary, FontSize = 12, Foreground = (Brush)FindResource("Muted"), TextWrapping = TextWrapping.Wrap });
            return panel;
        }
        async Task Decide(bool confirm)
        {
            try
            {
                var c = await _api!.DecideControlAsync(p.Id, confirm);
                _decided[p.Id] = c.Status == "queued" ? "Sent" : c.Status == "cancelled" ? "Cancelled" : Cap(c.Status);
            }
            catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { _decided[p.Id] = "Failed: " + ex.Message; }
            RenderView();
        }
        var no = Glass("Cancel", _ => Decide(false));
        var yes = Glass("Confirm", _ => Decide(true), primary: true);
        DockPanel.SetDock(no, Dock.Right);
        DockPanel.SetDock(yes, Dock.Right);
        panel.Children.Add(no);
        panel.Children.Add(yes);
        panel.Children.Add(new TextBlock { Text = p.Summary, FontSize = 13, FontWeight = FontWeights.SemiBold, VerticalAlignment = VerticalAlignment.Center, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 10, 0) });
        return panel;
    }

    /// <summary>The screenshot, fetched once; click opens it full size in the Windows photo viewer.</summary>
    private UIElement Screenshot(string id, string summary)
    {
        var holder = new Border { Margin = new Thickness(0, 10, 0, 0), CornerRadius = new CornerRadius(10), ClipToBounds = true, Cursor = System.Windows.Input.Cursors.Hand, ToolTip = summary + " (click to open)" };
        var img = new Image { MaxHeight = 380, Stretch = Stretch.Uniform, HorizontalAlignment = HorizontalAlignment.Left };
        holder.Child = img;
        holder.MouseLeftButtonUp += (_, _) => OpenShot(id);
        if (_shotCache.TryGetValue(id, out var cached)) img.Source = cached;
        else
        {
            holder.Child = new TextBlock { Text = "Loading " + summary + "...", Foreground = (Brush)FindResource("Muted"), FontSize = 12 };
            _ = LoadShotAsync(id, holder, img);
        }
        return holder;
    }

    private async Task LoadShotAsync(string id, Border holder, Image img)
    {
        try
        {
            var bytes = await _api!.GetControlImageAsync(id);
            var bmp = new BitmapImage();
            bmp.BeginInit();
            bmp.CacheOption = BitmapCacheOption.OnLoad;
            bmp.StreamSource = new System.IO.MemoryStream(bytes);
            bmp.EndInit();
            bmp.Freeze();
            _shotCache[id] = bmp;
            img.Source = bmp;
            holder.Child = img;
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or NotSupportedException)
        {
            holder.Child = new TextBlock { Text = "The screenshot is no longer available.", Foreground = (Brush)FindResource("Muted"), FontSize = 12 };
        }
    }

    private void OpenShot(string id)
    {
        if (!_shotCache.TryGetValue(id, out var bmp)) return;
        var path = System.IO.Path.Combine(System.IO.Path.GetTempPath(), $"nexus-screenshot-{id[..8]}.jpg");
        var encoder = new JpegBitmapEncoder { QualityLevel = 92 };
        encoder.Frames.Add(BitmapFrame.Create(bmp));
        using (var f = System.IO.File.Create(path)) encoder.Save(f);
        Process.Start(new ProcessStartInfo(path) { UseShellExecute = true });
    }

    private void RenderControl()
    {
        SetHeader("Remote control", "Every machine signed in to this app. Shut down and restart give a 60-second warning you can cancel.");
        _ = LoadDevicesAsync();

        var startup = new CheckBox
        {
            Content = "Start Nexus with Windows (hidden in the tray), so this machine stays reachable after a restart",
            IsChecked = Startup.IsEnabled,
            Foreground = (Brush)FindResource("Text2"),
            Margin = new Thickness(0, 0, 0, 16)
        };
        startup.Click += (_, _) => Startup.Set(startup.IsChecked == true);
        Rows.Children.Add(startup);

        if (_devices.Count == 0) { Rows.Children.Add(EmptyRow("Looking for machines...")); }
        foreach (var d in _devices)
        {
            var self = d.DeviceId == RemoteControlAgent.DeviceId;
            Rows.Children.Add(Section(d.Name + (self ? "  (this machine)" : "") + (d.Online ? "" : "  · offline")));
            var card = Card();
            var shots = new WrapPanel { Margin = new Thickness(16, 12, 16, 4) };
            foreach (var s in d.Screens)
                shots.Children.Add(Spaced(Glass($"Screenshot screen {s.Index + 1}{(s.Primary ? " (main)" : "")}", _ => RunControlAsync(d, "screenshot", s.Index))));
            if (d.Screens.Count > 1) shots.Children.Add(Spaced(Glass("All screens", _ => RunControlAsync(d, "screenshot", "all"))));
            card.Children.Add(shots);

            var power = new WrapPanel { Margin = new Thickness(16, 4, 16, 4) };
            power.Children.Add(Spaced(Glass("Lock", _ => RunControlAsync(d, "lock"))));
            power.Children.Add(Spaced(Glass("Sleep", _ => RunControlAsync(d, "sleep", ask: $"Put {d.Name} to sleep?"))));
            power.Children.Add(Spaced(Glass("Restart", _ => RunControlAsync(d, "restart", ask: $"Restart {d.Name} in 60 seconds?"))));
            power.Children.Add(Spaced(Glass("Shut down", _ => RunControlAsync(d, "shutdown", ask: $"Shut down {d.Name} in 60 seconds?"))));
            power.Children.Add(Spaced(Glass("Cancel shutdown", _ => RunControlAsync(d, "cancel_shutdown"))));
            card.Children.Add(power);

            var kill = new DockPanel { Margin = new Thickness(16, 4, 16, 14) };
            var name = new TextBox { Text = _closeAppText, MinWidth = 200, VerticalContentAlignment = VerticalAlignment.Center, ToolTip = "Process name, e.g. chrome or Discord" };
            name.TextChanged += (_, _) => _closeAppText = name.Text;
            var close = Glass("Close app", _ => RunControlAsync(d, "kill_app", name: name.Text.Trim(), ask: $"Force-close every \"{name.Text.Trim()}\" process on {d.Name}? Unsaved work is lost."));
            DockPanel.SetDock(close, Dock.Right);
            close.Margin = new Thickness(8, 0, 0, 0);
            kill.Children.Add(close);
            kill.Children.Add(name);
            card.Children.Add(kill);
            Rows.Children.Add((UIElement)card.Parent);
        }

        foreach (var shot in _controlShots.AsEnumerable().Reverse().Take(3)) Rows.Children.Add(Screenshot(shot.Id, shot.Summary));
    }

    private static UIElement Spaced(Button b) { b.Margin = new Thickness(0, 0, 8, 8); return b; }

    private async Task LoadDevicesAsync()
    {
        try
        {
            var list = (await _api!.GetControlDevicesAsync()).Devices;
            var changed = list.Count != _devices.Count || list.Zip(_devices).Any(x => x.First.DeviceId != x.Second.DeviceId || x.First.Online != x.Second.Online || x.First.Screens.Count != x.Second.Screens.Count);
            _devices = list;
            if (changed && NavControl.IsChecked == true) RenderView();
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = "Could not load machines."; }
    }

    private async Task RunControlAsync(ControlDevice d, string kind, object? screen = null, string? name = null, string? ask = null)
    {
        if (kind == "kill_app" && string.IsNullOrWhiteSpace(name)) { CheckedLine.Text = "Type the app's process name first."; return; }
        if (ask is not null && MessageBox.Show(this, ask, "Nexus", MessageBoxButton.YesNo, MessageBoxImage.Warning) != MessageBoxResult.Yes) return;
        try
        {
            var cmd = await _api!.SendControlAsync(d.DeviceId, kind, screen, name);
            CheckedLine.Text = cmd.Summary + "...";
            for (var i = 0; i < 40 && cmd.Status is "queued" or "sent"; i++)
            {
                await Task.Delay(500);
                cmd = await _api.GetControlAsync(cmd.Id);
            }
            CheckedLine.Text = cmd.Message ?? (cmd.Status is "queued" or "sent" ? $"{d.Name} has not picked it up yet." : Cap(cmd.Status));
            if (cmd.HasImage)
            {
                _controlShots.Add(new PendingControl(cmd.Id, cmd.Summary));
                if (NavControl.IsChecked == true) RenderView();
            }
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = ex.Message; }
    }

    // ---------- building blocks ----------

    private void SetHeader(string title, string sub)
    {
        ViewTitle.Text = title;
        ViewSub.Text = sub;
    }

    private static string Cap(string s) => s.Length == 0 ? s : char.ToUpperInvariant(s[0]) + s[1..].Replace('_', ' ');
    private static double Pct(double used, double total) => total <= 0 ? 0 : Math.Clamp(used / total * 100, 0, 100);
    private static string Kbps(double k) => k >= 1024 ? $"{k / 1024:0.0} MB/s" : $"{k:0} KB/s";
    private static Tone ServerTone(string status) => status switch { "online" => Tone.Ok, "degraded" => Tone.Warn, "critical" => Tone.Bad, _ => Tone.Off };

    private static string AccountState(string status) => status switch
    {
        "active" => "synced",
        "syncing" => "syncing",
        "needs_reauth" => "sign in again",
        _ => "sync failed"
    };

    private static string LastSeen(string? iso)
    {
        if (iso is null || !DateTime.TryParse(iso, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var at)) return "";
        var ago = DateTime.UtcNow - at;
        return ago.TotalMinutes < 1 ? ", seen just now"
            : ago.TotalHours < 1 ? $", seen {ago.TotalMinutes:0} min ago"
            : ago.TotalDays < 1 ? $", seen {ago.TotalHours:0} h ago"
            : $", seen {ago.TotalDays:0} d ago";
    }

    /// <summary>A surface card; callers add rows to the returned panel and add <c>panel.Parent</c> to the view.</summary>
    private StackPanel Card()
    {
        var panel = new StackPanel();
        _ = new Border
        {
            Child = panel,
            Background = (Brush)FindResource("Surface"),
            BorderBrush = (Brush)FindResource("Border"),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(14),
            Margin = new Thickness(0, 0, 0, 14),
            ClipToBounds = true
        };
        return panel;
    }

    private UIElement Section(string text) => new TextBlock
    {
        Text = text,
        FontSize = 13,
        FontWeight = FontWeights.SemiBold,
        Foreground = (Brush)FindResource("Text2"),
        Margin = new Thickness(2, 8, 0, 8)
    };

    private UIElement Field(string caption, TextBox box)
    {
        var stack = new StackPanel { Margin = new Thickness(0, 0, 0, 0) };
        stack.Children.Add(new TextBlock { Text = caption, Style = (Style)FindResource("FieldLabel"), Margin = new Thickness(0, 0, 0, 6) });
        stack.Children.Add(box);
        return stack;
    }

    private Button Glass(string text, Func<Button, Task> onClick, bool primary = false)
    {
        var b = new Button { Content = text, Style = (Style)FindResource(primary ? "PillButton" : "GlassButton"), Margin = new Thickness(0, 0, 8, 0) };
        b.Click += async (_, _) => await onClick(b);
        return b;
    }

    private UIElement Meter(string name, double pct, string value, string detail, bool compact = false)
    {
        var fill = new Border { Background = (Brush)FindResource("Ribbon"), CornerRadius = new CornerRadius(3), HorizontalAlignment = HorizontalAlignment.Left };
        var track = new Border { Background = (Brush)FindResource("Track"), CornerRadius = new CornerRadius(3), Height = 6, Margin = new Thickness(0, 10, 0, 8), Child = fill };
        track.SizeChanged += (_, e) => fill.Width = e.NewSize.Width * Math.Clamp(pct, 0, 100) / 100;

        var stack = new StackPanel();
        stack.Children.Add(new TextBlock { Text = name, FontSize = 12, Foreground = (Brush)FindResource("Text2") });
        stack.Children.Add(new TextBlock { Text = value, FontSize = compact ? 15 : 20, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 4, 0, 0) });
        stack.Children.Add(track);
        if (detail.Length > 0)
            stack.Children.Add(new TextBlock { Text = detail, FontSize = 12, Foreground = (Brush)FindResource("Muted"), TextTrimming = TextTrimming.CharacterEllipsis });
        if (compact) return new Border { Child = stack, Margin = new Thickness(4, 4, 12, 4) };
        return new Border
        {
            Child = stack,
            Background = (Brush)FindResource("Surface"),
            BorderBrush = (Brush)FindResource("Border"),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(14),
            Padding = new Thickness(18, 16, 18, 14),
            Margin = new Thickness(0, 0, 12, 12)
        };
    }

    private UIElement Row(Tone tone, string title, string meta, string? link, Action? open = null, bool bold = false,
        (string Label, Func<Button, Task> Run)? action = null)
    {
        var dot = new Ellipse { Width = 10, Height = 10, Margin = new Thickness(0, 5, 14, 0), VerticalAlignment = VerticalAlignment.Top };
        var brush = tone switch
        {
            Tone.Ok => (Brush)FindResource("Healthy"),
            Tone.Warn => (Brush)FindResource("Warning"),
            Tone.Bad => (Brush)FindResource("Critical"),
            Tone.Active => (Brush)FindResource("AccentText"),
            _ => (Brush)FindResource("Offline")
        };
        if (tone == Tone.Off) { dot.Stroke = brush; dot.StrokeThickness = 2; }
        else dot.Fill = brush;

        var text = new StackPanel();
        text.Children.Add(new TextBlock { Text = title, FontSize = 14, FontWeight = bold ? FontWeights.SemiBold : FontWeights.Medium, TextTrimming = TextTrimming.CharacterEllipsis });
        text.Children.Add(new TextBlock { Text = meta, FontSize = 12, Foreground = (Brush)FindResource("Muted"), Margin = new Thickness(0, 2, 0, 0), TextTrimming = TextTrimming.CharacterEllipsis });

        var line = new DockPanel();
        line.Children.Add(dot);
        if (action is { } a)
        {
            var b = Glass(a.Label, a.Run);
            b.Height = 32;
            b.Margin = new Thickness(12, 0, 0, 0);
            DockPanel.SetDock(b, Dock.Right);
            line.Children.Add(b);
        }
        line.Children.Add(text);
        var row = new Border
        {
            Child = line,
            Padding = new Thickness(16, 12, 16, 12),
            BorderBrush = (Brush)FindResource("RowLine"),
            BorderThickness = new Thickness(0, 0, 0, 1),
            Background = Brushes.Transparent
        };
        row.MouseEnter += (_, _) => row.Background = (Brush)FindResource("RowHover");
        row.MouseLeave += (_, _) => row.Background = Brushes.Transparent;
        if (open is not null)
        {
            row.Cursor = System.Windows.Input.Cursors.Hand;
            row.MouseLeftButtonUp += (_, _) => open();
        }
        else if (link is not null && Uri.TryCreate(link, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps)
        {
            row.Cursor = System.Windows.Input.Cursors.Hand;
            row.ToolTip = "Open carrier tracking";
            row.MouseLeftButtonUp += (_, _) => Process.Start(new ProcessStartInfo(uri.ToString()) { UseShellExecute = true });
        }
        return row;
    }

    private UIElement EmptyRow(string message) => new TextBlock
    {
        Text = message,
        Foreground = (Brush)FindResource("Muted"),
        FontSize = 13,
        TextWrapping = TextWrapping.Wrap,
        Margin = new Thickness(16, 18, 16, 18)
    };

    private void OpenWeb_Click(object sender, RoutedEventArgs e)
    {
        var url = _api?.ServerUrl.ToString() ?? ServerBox.Text;
        if (Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps)
            Process.Start(new ProcessStartInfo(new Uri(uri, "/dashboard").ToString()) { UseShellExecute = true });
    }

    // ---------- native dark title bar ----------

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

    private void UseDarkTitleBar()
    {
        const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;
        var on = 1;
        _ = DwmSetWindowAttribute(new WindowInteropHelper(this).Handle, DWMWA_USE_IMMERSIVE_DARK_MODE, ref on, sizeof(int));
    }
}
