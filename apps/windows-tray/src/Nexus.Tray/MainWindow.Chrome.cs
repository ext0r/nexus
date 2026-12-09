using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Threading;

namespace Nexus.Tray;

/// <summary>The frameless window: our caption buttons, a maximize that stops at the taskbar, self-clearing status text.</summary>
public partial class MainWindow
{
    private DispatcherTimer? _statusClear;

    private void SetUpChrome()
    {
        // a frameless window would maximize over the taskbar; clamp it to the monitor's work area
        HwndSource.FromHwnd(new WindowInteropHelper(this).Handle)?.AddHook(WndProc);

        // Ctrl+Shift+N from any app; if another app already owns it, the shortcut still works inside Nexus
        _scratchHotkey = RegisterHotKey(new WindowInteropHelper(this).Handle, ScratchHotkeyId, 0x0002 | 0x0004 | 0x4000 /* CTRL | SHIFT | NOREPEAT */, 0x4E /* N */);
        // Ctrl+Shift+Space: ask Nexus by voice from any app
        RegisterHotKey(new WindowInteropHelper(this).Handle, VoiceHotkeyId, 0x0002 | 0x0004 | 0x4000, 0x20 /* SPACE */);
        // Ctrl+Alt+End: emergency stop for Jarvis on this PC, from any app
        // D6: a keyboard/mouse session never starts unless this registration worked
        _stopHotkey = RegisterHotKey(new WindowInteropHelper(this).Handle, StopHotkeyId, 0x0002 | 0x0001 | 0x4000 /* CTRL | ALT | NOREPEAT */, 0x23 /* END */);

        // status messages fade back to nothing after a few seconds
        _statusClear = new DispatcherTimer { Interval = TimeSpan.FromSeconds(8) };
        _statusClear.Tick += (_, _) => { _statusClear.Stop(); CheckedLine.Text = ""; };
        DependencyPropertyDescriptor.FromProperty(TextBlock.TextProperty, typeof(TextBlock)).AddValueChanged(CheckedLine, (_, _) =>
        {
            _statusClear.Stop();
            if (CheckedLine.Text.Length > 0) _statusClear.Start();
        });
    }

    private void Minimize_Click(object sender, RoutedEventArgs e) => WindowState = WindowState.Minimized;

    private void Maximize_Click(object sender, RoutedEventArgs e) =>
        WindowState = WindowState == WindowState.Maximized ? WindowState.Normal : WindowState.Maximized;

    private void CloseWindow_Click(object sender, RoutedEventArgs e) => Close(); // hides to the tray, see OnClosing

    private void Window_StateChanged(object? sender, EventArgs e)
    {
        var max = WindowState == WindowState.Maximized;
        Frame.CornerRadius = new CornerRadius(max ? 0 : 26);
        Frame.BorderThickness = new Thickness(max ? 0 : 1);
        MaxButton.Content = max ? "copy" : "square";
        MaxButton.ToolTip = max ? "Restore" : "Maximize";
        System.Windows.Automation.AutomationProperties.SetName(MaxButton, max ? "Restore" : "Maximize");
    }

    private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        const int WM_GETMINMAXINFO = 0x0024, WM_HOTKEY = 0x0312;
        if (msg == WM_HOTKEY && wParam.ToInt32() == ScratchHotkeyId)
        {
            ToggleScratchpad();
            handled = true;
            return IntPtr.Zero;
        }
        if (msg == WM_HOTKEY && wParam.ToInt32() == StopHotkeyId)
        {
            _ = EmergencyStopAsync("hotkey");
            handled = true;
            return IntPtr.Zero;
        }
        if (msg == WM_HOTKEY && wParam.ToInt32() == VoiceHotkeyId)
        {
            Show();
            if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
            Activate();
            if (DashboardView.Visibility == Visibility.Visible) { NavAsk.IsChecked = true; _ = ToggleListeningAsync(); }
            handled = true;
            return IntPtr.Zero;
        }
        if (msg != WM_GETMINMAXINFO) return IntPtr.Zero;
        var monitor = MonitorFromWindow(hwnd, 2 /* MONITOR_DEFAULTTONEAREST */);
        var info = new MONITORINFO { cbSize = Marshal.SizeOf<MONITORINFO>() };
        if (monitor == IntPtr.Zero || !GetMonitorInfo(monitor, ref info)) return IntPtr.Zero;
        var mmi = Marshal.PtrToStructure<MINMAXINFO>(lParam);
        mmi.ptMaxPosition.X = info.rcWork.Left - info.rcMonitor.Left;
        mmi.ptMaxPosition.Y = info.rcWork.Top - info.rcMonitor.Top;
        mmi.ptMaxSize.X = info.rcWork.Right - info.rcWork.Left;
        mmi.ptMaxSize.Y = info.rcWork.Bottom - info.rcWork.Top;
        Marshal.StructureToPtr(mmi, lParam, true);
        return IntPtr.Zero; // not handled: WPF still applies MinWidth/MinHeight
    }

    [StructLayout(LayoutKind.Sequential)] private struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] private struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] private struct MINMAXINFO { public POINT ptReserved, ptMaxSize, ptMaxPosition, ptMinTrackSize, ptMaxTrackSize; }
    [StructLayout(LayoutKind.Sequential)] private struct MONITORINFO { public int cbSize; public RECT rcMonitor, rcWork; public uint dwFlags; }

    private const int ScratchHotkeyId = 0x4E58;
    private const int VoiceHotkeyId = 0x4E59;
    private const int StopHotkeyId = 0x4E5A;
    private bool _scratchHotkey;
    private volatile bool _stopHotkey;
    private ScratchpadWindow? _scratchpad;

    private void ToggleScratchpad()
    {
        _scratchpad ??= new ScratchpadWindow();
        if (_scratchpad.IsVisible && _scratchpad.IsActive) _scratchpad.Hide();
        else _scratchpad.ShowAndFocus();
    }

    [DllImport("user32.dll")] private static extern bool RegisterHotKey(IntPtr hwnd, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] private static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);
}
