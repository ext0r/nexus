using System.Diagnostics;
using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace Nexus.Tray;

/// <summary>
/// Shows an email's HTML the way the sender laid it out. The server already strips scripts; here page
/// JavaScript is also off at the engine level, nothing navigates inside the app, and links open in the browser.
/// </summary>
public static class MailRenderer
{
    private static Task<CoreWebView2Environment>? _environment;

    // the default data folder sits next to the exe (the Downloads folder after publish)
    private static Task<CoreWebView2Environment> Environment() => _environment ??= CoreWebView2Environment.CreateAsync(null,
        System.IO.Path.Combine(System.Environment.GetFolderPath(System.Environment.SpecialFolder.LocalApplicationData), "Nexus", "WebView2"));

    /// <summary>NavigateToString takes at most 2 MB; larger mail falls back to its text body.</summary>
    public static bool CanRender(string html) => html.Length < 1_500_000;

    internal static string Document(string html) =>
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\">" +
        "<meta http-equiv=\"Content-Security-Policy\" content=\"script-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'\">" +
        "<base target=\"_blank\">" +
        // most HTML mail is designed for a white page, so it gets one
        "<style>html{overflow-y:hidden}body{margin:0;padding:16px 18px;background:#fff;color:#1d1b20;" +
        "font:14px/1.5 'Segoe UI',sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}a{color:#5b3fd6}</style>" +
        "</head><body>" + html + "</body></html>";

    /// <summary>A web view sized by its content; <paramref name="measured"/> gets the full content height after each layout.</summary>
    public static FrameworkElement Create(string html, Action<double> measured, Func<ScrollViewer?> outerScroll)
    {
        var view = new WebView2CompositionControl { Height = 120, DefaultBackgroundColor = System.Drawing.Color.White, Focusable = true };
        var loaded = false;
        double lastWidth = 0;

        async Task MeasureAsync()
        {
            if (view.CoreWebView2 is null) return;
            try
            {
                var raw = await view.CoreWebView2.ExecuteScriptAsync("Math.ceil(document.documentElement.scrollHeight)");
                if (double.TryParse(raw, NumberStyles.Float, CultureInfo.InvariantCulture, out var h) && h > 0) measured(h);
            }
            catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException) { }
        }

        view.Loaded += async (_, _) =>
        {
            if (loaded) return;
            loaded = true;
            try
            {
                await view.EnsureCoreWebView2Async(await Environment());
            }
            catch (Exception ex) when (ex is WebView2RuntimeNotFoundException or System.Runtime.InteropServices.COMException or InvalidOperationException)
            {
                return; // no runtime: the card keeps its text body
            }
            var core = view.CoreWebView2;
            var s = core.Settings;
            s.IsScriptEnabled = false;
            s.AreDevToolsEnabled = false;
            s.IsWebMessageEnabled = false;
            s.AreHostObjectsAllowed = false;
            s.IsStatusBarEnabled = false;
            s.IsZoomControlEnabled = false;
            s.IsPasswordAutosaveEnabled = false;
            s.IsGeneralAutofillEnabled = false;
            s.AreBrowserAcceleratorKeysEnabled = false;

            // only our own document loads inside; a link leaves for the browser, and only when clicked
            // (a meta refresh or redirect in the mail must not open anything on its own)
            core.NavigationStarting += (_, e) =>
            {
                if (e.Uri.StartsWith("data:", StringComparison.OrdinalIgnoreCase) || e.Uri.StartsWith("about:", StringComparison.OrdinalIgnoreCase)) return;
                e.Cancel = true;
                if (e.IsUserInitiated) OpenExternal(e.Uri);
            };
            core.NewWindowRequested += (_, e) => { e.Handled = true; if (e.IsUserInitiated) OpenExternal(e.Uri); };
            core.NavigationCompleted += async (_, _) => await MeasureAsync();
            core.NavigateToString(Document(html));
        };

        // wider or narrower text reflows, so measure again
        view.SizeChanged += async (_, e) =>
        {
            if (Math.Abs(e.NewSize.Width - lastWidth) < 1) return;
            lastWidth = e.NewSize.Width;
            await MeasureAsync();
        };

        // the page is sized to fit, so the wheel belongs to the reader around it
        view.PreviewMouseWheel += (_, e) =>
        {
            if (outerScroll() is not { } sv) return;
            sv.ScrollToVerticalOffset(sv.VerticalOffset - e.Delta);
            e.Handled = true;
        };
        return view;
    }

    internal static bool IsSafeExternal(string uri) =>
        Uri.TryCreate(uri, UriKind.Absolute, out var u) && u.Scheme is "http" or "https" or "mailto";

    private static void OpenExternal(string uri)
    {
        if (IsSafeExternal(uri)) Process.Start(new ProcessStartInfo(uri) { UseShellExecute = true });
    }
}
