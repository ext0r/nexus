using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using Nexus.Tray.Services;

namespace Nexus.Tray;

/// <summary>
/// D6: while Jarvis controls this PC, a red frame around every screen and a banner at the top say so, with the time
/// left and how to stop. Topmost, never focused, never clickable: it can not take the session window's focus or a click.
/// </summary>
public sealed class ControlIndicator : IControlIndicator
{
    private readonly Dispatcher _ui;
    private Window? _frame;
    private TextBlock? _text;
    private DispatcherTimer? _tick;

    public ControlIndicator(Dispatcher ui) => _ui = ui;

    /// <summary>For tests: whether it is on screen now.</summary>
    public bool Visible => _ui.Invoke(() => _frame?.IsVisible == true);
    public string? Banner => _ui.Invoke(() => _text?.Text);

    public void Show(string windowTitle, DateTimeOffset expiresAt) => _ui.Invoke(() =>
    {
        HideNow();
        var left = SystemParameters.VirtualScreenLeft;
        var top = SystemParameters.VirtualScreenTop;
        var red = new SolidColorBrush(Color.FromRgb(0xF0, 0x3E, 0x3E));
        _text = new TextBlock { Foreground = Brushes.White, FontSize = 15, FontWeight = FontWeights.SemiBold, TextAlignment = TextAlignment.Center };
        var banner = new Border
        {
            Background = red,
            CornerRadius = new CornerRadius(0, 0, 12, 12),
            Padding = new Thickness(18, 8, 18, 10),
            HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Top,
            Child = _text
        };
        var grid = new Grid();
        grid.Children.Add(new Border { BorderBrush = red, BorderThickness = new Thickness(5) });
        grid.Children.Add(banner);
        _frame = new Window
        {
            WindowStyle = WindowStyle.None,
            AllowsTransparency = true,
            Background = Brushes.Transparent,
            Topmost = true,
            ShowInTaskbar = false,
            ShowActivated = false,
            Focusable = false,
            IsHitTestVisible = false,
            Left = left,
            Top = top,
            Width = SystemParameters.VirtualScreenWidth,
            Height = SystemParameters.VirtualScreenHeight,
            Content = grid,
            Title = "Jarvis is controlling this PC"
        };
        _frame.SourceInitialized += (_, _) =>
        {
            var hwnd = new WindowInteropHelper(_frame).Handle;
            // click-through, never activated, not in Alt+Tab
            SetWindowLong(hwnd, -20, GetWindowLong(hwnd, -20) | 0x20 | 0x80000 | 0x08000000 | 0x80); // TRANSPARENT | LAYERED | NOACTIVATE | TOOLWINDOW
        };
        void Update()
        {
            var left = expiresAt - DateTimeOffset.UtcNow;
            if (left < TimeSpan.Zero) left = TimeSpan.Zero;
            _text!.Text = $"Jarvis is controlling \"{Trim(windowTitle)}\"   ·   {left:m\\:ss} left   ·   Ctrl+Alt+End or touch the mouse or keyboard to stop";
        }
        Update();
        _tick = new DispatcherTimer(TimeSpan.FromSeconds(1), DispatcherPriority.Normal, (_, _) => Update(), _ui);
        _frame.Show();
    });

    public void Hide() => _ui.Invoke(HideNow);

    private void HideNow()
    {
        _tick?.Stop();
        _tick = null;
        _frame?.Close();
        _frame = null;
    }

    private static string Trim(string s) => s.Length <= 60 ? s : s[..57] + "...";

    [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr hwnd, int index);
    [DllImport("user32.dll")] private static extern int SetWindowLong(IntPtr hwnd, int index, int value);
}
