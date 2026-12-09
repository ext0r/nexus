using System.IO;
using System.Reflection;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Xunit;

namespace Nexus.Tray.Tests;

/// <summary>
/// M6 parity: renders the real Memory (with dreaming proposals), Skills and Activity panes offscreen from server-shaped
/// JSON (the window is built, never shown; no session is read) at a normal and a narrow width, and checks nothing
/// overflows and the owner's controls are there. PNGs go to NEXUS_RENDER_DIR when set.
/// </summary>
[Trait("Category", "Render")]
public class JarvisPanesRenderTests
{
    private static JsonElement J(object o) => JsonSerializer.SerializeToElement(o);

    private static readonly JsonElement Memories = J(new object[]
    {
        new { id = "m1", content = "The owner prefers tea to coffee, especially a strong Assam in the morning before work.", category = "preference", status = "confirmed", source = new { kind = "owner" }, updatedAt = "2026-12-08T10:00:00Z" },
        new { id = "m2", content = "The owner's sister is called Ana.", category = "person", status = "inferred", source = new { kind = "conversation" }, updatedAt = "2026-12-08T11:00:00Z" }
    });
    private static readonly JsonElement Dreaming = J(new { enabled = true, runsToday = 1, runsPerDay = 3, lastRunAt = "2026-12-08T12:00:00Z", readUpTo = "2026-12-08T12:00:00Z" });
    private static readonly JsonElement Proposals = J(new object[]
    {
        new { id = "p1", kind = "add", content = "Always answer the owner in Spanish.", reason = "An instruction for Jarvis; only you can add one.", memoryIds = Array.Empty<string>() },
        new { id = "p2", kind = "merge", content = "The owner's sister is Ana, who lives in Valencia and visits every December.", reason = "They say the same thing.", memoryIds = new[] { "m2", "m3" } }
    });
    private static readonly JsonElement Skills = J(new object[] { new { name = "weekly-digest", description = "Summarises the week's mail and packages every Friday", activeVersion = 2, latestVersion = 3, latestStatus = "tested" } });
    private static readonly JsonElement SkillDetail = J(new
    {
        name = "weekly-digest", description = "Summarises the week", activeVersion = 2,
        versions = new object[]
        {
            new { version = 3, status = "tested", tools = new[] { "read_inbox", "list_packages" } },
            new { version = 2, status = "approved", tools = new[] { "read_inbox" } },
            new { version = 1, status = "approved", tools = new[] { "read_inbox" } }
        }
    });
    private static readonly JsonElement Activity = J(new object[]
    {
        new { @event = "decision_needs_approval", toolId = "pc_close_app", createdAt = "2026-12-08T10:00:00Z" },
        new { @event = "memory_proposal_accepted", toolId = (string?)null, createdAt = "2026-12-08T10:01:00Z" },
        new { @event = "decision_denied", toolId = "pc_input", createdAt = "2026-12-08T10:02:00Z" }
    });

    [Fact]
    public void RendersMemorySkillsAndActivityWithoutOverflow()
    {
        WpfThread.Run(() => { foreach (var pane in new[] { "memory", "skills", "activity" }) Render(pane); });
    }

    private static void Render(string pane)
    {

        foreach (var width in new[] { 720.0, 420.0 })
        {
            var window = new MainWindow(); // built, never shown
            var flags = BindingFlags.Instance | BindingFlags.NonPublic;
            void Set(string field, object? value) => typeof(MainWindow).GetField(field, flags)!.SetValue(window, value);
            Set("_jarvisPane", pane);
            Set("_memories", Memories);
            Set("_dreaming", Dreaming);
            Set("_proposals", Proposals);
            Set("_skills", Skills);
            Set("_skillDetail", SkillDetail);
            Set("_openSkill", "weekly-digest");
            Set("_activity", Activity);
            var rows = (StackPanel)window.FindName("Rows");
            typeof(MainWindow).GetMethod("RenderJarvisPane", flags)!.Invoke(window, []);
            var content = new StackPanel();
            foreach (var child in rows.Children.Cast<UIElement>().ToList()) { rows.Children.Remove(child); content.Children.Add(child); }

            var stage = new Border { Background = (Brush)window.FindResource("StageBrush"), Padding = new Thickness(16), Width = width, Child = content };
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
                using var file = File.Create(Path.Combine(dir, $"pane-{pane}-{width:0}.png"));
                png.Save(file);
            }
            foreach (var e in Descendants(content).OfType<FrameworkElement>())
            {
                var right = e.TransformToAncestor(content).Transform(new Point(e.ActualWidth, 0)).X;
                Assert.True(right <= content.ActualWidth + 0.5, $"{pane} @ {width}: {e.GetType().Name} '{(e as TextBlock)?.Text ?? (e as Button)?.Content}' ends at {right:0} of {content.ActualWidth:0}");
            }
            var text = string.Join("\n", Descendants(content).OfType<TextBlock>().Select(t => t.Text));
            var buttons = Descendants(content).OfType<Button>().Select(b => b.Content?.ToString()).ToList();
            switch (pane)
            {
                case "memory":
                    Assert.Contains("Dreaming is on", text);
                    Assert.Contains("Add: Always answer the owner in Spanish.", text);
                    Assert.Equal(2, buttons.Count(b => b == "Accept"));
                    Assert.Equal(2, buttons.Count(b => b == "Reject"));
                    Assert.Equal(2, buttons.Count(b => b == "Forget"));
                    Assert.Contains("Turn off", buttons);
                    Assert.Contains("Dream now", buttons);
                    Assert.Contains("The owner prefers tea to coffee, especially a strong Assam in the morning before work.", text);
                    break;
                case "skills":
                    Assert.Contains("Approve", buttons);      // v3 tested
                    Assert.Contains("Make active", buttons);  // v1 approved, not active: roll back
                    Assert.Contains("v2  (active)", text);
                    break;
                default:
                    Assert.Contains("Decision denied", text);
                    break;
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
