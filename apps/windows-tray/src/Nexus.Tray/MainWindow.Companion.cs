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
        _companionClient = new CompanionClient(new Uri(cred.ServerUrl), cred.Token, RemoteControlAgent.DeviceId);
        var agent = new CompanionAgent(_companionClient, new CommandJournal(CommandJournal.DefaultPath), new LocalExecutor(), () => _controlOn,
            (title, body) => Dispatcher.BeginInvoke(() => Notify?.Invoke(title, body)));
        agent.Rotated += r =>
        {
            _companionStore.Save(cred with { Token = r.Token, ExpiresAt = r.ExpiresAt });
            _companionClient?.UseToken(r.Token);
        };
        agent.CredentialRejected += why => Dispatcher.BeginInvoke(() =>
        {
            _companionStore.Clear();
            SetControl(false);
            Notify?.Invoke("Jarvis can no longer control this PC", why + " Enroll this PC again in Settings.");
        });
        _companion = agent;
        agent.Start();
    }

    private void StopCompanion()
    {
        _companion?.Dispose();
        _companion = null;
        _companionClient?.Dispose();
        _companionClient = null;
    }

    /// <summary>Tray menu and Ctrl+Alt+End: switch control off here, then cancel every Job on the server.</summary>
    public async Task EmergencyStopAsync()
    {
        SetControl(false);
        var note = "Control of this PC is off.";
        try
        {
            if (_api is not null)
            {
                var r = await _api.StopAllJobsAsync();
                note += $" {r.GetProperty("cancelled").GetInt32()} Job(s) cancelled; an action already running finishes first.";
            }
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
                    var r = await _api.EnrollCompanionAsync(code.Text.Trim(), RemoteControlAgent.DeviceId, Environment.MachineName);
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
                RenderView();
            };
            body.Children.Add(remove);
        }
        body.Children.Add(status);
        Rows.Children.Add((UIElement)card.Parent);
    }
}
