using System.Diagnostics;
using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Animation;
using Nexus.Tray.Models;
using Nexus.Tray.Services;

namespace Nexus.Tray;

/// <summary>The package slide-over: countdown, progress, carrier link and every scan; it reloads with each refresh while open.</summary>
public partial class MainWindow
{
    private string? _sheetPackage;

    private async Task OpenPackageAsync(string id)
    {
        _sheetPackage = id;
        _sheetService = null;
        DrawSheet();
        ShowSheet();
        await ReloadSheetAsync();
    }

    private void ShowSheet()
    {
        Sheet.Visibility = Visibility.Visible;
        var t = (TranslateTransform)SheetPanel.RenderTransform;
        if (Motion.Enabled) t.BeginAnimation(TranslateTransform.XProperty, new DoubleAnimation(40, 0, TimeSpan.FromMilliseconds(220)) { EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut } });
        Motion.Fade(SheetPanel, 0, 180);
        SheetPanel.Focusable = true;
        SheetPanel.Focus();
    }

    private void CloseSheet()
    {
        _sheetPackage = null;
        _sheetService = null;
        Sheet.Visibility = Visibility.Collapsed;
    }

    private void Sheet_Backdrop(object sender, MouseButtonEventArgs e) => CloseSheet();
    private void Sheet_KeyDown(object sender, KeyEventArgs e) { if (e.Key == Key.Escape) { CloseSheet(); e.Handled = true; } }

    /// <summary>Fetches the scans for the open package (also called after every refresh).</summary>
    private async Task ReloadSheetAsync()
    {
        if (_sheetService is not null)
        {
            // fresh service state after a refresh; if the agent became ready since the sheet opened, load the log now
            if (_serviceBusy) return;
            if (SheetNode is { ActionsReady: true } && _serviceLog.Length == 0 && _serviceNote.Length == 0) await RunServiceActionAsync("logs");
            else DrawServiceSheet();
            return;
        }
        if (_sheetPackage is not { } id || _api is null) return;
        try { _packageDetail = await _api.GetPackageAsync(id); }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or System.Text.Json.JsonException) { }
        if (_sheetPackage == id) DrawSheet();
    }

    internal static string Countdown(PackageSummary p, DateTime today)
    {
        if (p.Status == "delivered")
            return DateTime.TryParse(p.DeliveredAt, out var d) ? "Delivered " + d.ToLocalTime().ToString("ddd d MMM", CultureInfo.CurrentCulture) : "Delivered";
        if (!DateTime.TryParse(p.EstimatedDeliveryAt, out var eta)) return "No delivery date yet";
        var days = (eta.ToLocalTime().Date - today.Date).Days;
        return days switch
        {
            < 0 => "Running late, was due " + eta.ToLocalTime().ToString("ddd d MMM", CultureInfo.CurrentCulture),
            0 => "Arriving today",
            1 => "Arriving tomorrow",
            _ => $"Arriving in {days} days"
        };
    }

    private void DrawSheet()
    {
        SheetBody.Children.Clear();
        var p = _packages.FirstOrDefault(x => x.Id == _sheetPackage) ?? (_packageDetail?.Package.Id == _sheetPackage ? _packageDetail!.Package : null);
        if (p is null) { CloseSheet(); return; }

        var head = new DockPanel { Margin = new Thickness(0, 0, 0, 18) };
        var close = new Button { Style = (Style)FindResource("IconButton"), Content = "x", ToolTip = "Close" };
        System.Windows.Automation.AutomationProperties.SetName(close, "Close package details");
        close.Click += (_, _) => CloseSheet();
        DockPanel.SetDock(close, Dock.Right);
        head.Children.Add(close);
        var names = new StackPanel();
        names.Children.Add(new TextBlock { Text = Tracking.PackageTitle(p), FontFamily = (FontFamily)FindResource("Display"), FontSize = 24, TextWrapping = TextWrapping.Wrap });
        names.Children.Add(new TextBlock { Text = $"{p.CarrierName}  ·  {p.TrackingNumber}", FontSize = 12, Foreground = (Brush)FindResource("Muted"), Margin = new Thickness(0, 4, 0, 0), TextTrimming = TextTrimming.CharacterEllipsis });
        head.Children.Add(names);
        SheetBody.Children.Add(head);

        // countdown and progress
        var pct = DeliveryProgress(p.Status);
        var box = new StackPanel();
        box.Children.Add(new TextBlock { Text = Countdown(p, DateTime.Today), FontSize = 20, FontWeight = FontWeights.Medium });
        box.Children.Add(new TextBlock { Text = Tracking.PackageState(p.Status).Label, FontSize = 13, Foreground = (Brush)FindResource("Text2"), Margin = new Thickness(0, 2, 0, 12) });
        var fill = new Border { Background = (Brush)FindResource("Ribbon"), CornerRadius = new CornerRadius(3), HorizontalAlignment = HorizontalAlignment.Left };
        var track = new Border { Background = (Brush)FindResource("Track"), CornerRadius = new CornerRadius(3), Height = 6, Child = fill };
        track.SizeChanged += (_, e) => fill.Width = e.NewSize.Width * pct / 100;
        box.Children.Add(track);
        System.Windows.Automation.AutomationProperties.SetName(track, $"{pct}% of the way");
        SheetBody.Children.Add(new Border
        {
            Background = (Brush)FindResource("SurfaceRaised"), BorderBrush = (Brush)FindResource("BorderNested"), BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(14), Padding = new Thickness(16), Margin = new Thickness(0, 0, 0, 14), Child = box
        });

        var actions = new WrapPanel { Margin = new Thickness(0, 0, 0, 18) };
        if (p.TrackingUrl is { } url && Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps)
            actions.Children.Add(Glass("Track on " + p.CarrierName, _ => { Process.Start(new ProcessStartInfo(uri.ToString()) { UseShellExecute = true }); return Task.CompletedTask; }, primary: true));
        actions.Children.Add(Glass("Copy tracking number", _ => { Clipboard.SetText(p.TrackingNumber); CheckedLine.Text = "Tracking number copied."; return Task.CompletedTask; }));
        SheetBody.Children.Add(actions);

        SheetBody.Children.Add(new TextBlock { Text = "Timeline", FontSize = 15, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 10) });
        var timeline = PackageHistory(p, withLink: false);
        if (timeline is FrameworkElement fe) fe.Margin = new Thickness(0);
        SheetBody.Children.Add(timeline);
    }
}
