using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Nexus.Tray.Models;
using Nexus.Tray.Services;

namespace Nexus.Tray;

/// <summary>Server quick actions in the slide-over: a watched service's recent log, and a restart behind a confirm.</summary>
public partial class MainWindow
{
    private (string NodeId, string Unit)? _sheetService;
    private string _serviceLog = "";
    private string _serviceNote = "";
    private bool _serviceBusy;

    private async Task OpenServiceAsync(XccNodeSummary node, string unit)
    {
        _sheetPackage = null;
        _sheetService = (node.Id, unit);
        _serviceLog = "";
        _serviceNote = node.ActionsReady ? "Loading the log..." : "";
        DrawServiceSheet();
        ShowSheet();
        if (node.ActionsReady) await RunServiceActionAsync("logs");
    }

    private XccNodeSummary? SheetNode => _sheetService is { } s ? _servers.FirstOrDefault(n => n.Id == s.NodeId) : null;

    /// <summary>Queues the action for the server's agent and waits up to 45 s for its answer.</summary>
    private async Task RunServiceActionAsync(string kind)
    {
        if (_sheetService is not { } target || _api is null || _serviceBusy) return;
        _serviceBusy = true;
        _serviceNote = kind == "restart" ? $"Restarting {target.Unit}..." : "Loading the log...";
        DrawServiceSheet();
        try
        {
            var started = await _api.StartServerActionAsync(target.NodeId, kind, target.Unit, confirmed: kind == "restart");
            var action = started.Action;
            for (var i = 0; i < 45 && action.Status is "queued" or "sent"; i++)
            {
                await Task.Delay(1000);
                action = (await _api.GetServerActionAsync(action.Id)).Action;
            }
            if (_sheetService != target) return;
            switch (action.Status)
            {
                case "done" when kind == "logs":
                    _serviceLog = action.Output is { Length: > 0 } o ? o : "The log is empty.";
                    _serviceNote = "Last 200 lines from the systemd journal, fetched " + DateTime.Now.ToString("t");
                    break;
                case "done":
                    _serviceNote = action.Output ?? $"{target.Unit} restarted.";
                    _serviceBusy = false;
                    await RefreshNowAsync();
                    await RunServiceActionAsync("logs");
                    return;
                case "failed":
                    _serviceNote = action.Output is { Length: > 0 } f ? f.Trim() : "The server could not run that.";
                    break;
                default:
                    _serviceNote = "The server did not answer in time. Its agent may be busy or offline.";
                    break;
            }
        }
        catch (NexusApiException ex) { _serviceNote = ex.Message; }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or System.Text.Json.JsonException) { _serviceNote = "Could not reach Nexus."; }
        finally { _serviceBusy = false; }
        if (_sheetService == target) DrawServiceSheet();
    }

    private void DrawServiceSheet()
    {
        SheetBody.Children.Clear();
        if (_sheetService is not { } target || SheetNode is not { } node) { CloseSheet(); return; }
        var svc = node.Services.FirstOrDefault(x => x.UnitName == target.Unit);

        var head = new DockPanel { Margin = new Thickness(0, 0, 0, 18) };
        var close = new Button { Style = (Style)FindResource("IconButton"), Content = "x", ToolTip = "Close" };
        System.Windows.Automation.AutomationProperties.SetName(close, "Close service details");
        close.Click += (_, _) => CloseSheet();
        DockPanel.SetDock(close, Dock.Right);
        head.Children.Add(close);
        var names = new StackPanel();
        names.Children.Add(new TextBlock { Text = target.Unit, FontFamily = (FontFamily)FindResource("Display"), FontSize = 24, TextWrapping = TextWrapping.Wrap });
        names.Children.Add(new TextBlock { Text = $"{node.Name}  ·  {(svc is null ? "no status" : $"{svc.ActiveState} ({svc.SubState})")}", FontSize = 12, Foreground = (Brush)FindResource("Muted"), Margin = new Thickness(0, 4, 0, 0) });
        head.Children.Add(names);
        SheetBody.Children.Add(head);

        if (!node.ActionsReady)
        {
            SheetBody.Children.Add(Note("The agent on this server is an older version without actions. Update it to see logs and restart services from here."));
            return;
        }

        var actions = new WrapPanel { Margin = new Thickness(0, 0, 0, 12) };
        var refresh = Glass("Reload log", async _ => await RunServiceActionAsync("logs"));
        refresh.IsEnabled = !_serviceBusy;
        refresh.Margin = new Thickness(0, 0, 8, 0);
        actions.Children.Add(refresh);
        var restart = Glass("Restart " + target.Unit, async _ =>
        {
            if (MessageBox.Show(this, $"Restart {target.Unit} on {node.Name}? Its connections drop for a moment.", "Nexus", MessageBoxButton.YesNo, MessageBoxImage.Warning) != MessageBoxResult.Yes) return;
            await RunServiceActionAsync("restart");
        });
        restart.IsEnabled = !_serviceBusy;
        actions.Children.Add(restart);
        SheetBody.Children.Add(actions);

        if (_serviceNote.Length > 0)
            SheetBody.Children.Add(new TextBlock { Text = _serviceNote, FontSize = 12, Foreground = (Brush)FindResource("Text2"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 10) });
        if (_serviceLog.Length > 0)
        {
            var log = new TextBox
            {
                Text = _serviceLog, IsReadOnly = true, FontFamily = new FontFamily("Cascadia Mono, Consolas"), FontSize = 11, FontWeight = FontWeights.Normal,
                TextWrapping = TextWrapping.Wrap, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled, VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
                Height = double.NaN, MinHeight = 160, MaxHeight = 560, Padding = new Thickness(10), VerticalContentAlignment = VerticalAlignment.Top
            };
            System.Windows.Automation.AutomationProperties.SetName(log, target.Unit + " log");
            log.Loaded += (_, _) => log.ScrollToEnd();
            SheetBody.Children.Add(log);
        }
    }
}
