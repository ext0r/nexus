using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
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

    private async Task EnterDashboardAsync(string displayName)
    {
        _displayName = displayName;
        UserLine.Text = displayName;
        SignInView.Visibility = Visibility.Collapsed;
        DashboardView.Visibility = Visibility.Visible;
        Motion.RiseIn(DashboardView, 0, 24, 700);
        _poll.Start();
        await RefreshNowAsync();
    }

    public async Task RefreshNowAsync()
    {
        if (_api is null || _refreshing) return;
        _refreshing = true;
        try
        {
            var packagesTask = _api.GetPackagesAsync();
            var threadsTask = _api.GetThreadsAsync();
            _packages = (await packagesTask).Packages;
            _threads = (await threadsTask).Threads;

            foreach (var p in Tracking.PackageChanges(_lastPackageStatus, _packages))
                Notify?.Invoke(Tracking.PackageTitle(p), Tracking.PackageState(p.Status).Label);
            var fresh = Tracking.NewUnread(_lastUnread, _threads);
            if (fresh.Count == 1) Notify?.Invoke("New mail", fresh[0].Subject);
            else if (fresh.Count > 1) Notify?.Invoke("New mail", $"{fresh.Count} new unread threads");

            _lastPackageStatus = _packages.ToDictionary(p => p.Id, p => p.Status);
            _lastUnread = _threads.Where(t => t.UnreadCount > 0).Select(t => t.Id).ToHashSet();

            CheckedLine.Text = "Checked " + DateTime.Now.ToString("t", CultureInfo.CurrentCulture);
            RenderRows();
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

    private void Tab_Checked(object sender, RoutedEventArgs e)
    {
        if (Rows is null) return; // fires during InitializeComponent
        RenderRows();
        Motion.SlideIn(Rows);
    }

    private void RenderRows()
    {
        Rows.Children.Clear();
        var unread = _threads.Count(t => t.UnreadCount > 0);
        InboxTabText.Text = unread > 0 ? $"Inbox  {unread}" : "Inbox";

        if (PackagesTab.IsChecked == true)
        {
            if (_packages.Count == 0) Rows.Children.Add(EmptyRow("No packages yet. Add tracking numbers from the web console."));
            foreach (var p in _packages)
            {
                var (label, tone) = Tracking.PackageState(p.Status);
                var eta = p.EstimatedDeliveryAt is not null && DateTime.TryParse(p.EstimatedDeliveryAt, out var when)
                    ? ", due " + when.ToLocalTime().ToString("ddd d MMM", CultureInfo.CurrentCulture) : "";
                Rows.Children.Add(Row(tone, Tracking.PackageTitle(p), label + eta, p.TrackingUrl));
            }
        }
        else
        {
            if (_threads.Count == 0) Rows.Children.Add(EmptyRow("No mail yet. Connect an inbox from the web console."));
            foreach (var t in _threads)
            {
                var from = t.Participants.Count > 0 ? t.Participants[0] : "";
                Rows.Children.Add(Row(t.UnreadCount > 0 ? Tone.Active : Tone.Off, t.Subject, from, null, bold: t.UnreadCount > 0));
            }
        }
    }

    private UIElement Row(Tone tone, string title, string meta, string? link, bool bold = false)
    {
        var dot = new Ellipse { Width = 12, Height = 12, Margin = new Thickness(0, 4, 14, 0), VerticalAlignment = VerticalAlignment.Top };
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
        line.Children.Add(text);
        var row = new Border
        {
            Child = line,
            Padding = new Thickness(16, 12, 16, 12),
            BorderBrush = (Brush)FindResource("RowLine"),
            BorderThickness = new Thickness(0, 1, 0, 0),
            Background = Brushes.Transparent
        };
        row.MouseEnter += (_, _) => row.Background = (Brush)FindResource("RowHover");
        row.MouseLeave += (_, _) => row.Background = Brushes.Transparent;
        if (link is not null && Uri.TryCreate(link, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps)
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
