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
        SourceInitialized += (_, _) => { UseDarkTitleBar(); SetUpChrome(); };
        Loaded += async (_, _) => { PlayLoader(); await StartSessionAsync(); };
    }

    private bool _sessionStarted;

    /// <summary>Restores the saved session once, whether the window opens or the app starts hidden in the tray
    /// (login autostart uses --tray, and the wake word needs a session to run).</summary>
    public async Task StartSessionAsync()
    {
        if (_sessionStarted) return;
        _sessionStarted = true;
        _ = EnsureVoiceInstalledAsync(); // in the background: the window never waits for the download
        await ResumeOrShowSignInAsync();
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
                _ = LoaderStatusLaterAsync(url.Host);
                // an unreachable server must not hold the launch forever
                using var patience = new CancellationTokenSource(TimeSpan.FromSeconds(15));
                var user = await api.ResumeAsync(patience.Token);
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
        StopJobWatch();
        StopCompanion(); // signed out: nothing acts on this PC until the owner signs in again
        _control?.Dispose();
        _control = null;
        DashboardView.Visibility = Visibility.Collapsed;
        RefreshButton.Visibility = Visibility.Collapsed;
        SignInView.Visibility = Visibility.Visible;
        PasswordStep.Visibility = Visibility.Visible;
        CodeStep.Visibility = Visibility.Collapsed;
        _ = HideLoaderAsync(() =>
        {
            Motion.RiseIn(SignInHero, 100);
            Motion.RiseIn(SignInCard, 300, 48, 900);
        });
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
        StopWakeWord();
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
        StartWakeWord(); // "Jarvis" listens only while signed in
        _displayName = displayName;
        ShowIdentity();
        ServerLine.Text = _api!.ServerUrl.Host;
        UserSub.Text = "Owner";
        SignInView.Visibility = Visibility.Collapsed;
        DashboardView.Visibility = Visibility.Visible;
        RefreshButton.Visibility = Visibility.Visible;
        _poll.Start();
        StartJobWatch();
        _control?.Dispose();
        _control = new RemoteControlAgent(_api!, (title, body) => Dispatcher.BeginInvoke(() => Notify?.Invoke(title, body)));
        StartCompanion();
        var launching = !_loaderDone;
        if (!launching) Motion.RiseIn(DashboardView, 0, 24, 700);
        try { await RefreshNowAsync(); }
        finally { if (launching) await HideLoaderAsync(() => Motion.RiseIn(DashboardView, 0, 24, 700)); } // never leave the app covered
    }

    /// <summary>Optional sections (no PC agent yet, no servers) must not take the whole refresh down.</summary>
    private static async Task<T?> Optional<T>(Task<T> task) where T : class
    {
        try { return await task; }
        catch (NexusApiException ex) when (ex.Status is 403 or 404) { return null; }
    }

    private static async Task<T?> Soft<T>(Task<T> task) where T : class
    {
        try { return await task; }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or System.Text.Json.JsonException) { return null; }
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
            // Home extras: a failure here only empties its card
            _summary = (await Soft(_api.GetLatestSummaryAsync()))?.Notifications.FirstOrDefault() ?? _summary;
            _security = (await Soft(_api.GetSecurityEventsAsync()))?.Events ?? _security;
            _pcHistory = _hosts.Count == 0 ? [] : (await Soft(_api.GetPcAnalyticsAsync()))?.Points ?? _pcHistory;
            UserSub.Text = _accounts.FirstOrDefault()?.EmailAddress ?? "Owner";
            await SyncProfileAsync();
            _mailDirty = true;

            foreach (var p in Tracking.PackageChanges(_lastPackageStatus, _packages))
                Alert(Tracking.PackageTitle(p), Tracking.PackageState(p.Status).Label);
            var fresh = Tracking.NewUnread(_lastUnread, _threads);
            if (fresh.Count == 1) Alert("New mail", fresh[0].Subject);
            else if (fresh.Count > 1) Alert("New mail", $"{fresh.Count} new unread threads");

            _lastPackageStatus = _packages.ToDictionary(p => p.Id, p => p.Status);
            _lastUnread = _threads.Where(t => t.UnreadCount > 0).Select(t => t.Id).ToHashSet();

            RefreshButton.ToolTip = "Refresh (last checked " + DateTime.Now.ToString("t", CultureInfo.CurrentCulture) + ")";
            RenderView();
            Motion.Scan(ScanStreak, Panel.ActualWidth);
            _ = LoadSenderPicturesAsync();
            _ = LoadRemindersAsync();
            _ = LoadScheduledAsync();
            _ = ReloadSheetAsync();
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
        HeaderTools.Children.Clear();
        var unread = _threads.Count(t => t.UnreadCount > 0);
        InboxBadge.Visibility = unread > 0 ? Visibility.Visible : Visibility.Collapsed;
        InboxBadgeText.Text = unread.ToString(CultureInfo.CurrentCulture);

        var mail = NavInbox.IsChecked == true;
        Workspace.Visibility = mail ? Visibility.Visible : Visibility.Collapsed;
        RowsScroll.Visibility = mail ? Visibility.Collapsed : Visibility.Visible;

        if (mail) RenderMailWorkspace(unread);
        else if (NavPackages.IsChecked == true) RenderPackages();
        else if (NavPc.IsChecked == true) RenderPc();
        else if (NavServers.IsChecked == true) RenderServers();
        else if (NavAsk.IsChecked == true) RenderAssistant();
        else if (NavControl.IsChecked == true) RenderControl();
        else if (NavSettings.IsChecked == true) RenderSettings();
        else if (NavTasks.IsChecked == true) RenderTasks();
        else RenderHome(unread);
    }

    // ---------- sidebar: search and account ----------

    private void Window_PreviewKeyDown(object sender, System.Windows.Input.KeyEventArgs e)
    {
        var ctrl = (System.Windows.Input.Keyboard.Modifiers & System.Windows.Input.ModifierKeys.Control) != 0;
        if (!_scratchHotkey && ctrl && (System.Windows.Input.Keyboard.Modifiers & System.Windows.Input.ModifierKeys.Shift) != 0 && e.Key == System.Windows.Input.Key.N)
        {
            ToggleScratchpad();
            e.Handled = true;
            return;
        }
        if (ctrl && e.Key == System.Windows.Input.Key.K && DashboardView.Visibility == Visibility.Visible)
        {
            OpenPalette();
            e.Handled = true;
        }
    }

    private void SearchBox_TextChanged(object sender, TextChangedEventArgs e) =>
        SearchHint.Visibility = SearchBox.Text.Length == 0 ? Visibility.Visible : Visibility.Collapsed;

    // the sidebar box is the palette's front door: it opens Ctrl+K, which searches mail and everything else
    private void SearchBox_GotFocus(object sender, System.Windows.Input.KeyboardFocusChangedEventArgs e)
    {
        if (DashboardView.Visibility == Visibility.Visible && Palette.Visibility != Visibility.Visible) OpenPalette();
    }

    private async void SearchBox_KeyDown(object sender, System.Windows.Input.KeyEventArgs e)
    {
        if (e.Key == System.Windows.Input.Key.Escape) { SearchBox.Clear(); Keyboard_ClearFocus(); return; }
        if (e.Key != System.Windows.Input.Key.Enter || string.IsNullOrWhiteSpace(SearchBox.Text)) return;
        await SearchMailAsync(SearchBox.Text);
        NavInbox.IsChecked = true;
    }

    private void Keyboard_ClearFocus() => System.Windows.Input.Keyboard.ClearFocus();

    private void Account_Click(object sender, RoutedEventArgs e)
    {
        var b = (Button)sender;
        b.ContextMenu.PlacementTarget = b;
        b.ContextMenu.Placement = PlacementMode.Top;
        b.ContextMenu.IsOpen = true;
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
            list.Children.Add(Row(tone, Tracking.PackageTitle(p), $"{p.CarrierName}, {state}{eta}  ·  Details", null,
                open: async () => await OpenPackageAsync(p.Id)));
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
            if (host.AlertLevel is "warn" or "crit" && host.AlertReasons is { Count: > 0 } why)
            {
                var alert = Card();
                Outline((Border)alert.Parent, PcAlert(host));
                alert.Children.Add(EmptyRow((host.AlertLevel == "crit" ? "Critical: " : "Warning: ") + string.Join("; ", why)));
                Rows.Children.Insert(Rows.Children.IndexOf(meters), (UIElement)alert.Parent);
            }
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
    private UIElement PackageHistory(PackageSummary p, bool withLink = true)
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
                    ? at.ToLocalTime().ToString("ddd d MMM", CultureInfo.CurrentCulture) + ", " + at.ToLocalTime().ToString("t", CultureInfo.CurrentCulture) : ev.OccurredAt;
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
        if (withLink && p.TrackingUrl is { } url && Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps)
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
            Outline((Border)card.Parent, ServerAlert(s));
            card.Children.Add(Row(ServerTone(s.Status), s.Name, $"{s.Hostname}, {Cap(s.Status)}{LastSeen(s.LastHeartbeatAt)}", null, bold: true));
            if (s.LatestMetric is { } m)
            {
                var meters = new UniformGrid { Columns = 3, Margin = new Thickness(12, 0, 12, 8) };
                meters.Children.Add(Meter("CPU", m.CpuPct, $"{m.CpuPct:0}%  ·  load {m.Load1m:0.00}", $"{s.CpuCores} cores", compact: true));
                meters.Children.Add(Meter("Memory", Pct(m.RamUsedMb, m.RamTotalMb), $"{m.RamUsedMb / 1024:0.0} of {m.RamTotalMb / 1024:0.0} GB", "", compact: true));
                meters.Children.Add(Meter("Disk", Pct(m.DiskUsedGb, m.DiskTotalGb), $"{m.DiskUsedGb:0} of {m.DiskTotalGb:0} GB", "", compact: true));
                card.Children.Add(meters);
            }
            // every watched service opens its log and restart in the slide-over
            var node = s;
            foreach (var svc in s.Services.OrderBy(x => x.ActiveState == "active").ThenBy(x => x.UnitName))
            {
                var unit = svc.UnitName;
                card.Children.Add(Row(svc.ActiveState == "active" ? Tone.Ok : Tone.Bad, unit, $"{svc.ActiveState} ({svc.SubState})  ·  Logs", null,
                    open: () => _ = OpenServiceAsync(node, unit)));
            }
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
        SetHeader("Ask Nexus", "Reads your mail, packages, PC and servers. It can mark mail read, star, archive and track packages; it cannot send or delete. Press the mic to ask by voice.");
        if (!_askClassic && RenderJarvisSwitch()) return; // Jarvis mode: the Jobs view replaces chat

        var input = new TextBox { Height = double.NaN, MinHeight = 44, AcceptsReturn = false, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 8, 0), VerticalContentAlignment = VerticalAlignment.Center };
        var send = Glass("Send", async _ => await SendChatAsync(input.Text), primary: true);
        send.IsEnabled = !_thinking;
        input.KeyDown += async (_, e) => { if (e.Key == System.Windows.Input.Key.Enter) await SendChatAsync(input.Text); };
        var bar = new DockPanel { Margin = new Thickness(0, 0, 0, 14) };
        DockPanel.SetDock(send, Dock.Right);
        bar.Children.Add(send);
        var voice = VoiceButtons();
        DockPanel.SetDock(voice, Dock.Right);
        bar.Children.Add(voice);
        bar.Children.Add(input);

        if (_bubbles.Count == 0)
        {
            var prompts = new WrapPanel { Margin = new Thickness(0, 0, 0, 14) };
            foreach (var p in new[] { "Brief me: what needs my attention?", "Summarize my unread email", "Where are my packages?", "How is my PC doing?", "What's on my screen?", "Are my servers OK?" })
            {
                // Jarvis chat has no tools, so in Jarvis mode these questions start a Job, which can read mail, packages and the PC
                var b = Glass(p, async _ => { if (_askClassic) await SendChatAsync(p); else await StartJobAsync(p); });
                if (!_askClassic) b.ToolTip = "Starts a Job: Jarvis reads your data with tools";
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
        var spoken = _askedByVoice; // taken and cleared up front, so a failed or skipped send never makes the next typed answer talk
        var woke = _askedByWake;     // asked via "Jarvis": always answer out loud
        _askedByVoice = false;
        _askedByWake = false;
        var content = text.Trim();
        if (content.Length == 0 || _thinking || _api is null) return;
        // typed questions go to Jarvis (server history and memory); voice keeps the classic assistant, which can act on this PC
        if (!_askClassic && !spoken && !woke) { await SendJarvisAsync(content); return; }
        _chat.Add(new ChatTurn("user", content));
        _bubbles.Add((true, content, [], false, [], []));
        _thinking = true;
        RenderView();
        try
        {
            var reply = await _api.ChatAsync(_chat.TakeLast(20).ToList(), byVoice: spoken);
            _chat.Add(new ChatTurn("assistant", reply.Reply));
            _bubbles.Add((false, reply.Reply, reply.Actions, false, reply.Pending ?? [], reply.Screenshots ?? []));
            if (spoken && (_speakReplies || woke)) _ = SpeakThenListenAsync(reply.Reply); // spoken answer, then listen for a reply
            if (reply.Actions.Count > 0) _ = RefreshNowAsync();
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException)
        {
            _chat.RemoveAt(_chat.Count - 1);
            _bubbles.Add((false, ex is HttpRequestException ? "Could not reach the server." : ex.Message, [], true, [], []));
            if (woke) _ = SpeakAsync("I'm afraid I can't reach the server right now, sir.");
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
        ViewSub.Visibility = sub.Length == 0 ? Visibility.Collapsed : Visibility.Visible;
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
            Background = (Brush)FindResource("CardFill"),
            BorderBrush = (Brush)FindResource("Border"),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(20),
            Margin = new Thickness(0, 0, 0, 14),
            Padding = new Thickness(4, 6, 4, 6),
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
            Background = (Brush)FindResource("CardFill"),
            BorderBrush = (Brush)FindResource("Border"),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(20),
            Padding = new Thickness(20, 18, 20, 16),
            Margin = new Thickness(0, 0, 14, 14)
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
            var button = new Button { Style = (Style)FindResource("BareButton"), Content = row };
            System.Windows.Automation.AutomationProperties.SetName(button, title);
            button.Click += (_, _) => open();
            return button;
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
