using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;

namespace Nexus.Tray;

/// <summary>A quick note that floats over everything (Ctrl+Shift+N); kept on this PC and saved as you type.</summary>
public sealed class ScratchpadWindow : Window
{
    internal static readonly string FilePath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Nexus", "scratchpad.txt");
    private readonly TextBox _box;
    private readonly DispatcherTimer _save;

    public ScratchpadWindow()
    {
        Title = "Nexus scratchpad";
        Width = 420;
        Height = 380;
        MinWidth = 280;
        MinHeight = 200;
        WindowStyle = WindowStyle.None;
        ResizeMode = ResizeMode.CanResizeWithGrip;
        Topmost = true;
        ShowInTaskbar = false;
        Background = (Brush)FindResource("Popover");
        BorderBrush = (Brush)FindResource("PopoverBorder");
        BorderThickness = new Thickness(1);

        var head = new DockPanel { Margin = new Thickness(16, 12, 10, 6), Background = Brushes.Transparent };
        head.MouseLeftButtonDown += (_, e) => { if (e.ButtonState == MouseButtonState.Pressed) DragMove(); };
        var close = new Button { Style = (Style)FindResource("IconButton"), Content = "x", ToolTip = "Hide (Esc)" };
        System.Windows.Automation.AutomationProperties.SetName(close, "Hide scratchpad");
        close.Click += (_, _) => Hide();
        DockPanel.SetDock(close, Dock.Right);
        head.Children.Add(close);
        head.Children.Add(new TextBlock { Text = "Scratchpad", FontSize = 15, FontWeight = FontWeights.SemiBold, Foreground = (Brush)FindResource("Text"), VerticalAlignment = VerticalAlignment.Center });

        _box = new TextBox
        {
            Style = (Style)FindResource("BareArea"),
            Margin = new Thickness(16, 0, 16, 16),
            Text = File.Exists(FilePath) ? File.ReadAllText(FilePath) : ""
        };
        System.Windows.Automation.AutomationProperties.SetName(_box, "Scratchpad");
        _save = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(600) };
        _save.Tick += (_, _) => { _save.Stop(); Save(); };
        _box.TextChanged += (_, _) => { _save.Stop(); _save.Start(); };

        var foot = new TextBlock { Text = "Saved on this PC. Ctrl+Shift+N shows or hides it from anywhere.", FontSize = 11, Foreground = (Brush)FindResource("Muted"), Margin = new Thickness(16, 0, 16, 12) };
        var dock = new DockPanel();
        DockPanel.SetDock(head, Dock.Top);
        DockPanel.SetDock(foot, Dock.Bottom);
        dock.Children.Add(head);
        dock.Children.Add(foot);
        dock.Children.Add(_box);
        Content = dock;

        PreviewKeyDown += (_, e) => { if (e.Key == Key.Escape) { Hide(); e.Handled = true; } };
        Deactivated += (_, _) => Save();
        Closing += (_, e) => { Save(); if (!App.IsQuitting) { e.Cancel = true; Hide(); } };
    }

    public void ShowAndFocus()
    {
        if (!IsVisible)
        {
            var area = SystemParameters.WorkArea;
            Left = area.Right - Width - 24;
            Top = area.Bottom - Height - 24;
            Show();
        }
        Activate();
        _box.Focus();
        _box.CaretIndex = _box.Text.Length;
    }

    private void Save()
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(FilePath)!);
            File.WriteAllText(FilePath, _box.Text);
        }
        catch (IOException) { } // the next change saves again
    }
}
