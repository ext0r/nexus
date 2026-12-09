using System.Net.Http;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Nexus.Tray.Services;

namespace Nexus.Tray;

/// <summary>
/// M6 parity with the web console: Jarvis memory (with dreaming and its proposals), skills and activity, on the Ask
/// page next to Chat and Jobs. Everything shown is the server's answer; every button only asks the server.
/// </summary>
public partial class MainWindow
{
    private JsonElement? _memories, _dreaming, _proposals, _skills, _skillDetail, _activity;
    private string? _openSkill;
    private string _memoryQuery = "", _memoryDraft = "", _paneNote = "";
    private int _proposalCount;

    private async Task LoadJarvisPaneAsync(string pane)
    {
        if (_api is null) return;
        try
        {
            switch (pane)
            {
                case "memory":
                    _memories = (await _api.JarvisGetAsync("memory" + (_memoryQuery.Length > 0 ? "?q=" + Uri.EscapeDataString(_memoryQuery) : ""))).GetProperty("memories");
                    try
                    {
                        _dreaming = (await _api.JarvisGetAsync("dreaming")).GetProperty("dreaming");
                        _proposals = (await _api.JarvisGetAsync("memory/proposals")).GetProperty("proposals");
                        _proposalCount = _proposals.Value.GetArrayLength();
                    }
                    catch (NexusApiException ex) when (ex.Status == 404) { _dreaming = null; _proposals = null; } // a server from before dreaming
                    break;
                case "skills":
                    _skills = (await _api.JarvisGetAsync("skills")).GetProperty("skills");
                    _skillDetail = _openSkill is null ? null : await _api.JarvisGetAsync("skills/" + Uri.EscapeDataString(_openSkill));
                    break;
                case "activity":
                    _activity = (await _api.JarvisGetAsync("activity?limit=150")).GetProperty("activity");
                    break;
            }
        }
        catch (NexusApiException ex) when (ex.Status == 404) { _paneNote = "This server doesn't have that part of Jarvis yet."; }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException or JsonException or KeyNotFoundException) { _paneNote = ex.Message; }
        if (NavAsk.IsChecked == true && _jarvisPane == pane) RenderView();
    }

    /// <summary>Runs one server call from a button, then reloads the pane; the server's error is shown as it is.</summary>
    private Func<Button, Task> PaneAction(Func<Task> call, string? done = null) => async b =>
    {
        b.IsEnabled = false;
        try { await call(); _paneNote = done ?? ""; }
        catch (Exception ex) when (ex is NexusApiException or HttpRequestException or TaskCanceledException) { _paneNote = ex.Message; }
        await LoadJarvisPaneAsync(_jarvisPane);
    };

    private void RenderJarvisPane()
    {
        switch (_jarvisPane)
        {
            case "memory": RenderMemoryPane(); break;
            case "skills": RenderSkillsPane(); break;
            default: RenderActivityPane(); break;
        }
    }

    private void PaneNote()
    {
        if (_paneNote.Length > 0)
            Rows.Children.Add(new TextBlock { Text = _paneNote, Foreground = (Brush)FindResource("Text2"), FontSize = 13, Margin = new Thickness(2, 0, 0, 12), TextWrapping = TextWrapping.Wrap });
    }

    private static string Str(JsonElement e, string name) => e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString()! : "";

    private UIElement InputBar(string text, string hint, Action<string> changed, string buttonLabel, Func<Button, Task> run)
    {
        var wrap = new StackPanel { Margin = new Thickness(0, 0, 0, 12) };
        wrap.Children.Add(new TextBlock { Text = hint, Foreground = (Brush)FindResource("Text2"), FontSize = 12, Margin = new Thickness(2, 0, 0, 4) });
        var box = new TextBox { Text = text, MinHeight = 44, Margin = new Thickness(0, 0, 8, 0), VerticalContentAlignment = VerticalAlignment.Center, ToolTip = hint };
        System.Windows.Automation.AutomationProperties.SetName(box, hint);
        box.TextChanged += (_, _) => changed(box.Text);
        var go = Glass(buttonLabel, run, primary: true);
        box.KeyDown += async (_, e) => { if (e.Key == System.Windows.Input.Key.Enter) await run(go); };
        var bar = new DockPanel();
        DockPanel.SetDock(go, Dock.Right);
        bar.Children.Add(go);
        bar.Children.Add(box);
        wrap.Children.Add(bar);
        return wrap;
    }

    /// <summary>A row whose text wraps in full (memories and proposals are the content), with its buttons below.</summary>
    private UIElement WrapRow(string title, string meta, params Button[] buttons)
    {
        var panel = new StackPanel { Margin = new Thickness(20, 8, 20, 10) };
        panel.Children.Add(new TextBlock { Text = title, Foreground = (Brush)FindResource("Text"), FontSize = 14, TextWrapping = TextWrapping.Wrap });
        if (meta.Length > 0) panel.Children.Add(new TextBlock { Text = meta, Foreground = (Brush)FindResource("Text2"), FontSize = 12, Margin = new Thickness(0, 2, 0, 0), TextWrapping = TextWrapping.Wrap });
        if (buttons.Length > 0)
        {
            var row = new WrapPanel { Margin = new Thickness(0, 6, 0, 0) };
            foreach (var b in buttons) { b.Margin = new Thickness(0, 0, 8, 0); row.Children.Add(b); }
            panel.Children.Add(row);
        }
        return panel;
    }

    // ---------- memory ----------

    private void RenderMemoryPane()
    {
        SetHeader("Memory", "What Jarvis remembers about you. Confirmed came from you; inferred is Jarvis's reading of your chats.");
        PaneNote();
        if (_memories is null) { Rows.Children.Add(EmptyRow("Loading...")); return; }

        if (_dreaming is { } d)
        {
            var card = Card();
            card.Children.Add(Section("   Dreaming"));
            var on = d.GetProperty("enabled").GetBoolean();
            var meta = $"{d.GetProperty("runsToday").GetInt32()} of {d.GetProperty("runsPerDay").GetInt32()} runs today" + (Str(d, "lastRunAt") is { Length: > 0 } last ? "  ·  last " + When(last) : "");
            var toggle = Glass(on ? "Turn off" : "Turn on", PaneAction(() => _api!.JarvisSendAsync(HttpMethod.Put, "dreaming", new { enabled = !on })));
            var buttons = new List<Button> { toggle };
            if (on)
                buttons.Add(Glass("Dream now", PaneAction(async () =>
                    {
                        var o = (await _api!.JarvisSendAsync(HttpMethod.Post, "dreaming/run")).GetProperty("outcome");
                        _paneNote = o.GetProperty("ran").GetBoolean()
                            ? o.TryGetProperty("error", out var err) ? "Dreaming failed: " + err.GetString() : $"Read {o.GetProperty("messages").GetInt32()} message(s): saved {o.GetProperty("saved").GetInt32()}, proposed {o.GetProperty("proposed").GetInt32()}."
                            : "Nothing new to read.";
                    })));
            card.Children.Add(WrapRow(on ? "Dreaming is on" : "Dreaming is off",
                "Now and then Jarvis reads your new chat messages (never what it saw on your PC) and saves plain facts as inferred. Anything it would merge, correct or add as an instruction waits below for you. " + meta,
                [.. buttons]));
            foreach (var p in _proposals?.EnumerateArray() ?? Enumerable.Empty<JsonElement>())
                card.Children.Add(ProposalRow(p));
            Rows.Children.Add((UIElement)card.Parent);
        }

        Rows.Children.Add(InputBar(_memoryDraft, "Tell Jarvis something to remember", t => _memoryDraft = t, "Remember", PaneAction(async () =>
        {
            if (_memoryDraft.Trim().Length == 0) return;
            await _api!.JarvisSendAsync(HttpMethod.Post, "memory", new { content = _memoryDraft.Trim(), category = "fact" });
            _memoryDraft = "";
        })));
        Rows.Children.Add(InputBar(_memoryQuery, "Search memory", t => _memoryQuery = t.Trim(), "Search", async b => { _paneNote = ""; await LoadJarvisPaneAsync("memory"); }));

        var list = Card();
        list.Children.Add(Section(_memoryQuery.Length > 0 ? "   Matches" : "   Remembered"));
        var any = false;
        foreach (var m in _memories.Value.EnumerateArray())
        {
            any = true;
            var id = Str(m, "id");
            var status = Str(m, "status");
            var src = m.TryGetProperty("source", out var s) ? Str(s, "kind") : "";
            list.Children.Add(WrapRow(Str(m, "content"),
                $"{Cap(status)}  ·  {Str(m, "category")}  ·  from {src}  ·  {When(Str(m, "updatedAt"))}",
                Glass("Forget", async b =>
                {
                    if (MessageBox.Show(this, "Forget this memory and every earlier version of it?", "Nexus", MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes) return;
                    await PaneAction(() => _api!.JarvisSendAsync(HttpMethod.Delete, "memory/" + Uri.EscapeDataString(id)), "Forgotten.")(b);
                })));
        }
        if (!any) list.Children.Add(EmptyRow(_memoryQuery.Length > 0 ? "Nothing stored matches." : "Nothing remembered yet."));
        Rows.Children.Add((UIElement)list.Parent);
    }

    private UIElement ProposalRow(JsonElement p)
    {
        var id = Str(p, "id");
        var kind = Str(p, "kind") switch { "add" => "Add", "correct" => "Correct", "merge" => "Merge", var k => k };
        var accept = Glass("Accept", PaneAction(async () =>
        {
            var r = await _api!.JarvisSendAsync(HttpMethod.Post, "memory/proposals/" + Uri.EscapeDataString(id) + "/accept");
            _paneNote = Str(r, "state") == "stale" ? "That memory changed since Jarvis proposed this, so it was not applied." : "Accepted.";
        }), primary: true);
        var reject = Glass("Reject", PaneAction(() => _api!.JarvisSendAsync(HttpMethod.Post, "memory/proposals/" + Uri.EscapeDataString(id) + "/reject"), "Rejected."));
        return WrapRow($"{kind}: {Str(p, "content")}", Str(p, "reason"), accept, reject);
    }

    // ---------- skills ----------

    private void RenderSkillsPane()
    {
        SetHeader("Skills", "Saved ways of doing things. A version runs only after a dry-run test and your approval; roll back by making an earlier version active.");
        PaneNote();
        if (_skills is null) { Rows.Children.Add(EmptyRow("Loading...")); return; }

        if (_skillDetail is { } detail)
        {
            var card = Card();
            var name = Str(detail, "name");
            var active = detail.TryGetProperty("activeVersion", out var av) && av.ValueKind == JsonValueKind.Number ? av.GetInt32() : 0;
            card.Children.Add(Section("   " + name));
            foreach (var v in detail.GetProperty("versions").EnumerateArray())
            {
                var n = v.GetProperty("version").GetInt32();
                var status = Str(v, "status");
                var tools = string.Join(", ", v.GetProperty("tools").EnumerateArray().Select(t => t.GetString()));
                var basePath = "skills/" + Uri.EscapeDataString(name);
                (string, Func<Button, Task>)? act = status switch
                {
                    "draft" => ("Test (dry run)", PaneAction(() => _api!.JarvisSendAsync(HttpMethod.Post, $"{basePath}/versions/{n}/test"), "Test started; its Job is in Jobs.")),
                    "tested" => ("Approve", PaneAction(() => _api!.JarvisSendAsync(HttpMethod.Post, $"{basePath}/versions/{n}/approve"), "Approved.")),
                    "approved" when n != active => ("Make active", PaneAction(() => _api!.JarvisSendAsync(HttpMethod.Post, $"{basePath}/activate", new { version = n }), "Active version changed.")),
                    _ => null
                };
                card.Children.Add(Row(status == "approved" ? Tone.Ok : Tone.Warn, $"v{n}{(n == active ? "  (active)" : "")}", $"{Cap(status)}  ·  tools: {tools}", null, action: act));
            }
            Rows.Children.Add((UIElement)card.Parent);
        }

        var list = Card();
        list.Children.Add(Section("   Your skills"));
        var any = false;
        foreach (var s in _skills.Value.EnumerateArray())
        {
            any = true;
            var name = Str(s, "name");
            var active = s.TryGetProperty("activeVersion", out var a) && a.ValueKind == JsonValueKind.Number ? "v" + a.GetInt32() : "none";
            list.Children.Add(Row(active == "none" ? Tone.Off : Tone.Ok, name, $"{Str(s, "description")}  ·  active {active}", null,
                open: () => { _openSkill = name; _ = LoadJarvisPaneAsync("skills"); }, bold: _openSkill == name));
        }
        if (!any) list.Children.Add(EmptyRow("No skills yet. A finished Job can become one from the web console."));
        Rows.Children.Add((UIElement)list.Parent);
    }

    // ---------- activity ----------

    private void RenderActivityPane()
    {
        SetHeader("Activity", "Every decision and action Jarvis took, newest first.");
        PaneNote();
        if (_activity is null) { Rows.Children.Add(EmptyRow("Loading...")); return; }
        var list = Card();
        var any = false;
        foreach (var a in _activity.Value.EnumerateArray())
        {
            any = true;
            var ev = Str(a, "event");
            var tone = ev.Contains("denied") || ev.Contains("failed") || ev.Contains("rejected") ? Tone.Bad : ev.Contains("needs_approval") ? Tone.Warn : Tone.Ok;
            var tool = Str(a, "toolId");
            list.Children.Add(Row(tone, Cap(ev), (tool.Length > 0 ? tool + "  ·  " : "") + When(Str(a, "createdAt")), null));
        }
        if (!any) list.Children.Add(EmptyRow("Nothing yet."));
        Rows.Children.Add((UIElement)list.Parent);
    }
}
