using System.Windows;
using Forms = System.Windows.Forms;

namespace Nexus.Tray;

/// <summary>The notification-area icon: open, refresh, sign out, and the only real Quit.</summary>
public sealed class TrayIcon : IDisposable
{
    private readonly Forms.NotifyIcon _icon;
    private bool _hintShown;

    public TrayIcon(Action open, Action refresh, Action signOut, Action quit)
    {
        var iconStream = Application.GetResourceStream(new Uri("pack://application:,,,/Assets/nexus.ico"))!.Stream;
        var menu = new Forms.ContextMenuStrip();
        menu.Items.Add("Open Nexus", null, (_, _) => open());
        menu.Items.Add("Refresh now", null, (_, _) => refresh());
        menu.Items.Add("Sign out", null, (_, _) => signOut());
        menu.Items.Add(new Forms.ToolStripSeparator());
        menu.Items.Add("Quit Nexus", null, (_, _) => quit());

        _icon = new Forms.NotifyIcon
        {
            Icon = new System.Drawing.Icon(iconStream),
            Text = "Nexus",
            ContextMenuStrip = menu,
            Visible = true
        };
        _icon.DoubleClick += (_, _) => open();
        _icon.BalloonTipClicked += (_, _) => open();
    }

    public void Notify(string title, string message) =>
        _icon.ShowBalloonTip(5000, title, message, Forms.ToolTipIcon.None);

    public void ShowHiddenHintOnce()
    {
        if (_hintShown) return;
        _hintShown = true;
        Notify("Nexus is still running", "It keeps tracking packages and mail here. Right-click the icon and choose Quit to exit.");
    }

    public void Dispose()
    {
        _icon.Visible = false;
        _icon.Dispose();
    }
}
