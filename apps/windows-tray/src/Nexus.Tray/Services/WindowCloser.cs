using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

namespace Nexus.Tray.Services;

/// <summary>
/// Closes app windows that have no process of their own, like a Brave/Chrome web app ("Spotify" runs inside
/// brave.exe). Windows are matched by their taskbar app ID (the Start-menu app's ID) or by their title, and asked
/// to close (WM_CLOSE), the same as clicking X, so the app can still save.
/// </summary>
internal static class WindowCloser
{
    internal sealed record Window(IntPtr Handle, string Title, string AppId, int ProcessId, string Process = "");

    // a browser's own window holds every tab: it is closed only by an exact app ID (a web app), never by title
    private static readonly HashSet<string> Browsers = new(StringComparer.OrdinalIgnoreCase) { "brave", "chrome", "msedge", "firefox", "opera", "vivaldi" };

    public static IReadOnlyList<Window> TopLevelWindows()
    {
        var list = new List<Window>();
        EnumWindows((h, _) =>
        {
            if (!IsWindowVisible(h)) return true;
            var sb = new StringBuilder(512);
            GetWindowText(h, sb, sb.Capacity);
            if (sb.Length == 0) return true;
            GetWindowThreadProcessId(h, out var pid);
            string process;
            try { using var p = System.Diagnostics.Process.GetProcessById((int)pid); process = p.ProcessName; }
            catch (ArgumentException) { process = ""; }
            list.Add(new Window(h, sb.ToString(), AppIdOf(h), (int)pid, process));
            return true;
        }, IntPtr.Zero);
        return list;
    }

    /// <summary>The windows that belong to the app called <paramref name="name"/>.</summary>
    internal static IReadOnlyList<Window> Matching(string name, IReadOnlyList<Window> windows, IEnumerable<string> appIds)
    {
        var ids = appIds.Where(i => i.Length > 0).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var own = Environment.ProcessId;
        var byId = windows.Where(w => w.ProcessId != own && ids.Contains(w.AppId)).ToList();
        if (byId.Count > 0) return byId;
        // no app ID match: a window whose title names the app ("Spotify - Web Player")
        return windows.Where(w => w.ProcessId != own && !Browsers.Contains(w.Process)
                                  && w.Title.Contains(name, StringComparison.OrdinalIgnoreCase)).ToList();
    }

    public static (bool Ok, string Message) Close(string name, IEnumerable<string> appIds)
    {
        var hits = Matching(name, TopLevelWindows(), appIds);
        foreach (var w in hits) PostMessage(w.Handle, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
        return hits.Count > 0
            ? (true, $"Closed {name}.")
            : (false, $"No open app or window called {name}.");
    }

    private static string AppIdOf(IntPtr hwnd)
    {
        var iid = typeof(IPropertyStore).GUID;
        if (SHGetPropertyStoreForWindow(hwnd, ref iid, out var store) != 0 || store is null) return "";
        try
        {
            var key = new PropertyKey { FmtId = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), Pid = 5 }; // PKEY_AppUserModel_ID
            if (store.GetValue(ref key, out var v) != 0) return "";
            try { return v.Vt == 31 /* VT_LPWSTR */ ? Marshal.PtrToStringUni(v.Ptr) ?? "" : ""; }
            finally { PropVariantClear(ref v); }
        }
        catch (COMException) { return ""; }
        finally { Marshal.ReleaseComObject(store); }
    }

    private const uint WM_CLOSE = 0x0010;

    [StructLayout(LayoutKind.Sequential)]
    private struct PropertyKey { public Guid FmtId; public uint Pid; }

    [StructLayout(LayoutKind.Sequential)]
    private struct PropVariant { public ushort Vt; public ushort R1, R2, R3; public IntPtr Ptr; public IntPtr Ptr2; }

    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPropertyStore
    {
        [PreserveSig] int GetCount(out uint count);
        [PreserveSig] int GetAt(uint index, out PropertyKey key);
        [PreserveSig] int GetValue(ref PropertyKey key, out PropVariant value);
        [PreserveSig] int SetValue(ref PropertyKey key, ref PropVariant value);
        [PreserveSig] int Commit();
    }

    private delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc proc, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);
    [DllImport("shell32.dll")] private static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore? store);
    [DllImport("ole32.dll")] private static extern int PropVariantClear(ref PropVariant pv);
}
