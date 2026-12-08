using System.IO;
using System.Reflection;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Nexus.Tray.Models;
using Xunit;

namespace Nexus.Tray.Tests;

/// <summary>
/// Renders the real Job view and approval card offscreen (the window is built but never shown, no session is read or
/// signed in) for the D5.1 states, at a normal and a narrow width, and checks nothing overflows. PNGs go to
/// NEXUS_RENDER_DIR when set, for a person to look at.
/// </summary>
[Trait("Category", "Render")]
public class ApprovalCardRenderTests
{
    private const string Pc = "Desk PC";
    private static readonly string Device = "8f0c2d6e-0000-4000-8000-00000000d5c1";

    private static JsonElement Input(object o) => JsonSerializer.SerializeToElement(o);

    private static JarvisJob Job(string objective, string state, string? outcome = null) =>
        new("job-1", objective, state, outcome, "anthropic:claude-haiku-5-5", null, false, false, "2026-12-08T10:00:00Z", "2026-12-08T10:01:00Z", null);

    private static JarvisStep Step(string tool, object input, string status, JarvisToolInfo info, bool sideEffect, string? reason, string? error = null, int minutes = 12) =>
        new("step-1", 0, tool, Input(input), "digest", status, sideEffect, DateTime.UtcNow.AddMinutes(minutes).ToString("o"), error, null, reason, info);

    private static readonly JarvisToolInfo Open = new("Opens an app from the allowlist on the enrolled PC.", "pc:control", "Yes: close the app again.");
    private static readonly JarvisToolInfo Close = new("Asks an app on the enrolled PC to close, like clicking its X. Never forces it.", "pc:apps:manage", "No: the app has to be opened again. Unsaved work is protected by the app's own prompt.");
    private static readonly JarvisToolInfo Shot = new("Captures the PC's primary screen and reads it with Claude Haiku 5.5.", "pc:screen", "Nothing changes on the PC.");

    public static IEnumerable<object[]> States()
    {
        yield return ["1-pending-open", Job("Open Paint so I can sketch the floor plan", "AWAITING_APPROVAL"),
            Step("pc_open_app", new { app = "paint", device = Device, deviceName = Pc }, "awaiting_approval", Open, true, "You asked to sketch the floor plan; Paint is on the allowlist."), true];
        yield return ["2-pending-close", Job("Close Paint, I'm done with the sketch", "AWAITING_APPROVAL"),
            Step("pc_close_app", new { pid = 18244, app = "mspaint", device = Device, deviceName = Pc }, "awaiting_approval", Close, true, "Paint (pid 18244) is the only Paint window open on Desk PC."), true];
        yield return ["3-pending-screenshot", Job("What's on my screen right now?", "AWAITING_APPROVAL"),
            Step("pc_screenshot", new { device = Device, deviceName = Pc }, "awaiting_approval", Shot, false, "To answer, I need to see the screen once."), true];
        yield return ["4-expired", Job("Close Paint, I'm done with the sketch", "OBSERVING", "The approval expired after 15 minutes; Paint was not closed."),
            Step("pc_close_app", new { pid = 18244, app = "mspaint", device = Device, deviceName = Pc }, "expired", Close, true, null, minutes: -3), true];
        yield return ["5-rejected", Job("Close Paint, I'm done with the sketch", "SUCCEEDED", "You declined, so Paint is still open."),
            Step("pc_close_app", new { pid = 18244, app = "mspaint", device = Device, deviceName = Pc }, "denied", Close, true, null, "The owner declined this action; it did not run."), true];
        yield return ["6-approved", Job("Open Paint so I can sketch the floor plan", "AWAITING_DEVICE"),
            Step("pc_open_app", new { app = "paint", device = Device, deviceName = Pc }, "dispatched", Open, true, null), true];
        yield return ["7-pending-control-off", Job("Close Paint, I'm done with the sketch", "AWAITING_APPROVAL"),
            Step("pc_close_app", new { pid = 18244, app = "mspaint", device = Device, deviceName = Pc }, "awaiting_approval", Close, true, "Paint (pid 18244) is the only Paint window open on Desk PC."), false];
        // aimed at another enrolled PC: this PC's switch says nothing about it
        yield return ["8-pending-other-pc-control-off", Job("Close Paint on the laptop", "AWAITING_APPROVAL"),
            Step("pc_close_app", new { pid = 9120, app = "mspaint", device = "1d4e7a90-0000-4000-8000-0000000a2b3c", deviceName = "Laptop" }, "awaiting_approval", Close, true, "Paint is open on the laptop."), false];
    }

    [Fact]
    public void RendersEveryStateWithoutOverflow()
    {
        Exception? failure = null;
        // one STA thread for every state: the Application and its theme belong to the thread that made them
        var thread = new Thread(() =>
        {
            try { foreach (var s in States()) Render((string)s[0], (JarvisJob)s[1], (JarvisStep)s[2], (bool)s[3]); }
            catch (Exception ex) { failure = ex; }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();
        if (failure is not null) throw new Xunit.Sdk.XunitException(failure.ToString());
    }

    private static void Render(string name, JarvisJob job, JarvisStep step, bool controlOn)
    {
        if (Application.Current is null)
        {
            // relative pack URIs (the icon, fonts) are the tray's; the public setter refuses once the test host is known
            typeof(Application).GetField("_resourceAssembly", BindingFlags.NonPublic | BindingFlags.Static)!.SetValue(null, typeof(MainWindow).Assembly);
            _ = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        }
        if (Application.Current!.Resources.MergedDictionaries.Count == 0)
            Application.Current.Resources.MergedDictionaries.Add(new ResourceDictionary { Source = new Uri("pack://application:,,,/Nexus.Tray;component/Theme.xaml") });

        foreach (var width in new[] { 720.0, 420.0 })
        {
            var window = new MainWindow(); // built, never shown: Loaded (and the saved session) never runs
            var flags = BindingFlags.Instance | BindingFlags.NonPublic;
            typeof(MainWindow).GetField("_controlOn", flags)!.SetValue(window, controlOn);
            typeof(MainWindow).GetField("_thisDeviceRowId", flags)!.SetValue(window, (Func<string?>)(() => Device)); // never the real credential
            var rows = (StackPanel)window.FindName("Rows");
            typeof(MainWindow).GetMethod("RenderJobDetail", flags)!.Invoke(window, [new JarvisJobDetail(job, [step])]);
            var card = (FrameworkElement)rows.Children[0];
            rows.Children.Clear();

            // the window gives every TextBlock its Text colour; the stage stands in for it
            var stage = new Border { Background = (Brush)window.FindResource("StageBrush"), Padding = new Thickness(16), Width = width, Child = card };
            stage.SetValue(TextElement.ForegroundProperty, window.FindResource("Text"));
            stage.Measure(new Size(width, double.PositiveInfinity));
            stage.Arrange(new Rect(stage.DesiredSize));
            stage.UpdateLayout();

            if (Environment.GetEnvironmentVariable("NEXUS_RENDER_DIR") is { Length: > 0 } dir)
            {
                var bmp = new RenderTargetBitmap((int)Math.Ceiling(stage.ActualWidth), (int)Math.Ceiling(stage.ActualHeight), 96, 96, PixelFormats.Pbgra32);
                bmp.Render(stage);
                var png = new PngBitmapEncoder();
                png.Frames.Add(BitmapFrame.Create(bmp));
                Directory.CreateDirectory(dir);
                using var file = File.Create(Path.Combine(dir, $"{name}-{width:0}.png"));
                png.Save(file);
            }
            // nothing is wider than the card: every line wraps and every button is inside it
            foreach (var e in Descendants(card).OfType<FrameworkElement>())
            {
                var right = e.TransformToAncestor(card).Transform(new Point(e.ActualWidth, 0)).X;
                // inside its own parent too: an unwrapped line is arranged at its full width and only clipped when drawn
                if (VisualTreeHelper.GetParent(e) is FrameworkElement parent)
                {
                    var inParent = e.TransformToAncestor(parent).Transform(new Point(e.ActualWidth, 0)).X;
                    Assert.True(inParent <= parent.ActualWidth + 0.5, $"{name} @ {width}: {e.GetType().Name} '{(e as TextBlock)?.Text ?? (e as Button)?.Content}' is cut off ({inParent:0} > {parent.ActualWidth:0})");
                }
                Assert.True(right <= card.ActualWidth + 0.5, $"{name} @ {width}: {e.GetType().Name} '{(e as TextBlock)?.Text ?? (e as Button)?.Content}' ends at {right:0} of {card.ActualWidth:0}");
            }
            var text = string.Join("\n", Descendants(card).OfType<TextBlock>().Select(t => t.Text));
            Assert.DoesNotContain(step.Input.GetProperty("device").GetString()!, text); // the internal device id never shows
            var buttons = Descendants(card).OfType<Button>().Select(b => b.Content?.ToString()).ToList();
            if (step.Status == "awaiting_approval")
            {
                Assert.Contains("Approve", buttons);
                Assert.Contains("Reject", buttons);
                Assert.Contains("On: " + ((JsonElement)step.Input).GetProperty("deviceName").GetString(), text);
                Assert.Contains("Needs approval because", text);
                Assert.Contains("Expires", text);
                var mine = step.Input.GetProperty("device").GetString() == Device;
                Assert.Equal(!controlOn && mine, text.Contains("Control of this PC is switched off"));
            }
            else
            {
                Assert.DoesNotContain("Approve", buttons);
            }


        }
    }

    private static IEnumerable<DependencyObject> Descendants(DependencyObject root)
    {
        for (var i = 0; i < VisualTreeHelper.GetChildrenCount(root); i++)
        {
            var child = VisualTreeHelper.GetChild(root, i);
            yield return child;
            foreach (var d in Descendants(child)) yield return d;
        }
    }
}
