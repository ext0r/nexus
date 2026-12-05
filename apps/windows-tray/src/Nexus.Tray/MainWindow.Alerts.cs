using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Media;
using System.Windows.Media.Animation;
using Nexus.Tray.Models;
using Nexus.Tray.Services;

namespace Nexus.Tray;

/// <summary>Threshold alerts: the amber/red edge on an affected card, and the warning/critical lines in Settings.</summary>
public partial class MainWindow
{
    // each alert pulses a few times once, then stays as a steady tint (the view redraws every refresh)
    private readonly HashSet<string> _pulsed = [];

    private static readonly Color Amber = Color.FromRgb(0xF5, 0x9E, 0x0B);
    private static readonly Color Red = Color.FromRgb(0xEF, 0x44, 0x44);

    /// <summary>The edge brush for a card in alert, or null when all is well.</summary>
    private Brush? AlertStroke(string key, bool critical)
    {
        var brush = new SolidColorBrush(critical ? Red : Amber) { Opacity = 0.75 };
        if (Motion.Enabled && _pulsed.Add(key))
            brush.BeginAnimation(Brush.OpacityProperty, new DoubleAnimation(0.95, 0.2, TimeSpan.FromMilliseconds(700))
            {
                AutoReverse = true, RepeatBehavior = new RepeatBehavior(3), FillBehavior = FillBehavior.Stop,
                EasingFunction = new SineEase { EasingMode = EasingMode.EaseInOut }
            });
        return brush;
    }

    private Brush? PcAlert(PcHostSummary host) =>
        host.AlertLevel is "warn" or "crit" ? AlertStroke($"pc:{host.Id}:{host.AlertLevel}", host.AlertLevel == "crit") : null;

    private Brush? ServerAlert(XccNodeSummary s) =>
        s.Status is "degraded" or "critical" ? AlertStroke($"srv:{s.Id}:{s.Status}", s.Status == "critical") : null;

    private static void Outline(Border card, Brush? stroke)
    {
        if (stroke is null) return;
        card.BorderBrush = stroke;
        card.BorderThickness = new Thickness(1.5);
        card.Tag = "alert";
    }

    // ---------- Settings: warning and critical lines ----------

    private void AddAlertSettings()
    {
        var card = Card();
        var body = new StackPanel { Margin = new Thickness(20, 16, 20, 18) };
        card.Children.Add(body);
        body.Children.Add(new TextBlock { Text = "Alerts", FontSize = 20, FontWeight = FontWeights.Medium, Margin = new Thickness(0, 0, 0, 4) });
        body.Children.Add(new TextBlock
        {
            Text = "Past a warning line the card turns amber, past a critical line red, and a push goes to your phone through ntfy. Load and temperature are averaged over a minute, so short spikes stay quiet.",
            Foreground = (Brush)FindResource("Muted"), FontSize = 13, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 14)
        });

        if (_hosts.FirstOrDefault() is { } pc)
        {
            var t = pc.AlertThresholds ?? new PcAlertThresholds(90, 98, 88, 95, 85, 92, 85, 95, 83, 90);
            var rows = new (string Name, string Unit, double Warn, double Crit)[]
            {
                ("CPU", "%", t.CpuPctWarn, t.CpuPctCrit), ("Memory", "%", t.RamPctWarn, t.RamPctCrit), ("Disk", "%", t.DiskPctWarn, t.DiskPctCrit),
                ("CPU temperature", "\u00b0C", t.CpuTempWarn, t.CpuTempCrit), ("GPU temperature", "\u00b0C", t.GpuTempWarn, t.GpuTempCrit)
            };
            body.Children.Add(ThresholdTable(pc.Hostname, rows, async v =>
            {
                await _api!.SetPcThresholdsAsync(pc.Id, new PcAlertThresholds(v[0], v[1], v[2], v[3], v[4], v[5], v[6], v[7], v[8], v[9]));
            }));
        }
        foreach (var s in _servers)
        {
            var t = s.AlertThresholds ?? new XccAlertThresholds(80, 95, 80, 92, 80, 90);
            var rows = new (string Name, string Unit, double Warn, double Crit)[]
            {
                ("CPU", "%", t.CpuPctWarn, t.CpuPctCrit), ("Memory", "%", t.RamPctWarn, t.RamPctCrit), ("Disk", "%", t.DiskPctWarn, t.DiskPctCrit)
            };
            body.Children.Add(ThresholdTable(s.Name, rows, async v =>
            {
                await _api!.SetServerThresholdsAsync(s.Id, new XccAlertThresholds(v[0], v[1], v[2], v[3], v[4], v[5]));
            }));
        }
        if (_hosts.Count == 0 && _servers.Count == 0)
            body.Children.Add(Note("Pair a PC or a server to set its alert lines."));
        Rows.Children.Add((UIElement)card.Parent);
    }

    /// <summary>One machine: a row per metric with warning and critical boxes, and a Save button.</summary>
    private UIElement ThresholdTable(string machine, (string Name, string Unit, double Warn, double Crit)[] rows, Func<double[], Task> save)
    {
        var block = new StackPanel { Margin = new Thickness(0, 4, 0, 18) };
        block.Children.Add(new TextBlock { Text = machine, FontSize = 15, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 8) });
        var grid = new Grid();
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(170) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(110) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(110) });
        var head = new[] { "", "Warning", "Critical" };
        grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        for (var c = 0; c < 3; c++)
        {
            var h = new TextBlock { Text = head[c], FontSize = 12, Foreground = (Brush)FindResource("Muted"), Margin = new Thickness(0, 0, 0, 4) };
            Grid.SetColumn(h, c);
            grid.Children.Add(h);
        }
        var boxes = new List<TextBox>();
        for (var r = 0; r < rows.Length; r++)
        {
            grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            var label = new TextBlock { Text = $"{rows[r].Name} ({rows[r].Unit})", FontSize = 13, VerticalAlignment = VerticalAlignment.Center, Foreground = (Brush)FindResource("Text2") };
            Grid.SetRow(label, r + 1);
            grid.Children.Add(label);
            foreach (var (value, col, kind) in new[] { (rows[r].Warn, 1, "warning"), (rows[r].Crit, 2, "critical") })
            {
                var box = new TextBox { Text = value.ToString("0", CultureInfo.CurrentCulture), Width = 90, Margin = new Thickness(0, 3, 12, 3), HorizontalAlignment = HorizontalAlignment.Left };
                System.Windows.Automation.AutomationProperties.SetName(box, $"{machine} {rows[r].Name} {kind} line");
                Grid.SetRow(box, r + 1);
                Grid.SetColumn(box, col);
                grid.Children.Add(box);
                boxes.Add(box);
            }
        }
        block.Children.Add(grid);
        var note = new TextBlock { FontSize = 12, Foreground = (Brush)FindResource("Text2"), Margin = new Thickness(0, 8, 0, 0) };
        var saveButton = Glass("Save " + machine, async b =>
        {
            var values = new double[boxes.Count];
            for (var i = 0; i < boxes.Count; i++)
                if (!double.TryParse(boxes[i].Text, NumberStyles.Float, CultureInfo.CurrentCulture, out values[i])) { note.Text = "Every box needs a number."; return; }
            for (var i = 0; i < values.Length; i += 2)
                if (values[i] > values[i + 1]) { note.Text = "Each warning line must be at or below its critical line."; return; }
            b.IsEnabled = false;
            try { await save(values); note.Text = "Saved. New lines apply from the next reading."; await RefreshNowAsync(); }
            catch (NexusApiException ex) { note.Text = ex.Message; }
            finally { b.IsEnabled = true; }
        });
        saveButton.HorizontalAlignment = HorizontalAlignment.Left;
        saveButton.Margin = new Thickness(0, 10, 0, 0);
        block.Children.Add(saveButton);
        block.Children.Add(note);
        return block;
    }
}
