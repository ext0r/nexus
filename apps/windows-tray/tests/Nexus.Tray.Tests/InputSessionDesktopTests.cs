using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using Nexus.Tray.Services;
using Xunit;

namespace Nexus.Tray.Tests;

/// <summary>
/// D6 on the real desktop, with real SendInput, hooks and indicator, against windows this test creates. The session
/// engine refuses to send anything unless the test's own window is in front, so no other app can receive input.
/// Physical owner input, a real lock and a real UAC prompt can not be produced by a program: those are unit-tested
/// with fakes and listed as manual checks.
/// </summary>
[Trait("Category", "Desktop")]
public class InputSessionDesktopTests
{
    private sealed class Stage : IDisposable
    {
        public Dispatcher Ui = null!;
        public Window Main = null!, Other = null!;
        public TextBox Box = null!;
        public int Clicks;
        public Button Button = null!;
        public IntPtr MainHwnd, OtherHwnd;
        public readonly string Title = "Nexus D6 input test " + Guid.NewGuid().ToString("N")[..8];
        public Action? Hotkey;
        public bool HotkeyRegistered;
        private readonly Thread _thread;

        public Stage()
        {
            var ready = new ManualResetEventSlim();
            _thread = new Thread(() =>
            {
                Ui = Dispatcher.CurrentDispatcher;
                Box = new TextBox { Width = 380, Height = 32, FontSize = 16, Margin = new Thickness(20, 20, 0, 0), HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Top };
                Button = new Button { Content = "Test button", Width = 160, Height = 40, Margin = new Thickness(20, 80, 0, 0), HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Top };
                Button.Click += (_, _) => Clicks++;
                var grid = new Grid();
                grid.Children.Add(Box);
                grid.Children.Add(Button);
                Main = new Window { Title = Title, Width = 480, Height = 260, Left = 120, Top = 120, Content = grid, Topmost = true };
                Other = new Window { Title = Title + " (other)", Width = 300, Height = 160, Left = 700, Top = 140 };
                Main.Show();
                Other.Show();
                MainHwnd = new WindowInteropHelper(Main).Handle;
                OtherHwnd = new WindowInteropHelper(Other).Handle;
                // Ctrl+Alt+End: registered here only if no other app owns it, so injecting it can only reach this test
                HotkeyRegistered = RegisterHotKey(MainHwnd, 0xD6, 0x0002 | 0x0001 | 0x4000, 0x23);
                HwndSource.FromHwnd(MainHwnd)!.AddHook((IntPtr h, int msg, IntPtr w, IntPtr l, ref bool handled) =>
                {
                    if (msg == 0x0312 && w.ToInt32() == 0xD6) { Hotkey?.Invoke(); handled = true; }
                    return IntPtr.Zero;
                });
                ready.Set();
                Dispatcher.Run();
            });
            _thread.SetApartmentState(ApartmentState.STA);
            _thread.IsBackground = true;
            _thread.Start();
            ready.Wait();
        }

        public T On<T>(Func<T> f) => Ui.Invoke(f);

        public void Dispose()
        {
            Ui.Invoke(() =>
            {
                if (HotkeyRegistered) UnregisterHotKey(MainHwnd, 0xD6);
                Main.Close();
                Other.Close();
            });
            Ui.InvokeShutdown();
            _thread.Join(3000);
        }
    }

    private static JsonElement J(object o) => JsonSerializer.SerializeToElement(o);

    private static void NothingHeld()
    {
        foreach (var vk in new[] { 0xA2, 0xA3, 0xA0, 0xA1, 0xA4, 0xA5, 0x01, 0x02 }) // ctrl, shift, alt (both sides), both mouse buttons
            Assert.True((GetAsyncKeyState(vk) & 0x8000) == 0, $"key or button {vk:X2} is still held");
    }

    [Fact]
    public async Task TypesClicksAndStopsOnTheRealDesktop()
    {
        using var stage = new Stage();
        var desktop = new Win32DesktopState();
        var indicator = new ControlIndicator(stage.Ui);
        var ends = new List<string>();
        var m = new InputSessionManager(new Win32InputSink(), desktop, indicator, new LowLevelOwnerInputWatch(), () => true, () => true, () => true);
        m.Ended += (_, reason, _) => { lock (ends) ends.Add(reason); };
        var pid = Environment.ProcessId;
        object Start(string id, int minutes = 1) => new { session = id, minutes, keyboard = true, mouse = true, window_pid = pid, window_title = stage.Title };

        // 1. start: the window comes to the front, the indicator shows
        var started = await m.StartAsync(J(Start("real-1")), CancellationToken.None);
        Assert.True(started.Ok, started.Error);
        Assert.True(indicator.Visible);
        Assert.Contains("Jarvis is controlling", indicator.Banner);

        // 2. click into the text box, type, select all and delete with keys, type again, click the button
        var box = stage.On(() => stage.Box.TranslatePoint(new Point(10, 10), stage.Main));
        var dpi = stage.On(() => VisualTreeHelper_Dpi(stage.Main));
        Assert.True(m.Act(J(new { session = "real-1", action = "click", x = (int)(box.X * dpi), y = (int)(box.Y * dpi) })).Ok);
        Assert.True(m.Act(J(new { session = "real-1", action = "type", text = "Nexus D6 test 123" })).Ok);
        await Task.Delay(150);
        Assert.Equal("Nexus D6 test 123", stage.On(() => stage.Box.Text));
        Assert.True(m.Act(J(new { session = "real-1", action = "key", key = "a", ctrl = true })).Ok);
        Assert.True(m.Act(J(new { session = "real-1", action = "key", key = "backspace" })).Ok);
        Assert.True(m.Act(J(new { session = "real-1", action = "type", text = "ok" })).Ok);
        await Task.Delay(150);
        Assert.Equal("ok", stage.On(() => stage.Box.Text));
        var button = stage.On(() => stage.Button.TranslatePoint(new Point(40, 15), stage.Main));
        Assert.True(m.Act(J(new { session = "real-1", action = "click", x = (int)(button.X * dpi), y = (int)(button.Y * dpi) })).Ok);
        await Task.Delay(150);
        Assert.Equal(1, stage.On(() => stage.Clicks));
        NothingHeld();

        // 3. another window comes to the front: the session ends, and input is refused
        Assert.True(desktop.BringToFront(stage.OtherHwnd));
        await Task.Delay(700);
        Assert.Equal(["window_changed"], ends);
        Assert.False(indicator.Visible);
        Assert.False(m.Act(J(new { session = "real-1", action = "type", text = "never" })).Ok);
        await Task.Delay(150);
        Assert.Equal("ok", stage.On(() => stage.Box.Text));

        // 4. a new session needs its own start; the old one can not be reused
        Assert.False(m.Act(J(new { session = "real-2", action = "type", text = "x" })).Ok);

        // 5. Ctrl+Alt+End (only if this test owns the hotkey, so it can not reach another app)
        if (stage.HotkeyRegistered)
        {
            stage.Hotkey = () => m.EndActive("hotkey");
            Assert.True((await m.StartAsync(J(Start("real-3")), CancellationToken.None)).Ok);
            var sink = new Win32InputSink();
            sink.Key(0xA2, true, false); sink.Key(0xA4, true, false); sink.Key(0x23, true, true);
            sink.Key(0x23, false, true); sink.Key(0xA4, false, false); sink.Key(0xA2, false, false);
            await Task.Delay(500);
            Assert.Equal(["window_changed", "hotkey"], ends);
            Assert.False(indicator.Visible);
            NothingHeld();
        }

        // 6. expiry: a session whose time is up ends on its own
        var clock = DateTimeOffset.UtcNow;
        var timed = new InputSessionManager(new Win32InputSink(), desktop, indicator, new LowLevelOwnerInputWatch(), () => true, () => true, () => true, () => clock);
        var timedEnds = new List<string>();
        timed.Ended += (_, r, _) => { lock (timedEnds) timedEnds.Add(r); };
        Assert.True((await timed.StartAsync(J(Start("real-4")), CancellationToken.None)).Ok);
        clock = clock.AddMinutes(2);
        await Task.Delay(600);
        Assert.Equal(["expired"], timedEnds);
        Assert.False(indicator.Visible);
        NothingHeld();
    }

    private static double VisualTreeHelper_Dpi(Visual v) => System.Windows.Media.VisualTreeHelper.GetDpi(v).DpiScaleX;

    [DllImport("user32.dll")] private static extern bool RegisterHotKey(IntPtr hwnd, int id, uint modifiers, uint vk);
    [DllImport("user32.dll")] private static extern bool UnregisterHotKey(IntPtr hwnd, int id);
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int vk);
}
