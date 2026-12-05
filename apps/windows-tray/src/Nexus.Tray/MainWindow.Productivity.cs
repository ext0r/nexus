using System.Globalization;
using System.IO;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using Nexus.Tray.Models;
using Nexus.Tray.Services;

namespace Nexus.Tray;

/// <summary>Email templates, send later, repeating reminders and the palette calculator.</summary>
public partial class MainWindow
{
    // ---------- templates: saved text for replies you write often, kept on this PC ----------

    internal sealed record MailTemplate(string Name, string Body);

    private static readonly string TemplatesPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Nexus", "templates.json");

    private static List<MailTemplate> LoadTemplates()
    {
        try { return File.Exists(TemplatesPath) ? JsonSerializer.Deserialize<List<MailTemplate>>(File.ReadAllText(TemplatesPath)) ?? [] : []; }
        catch (Exception ex) when (ex is IOException or JsonException) { return []; }
    }

    private static void SaveTemplates(List<MailTemplate> list)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(TemplatesPath)!);
        File.WriteAllText(TemplatesPath, JsonSerializer.Serialize(list, new JsonSerializerOptions { WriteIndented = true }));
    }

    /// <summary>A template's name: its first line, cut short.</summary>
    internal static string TemplateName(string body)
    {
        var first = body.Trim().Split('\n')[0].Trim();
        return first.Length > 40 ? first[..40].TrimEnd() + "..." : first;
    }

    /// <summary>Insert a saved template, save the current text as one, or remove one.</summary>
    private Button TemplatesTool(Func<string> current, Action<string> insert)
    {
        var menu = new ContextMenu();
        var b = MenuTool("file-text", "Templates", menu);
        menu.Opened += (_, _) =>
        {
            menu.Items.Clear();
            var list = LoadTemplates();
            foreach (var t in list) AddMenu(menu, t.Name, () => insert(t.Body), "file-text");
            if (list.Count == 0) menu.Items.Add(new MenuItem { Header = "No templates yet", IsEnabled = false });
            menu.Items.Add(new Separator());
            AddMenu(menu, "Save this text as a template", () =>
            {
                var text = current().Trim();
                if (text.Length == 0) { CheckedLine.Text = "Write something first, then save it as a template."; return; }
                var all = LoadTemplates();
                var name = TemplateName(text);
                all.RemoveAll(t => t.Name == name);
                all.Add(new MailTemplate(name, text));
                try { SaveTemplates(all); CheckedLine.Text = "Template saved: " + name; }
                catch (IOException ex) { CheckedLine.Text = "Template not saved: " + ex.Message; }
            }, "check");
            if (list.Count > 0)
            {
                var remove = new MenuItem { Header = "Remove a template" };
                foreach (var t in list)
                {
                    var item = new MenuItem { Header = t.Name };
                    item.Click += (_, _) =>
                    {
                        var all = LoadTemplates();
                        all.RemoveAll(x => x.Name == t.Name);
                        try { SaveTemplates(all); CheckedLine.Text = "Template removed."; }
                        catch (IOException ex) { CheckedLine.Text = "Not removed: " + ex.Message; }
                    };
                    remove.Items.Add(item);
                }
                menu.Items.Add(remove);
            }
        };
        return b;
    }

    // ---------- send later ----------

    private IReadOnlyList<ScheduledSendItem> _scheduled = [];

    private async Task LoadScheduledAsync()
    {
        if (_api is null) return;
        IReadOnlyList<ScheduledSendItem> fresh;
        try { fresh = (await _api.GetScheduledAsync()).Scheduled; }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or JsonException) { return; }
        // tell the owner when one they were waiting on went out or failed
        var waiting = _scheduled.Where(s => s.Status is "pending" or "sending").Select(s => s.Id).ToHashSet();
        foreach (var s in fresh.Where(s => waiting.Contains(s.Id)))
        {
            if (s.Status == "sent") Alert("Scheduled email sent", s.Subject.Length > 0 ? s.Subject : "(no subject)");
            else if (s.Status == "failed") Alert("Scheduled email failed", s.Error ?? s.Subject);
        }
        var changed = !fresh.Select(s => s.Id + s.Status).SequenceEqual(_scheduled.Select(s => s.Id + s.Status));
        _scheduled = fresh;
        if (changed && NavTasks.IsChecked == true) RenderView();
    }

    private ContextMenu SendLaterMenu(Func<DateTimeOffset, string, Task> send) => WhenMenu(send);

    private UIElement? ScheduledSection()
    {
        if (_scheduled.Count == 0) return null;
        var panel = new StackPanel();
        panel.Children.Add(Section("Scheduled email"));
        var card = Card();
        foreach (var s in _scheduled)
        {
            var row = new DockPanel { Margin = new Thickness(14, 10, 10, 10) };
            if (s.Status is "pending" or "failed")
            {
                var cancel = ToolIcon("x", s.Status == "failed" ? "Remove" : "Cancel sending", () => _ = CancelScheduledAsync(s));
                DockPanel.SetDock(cancel, Dock.Right);
                row.Children.Add(cancel);
            }
            var at = DateTimeOffset.TryParse(s.SendAt, CultureInfo.InvariantCulture, DateTimeStyles.None, out var when) ? when.ToLocalTime() : DateTimeOffset.Now;
            var state = s.Status switch
            {
                "sent" => "Sent " + LocalWhen(at),
                "failed" => "Failed: " + (s.Error ?? "the provider refused"),
                "sending" => "Sending now",
                _ => "Sends " + LocalWhen(at)
            };
            var text = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            text.Children.Add(new TextBlock { Text = s.Subject.Length > 0 ? s.Subject : "(no subject)", FontSize = 14, FontWeight = FontWeights.Medium, TextTrimming = TextTrimming.CharacterEllipsis });
            text.Children.Add(new TextBlock
            {
                Text = "To " + string.Join(", ", s.To) + "  ·  " + state, FontSize = 12, TextTrimming = TextTrimming.CharacterEllipsis, Margin = new Thickness(0, 2, 0, 0),
                Foreground = Res(s.Status == "failed" ? "CriticalText" : "Muted")
            });
            row.Children.Add(text);
            card.Children.Add(row);
        }
        panel.Children.Add((UIElement)card.Parent);
        return panel;
    }

    private async Task CancelScheduledAsync(ScheduledSendItem s)
    {
        try { await _api!.CancelScheduledAsync(s.Id); CheckedLine.Text = s.Status == "failed" ? "Removed." : "Cancelled; it will not be sent."; await LoadScheduledAsync(); RenderView(); }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { CheckedLine.Text = ex.Message; await LoadScheduledAsync(); }
    }

    // ---------- repeating reminders ----------

    internal static readonly (string? Value, string Label)[] RepeatChoices =
        [(null, "Doesn't repeat"), ("daily", "Every day"), ("weekdays", "Every weekday"), ("weekly", "Every week"), ("monthly", "Every month")];

    internal static string RepeatLabel(string? repeat) => RepeatChoices.FirstOrDefault(c => c.Value == repeat).Label ?? "Doesn't repeat";

    private string? _newTaskRepeat;

    private Button RepeatTool()
    {
        var menu = new ContextMenu();
        var b = MenuTool("repeat", RepeatLabel(_newTaskRepeat), menu);
        if (_newTaskRepeat is not null) b.Background = Res("AccentSoft");
        foreach (var (value, label) in RepeatChoices)
            AddMenu(menu, label, () => { _newTaskRepeat = value; RenderView(); });
        return b;
    }

    // ---------- palette calculator ----------

    private static readonly Regex Arithmetic = new(@"^[\d\s.+\-*/()%]+$");

    /// <summary>"12*4+3" -> "51"; anything that is not plain arithmetic -> false.</summary>
    internal static bool TryCalc(string q, out string result)
    {
        result = "";
        var text = q.Replace(",", "").Trim();
        if (text.Length < 3 || !Arithmetic.IsMatch(text) || !Regex.IsMatch(text, @"\d\s*[+\-*/%]\s*[\d(]")) return false;
        if (Regex.IsMatch(text, @"^\d+(-\d+)+$")) return false; // phone numbers and dates, not sums
        try
        {
            var value = Convert.ToDouble(new System.Data.DataTable().Compute(text, null), CultureInfo.InvariantCulture);
            if (double.IsNaN(value) || double.IsInfinity(value)) return false;
            result = Math.Round(value, 10).ToString("#,0.##########", CultureInfo.CurrentCulture);
            return true;
        }
        catch (Exception ex) when (ex is System.Data.EvaluateException or System.Data.SyntaxErrorException or InvalidCastException or OverflowException or DivideByZeroException) { return false; }
    }
}
