using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Nexus.Tray.Services;

namespace Nexus.Tray;

/// <summary>
/// Jarvis on this PC: enrollment (fresh 2FA code), the master switch "Allow Jarvis to control this PC" (off by
/// default), and the emergency stop. The companion has its own credential; it never uses the owner's session.
/// </summary>
public partial class MainWindow
{
    private static readonly string ControlSwitchPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Nexus", "jarvis-control.txt");
    private readonly CompanionCredentialStore _companionStore = new(CompanionCredentialStore.DefaultPath);
    private CompanionAgent? _companion;
    private CompanionClient? _companionClient;
    private CompanionConnection? _companionLink;
    private CompanionMachineKey? _companionKey;
    private TextBlock? _linkStatus;
    private volatile bool _controlOn = File.Exists(ControlSwitchPath) && File.ReadAllText(ControlSwitchPath).Trim() == "on";

    private void SetControl(bool on)
    {
        _controlOn = on; // read by the agent before every poll and again before every action
        Directory.CreateDirectory(Path.GetDirectoryName(ControlSwitchPath)!);
        File.WriteAllText(ControlSwitchPath, on ? "on" : "off");
        if (on) StartCompanion(); else StopCompanion();
    }

    /// <summary>Runs only while signed in, enrolled, and switched on.</summary>
    private void StartCompanion()
    {
        StopCompanion();
        var cred = _companionStore.Load();
        if (cred is null || !_controlOn || _api is null) return;
        _companionKey = CompanionMachineKey.Load(CompanionMachineKey.DefaultPath);
        if (_companionKey is null)
        {
            // DPAPI can no longer read the machine key (another Windows profile, a restored backup): enroll again
            _companionStore.Clear();
            SetControl(false);
            Notify?.Invoke("Jarvis can no longer control this PC", "This PC's machine key is missing or unreadable. Enroll this PC again in Settings.");
            return;
        }
        _companionClient = new CompanionClient(new Uri(cred.ServerUrl), cred.Token, RemoteControlAgent.DeviceId, _companionKey);
        // the log never gets tickets, tokens or command contents: only link states and close codes
        var link = new CompanionConnection(_companionClient, cred.DeviceRowId, _companionKey, () => _controlOn, line => System.Diagnostics.Debug.WriteLine(line));
        link.StateChanged += s => Dispatcher.BeginInvoke(() => { if (_linkStatus is not null) _linkStatus.Text = LinkText(s); });
        _companionLink = link;
        var agent = new CompanionAgent(link, new CommandJournal(CommandJournal.DefaultPath), new LocalExecutor(), () => _controlOn,
            (title, body) => Dispatcher.BeginInvoke(() => Notify?.Invoke(title, body)), link.WaitForWorkAsync);
        agent.Rotated += r =>
        {
            _companionStore.Save(cred with { Token = r.Token, ExpiresAt = r.ExpiresAt });
            _companionClient?.UseToken(r.Token);
        };
        Action<string> rejected = why => Dispatcher.BeginInvoke(() =>
        {
            if (_companionStore.Load() is null) return; // already handled
            _companionStore.Clear();
            CompanionMachineKey.Delete(CompanionMachineKey.DefaultPath);
            SetControl(false);
            Notify?.Invoke("Jarvis can no longer control this PC", why + " Enroll this PC again in Settings.");
        });
        agent.CredentialRejected += rejected;
        link.CredentialRejected += rejected;
        _companion = agent;
        Microsoft.Win32.SystemEvents.PowerModeChanged += OnPowerModeChanged;
        link.Start();
        agent.Start();
    }

    // after sleep the socket is likely half-open: drop it; the agent reconciles its journal before taking new work
    private void OnPowerModeChanged(object? sender, Microsoft.Win32.PowerModeChangedEventArgs e)
    {
        if (e.Mode == Microsoft.Win32.PowerModes.Resume) _companionLink?.Reconnect();
    }

    private static string LinkText(CompanionLinkState s) => "Connection: " + s switch
    {
        CompanionLinkState.Connected => "Connected (live)",
        CompanionLinkState.Reconnecting => "Reconnecting",
        CompanionLinkState.PollingFallback => "Polling fallback",
        CompanionLinkState.Disconnected => "Disconnected",
        _ => "Disabled"
    };

    private void StopCompanion()
    {
        Microsoft.Win32.SystemEvents.PowerModeChanged -= OnPowerModeChanged;
        _companion?.Dispose();
        _companion = null;
        _companionLink?.Dispose();
        _companionLink = null;
        _companionClient?.Dispose();
        _companionClient = null;
        _companionKey?.Dispose();
        _companionKey = null;
        if (_linkStatus is not null) _linkStatus.Text = LinkText(CompanionLinkState.Disabled);
    }

    /// <summary>
    /// Tray menu and Ctrl+Alt+End: nothing new starts here from this instant (the agent checks before every action),
    /// then the server is told over whichever link is up (socket, companion HTTPS, or the owner's session), then the
    /// link is closed. An action already running is not interrupted.
    /// </summary>
    public async Task EmergencyStopAsync()
    {
        _controlOn = false;
        var note = "Control of this PC is off.";
        int? cancelled = null;
        try
        {
            if (_companionLink is not null) cancelled = await _companionLink.EmergencyStopAsync(CancellationToken.None);
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or CompanionSocketException) { }
        SetControl(false);
        try
        {
            if (cancelled is null && _api is not null) cancelled = (await _api.StopAllJobsAsync()).GetProperty("cancelled").GetInt32();
            note += cancelled is { } n ? $" {n} Job(s) cancelled; an action already running finishes first." : " The server could not be reached to cancel Jobs; nothing new runs on this PC.";
        }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException)
        {
            note += " The server could not be reached to cancel Jobs; nothing new runs on this PC.";
        }
        Notify?.Invoke("Emergency stop", note);
        if (DashboardView.Visibility == Visibility.Visible) RenderView(); // the Settings switch shows Off
    }

    private void AddCompanionSettings()
    {
        var card = Card();
        var body = new StackPanel { Margin = new Thickness(20, 16, 20, 18) };
        card.Children.Add(body);
        body.Children.Add(new TextBlock { Text = "Jarvis on this PC", FontSize = 20, FontWeight = FontWeights.Medium, Margin = new Thickness(0, 0, 0, 4) });
        var cred = _companionStore.Load();
        body.Children.Add(new TextBlock
        {
            Text = cred is null
                ? "Not enrolled. Enrolling gives this PC its own credential, separate from your sign-in, for Jobs that act here. It needs a fresh 2FA code."
                : $"Enrolled. The credential renews itself and expires {cred.ExpiresAt.LocalDateTime:d MMM} if this PC stays offline. Revoke it here or in the Security Center.",
            Foreground = (Brush)FindResource("Muted"), FontSize = 13, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 14)
        });
        var status = new TextBlock { Foreground = (Brush)FindResource("Muted"), FontSize = 12.5, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 8, 0, 0) };

        if (cred is null)
        {
            var row = new StackPanel { Orientation = Orientation.Horizontal };
            var code = new TextBox { Width = 120, MaxLength = 10, Margin = new Thickness(0, 0, 8, 0), VerticalContentAlignment = VerticalAlignment.Center };
            AutomationProperties_SetName(code, "2FA code for enrolling this PC");
            var enroll = new Button { Content = "Enroll this PC", Style = (Style)FindResource("PillButton") };
            enroll.Click += async (_, _) =>
            {
                if (_api is null || code.Text.Trim().Length < 6) { status.Text = "Type the 6-digit code from your authenticator app."; return; }
                enroll.IsEnabled = false;
                try
                {
                    // a new machine key for every enrolment: re-enrolling is how the key is rotated
                    using var key = CompanionMachineKey.Create(CompanionMachineKey.DefaultPath);
                    var r = await _api.EnrollCompanionAsync(code.Text.Trim(), RemoteControlAgent.DeviceId, Environment.MachineName, key.PublicKeySpki);
                    _companionStore.Save(new CompanionCredential(r.GetProperty("token").GetString()!, r.GetProperty("deviceId").GetString()!,
                        r.GetProperty("expiresAt").GetDateTimeOffset(), _api.ServerUrl.ToString()));
                    RenderView();
                }
                catch (NexusApiException ex) { status.Text = ex.Message; enroll.IsEnabled = true; }
                catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException) { status.Text = "The server could not be reached."; enroll.IsEnabled = true; }
            };
            row.Children.Add(code);
            row.Children.Add(enroll);
            body.Children.Add(row);
        }
        else
        {
            body.Children.Add(new TextBlock { Text = "Allow Jarvis to control this PC", FontWeight = FontWeights.Medium, Margin = new Thickness(0, 0, 0, 6) });
            var modes = new WrapPanel();
            foreach (var (label, on) in new[] { ("Off", false), ("On", true) })
            {
                var chip = new RadioButton { Style = (Style)FindResource("Chip"), Content = label, IsChecked = _controlOn == on, GroupName = "jarvisControl", Margin = new Thickness(0, 0, 8, 8) };
                AutomationProperties_SetName(chip, "Allow Jarvis to control this PC: " + label);
                chip.Checked += (_, _) => { if (_controlOn != on) SetControl(on); };
                modes.Children.Add(chip);
            }
            body.Children.Add(modes);
            _linkStatus = new TextBlock { Text = LinkText(_companionLink?.State ?? CompanionLinkState.Disabled), FontSize = 12.5, Margin = new Thickness(0, 0, 0, 6) };
            AutomationProperties_SetName(_linkStatus, "Jarvis connection status");
            body.Children.Add(_linkStatus);
            body.Children.Add(new TextBlock
            {
                Text = "Off: Jarvis cannot act here; its PC steps fail without running. On: only named actions (disk usage, opening Notepad, Calculator or Paint), each change approved by you first. Emergency stop: the tray menu or Ctrl+Alt+End.",
                Foreground = (Brush)FindResource("Muted"), FontSize = 12.5, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 2, 0, 10)
            });
            var remove = new Button { Content = "Remove from this PC", Style = (Style)FindResource("PillButton"), HorizontalAlignment = HorizontalAlignment.Left };
            remove.Click += async (_, _) =>
            {
                remove.IsEnabled = false;
                try { if (_api is not null) await _api.RevokeDeviceAsync(cred.DeviceRowId); }
                catch (NexusApiException ex) when (ex.Status == 404) { } // already revoked in the Security Center
                catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException)
                {
                    status.Text = "The server could not be reached, so the credential is not revoked yet. Try again."; remove.IsEnabled = true; return;
                }
                SetControl(false);
                _companionStore.Clear();
                CompanionMachineKey.Delete(CompanionMachineKey.DefaultPath);
                RenderView();
            };
            body.Children.Add(remove);
        }
        body.Children.Add(status);
        Rows.Children.Add((UIElement)card.Parent);
    }
}
