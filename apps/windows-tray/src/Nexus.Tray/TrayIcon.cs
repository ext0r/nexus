using System.Windows;
using Forms = System.Windows.Forms;

namespace Nexus.Tray;

/// <summary>The notification-area icon: open, refresh, sign out, and the only real Quit.</summary>
public sealed class TrayIcon : IDisposable
{
    private readonly Forms.NotifyIcon _icon;
    private bool _hintShown;

    public TrayIcon(Action open, Action refresh, Action signOut, Action quit, Action emergencyStop)
    {
        var iconStream = Application.GetResourceStream(new Uri("pack://application:,,,/Assets/nexus.ico"))!.Stream;
        // the tray menu matches the in-app popovers: #1E1E24, light text, a soft highlight row
        var menu = new Forms.ContextMenuStrip
        {
            Renderer = new Forms.ToolStripProfessionalRenderer(new DarkMenuColors()) { RoundedEdges = true },
            BackColor = System.Drawing.Color.FromArgb(0x1E, 0x1E, 0x24),
            ForeColor = System.Drawing.Color.FromArgb(0xF4, 0xF4, 0xF6),
            ShowImageMargin = false,
            Font = new System.Drawing.Font("Segoe UI", 9.5f)
        };
        menu.Items.Add("Open Nexus", null, (_, _) => open());
        menu.Items.Add("Refresh now", null, (_, _) => refresh());
        menu.Items.Add("Sign out", null, (_, _) => signOut());
        menu.Items.Add(new Forms.ToolStripSeparator());
        menu.Items.Add("Emergency stop Jarvis (Ctrl+Alt+End)", null, (_, _) => emergencyStop());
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

/// <summary>Colours for the WinForms tray menu, the one menu WPF does not draw.</summary>
internal sealed class DarkMenuColors : Forms.ProfessionalColorTable
{
    private static readonly System.Drawing.Color Bg = System.Drawing.Color.FromArgb(0x1E, 0x1E, 0x24);
    private static readonly System.Drawing.Color Hover = System.Drawing.Color.FromArgb(0x2A, 0x2A, 0x31);
    private static readonly System.Drawing.Color Line = System.Drawing.Color.FromArgb(0x33, 0x33, 0x3A);
    public override System.Drawing.Color ToolStripDropDownBackground => Bg;
    public override System.Drawing.Color MenuBorder => Line;
    public override System.Drawing.Color MenuItemBorder => Hover;
    public override System.Drawing.Color MenuItemSelected => Hover;
    public override System.Drawing.Color MenuItemSelectedGradientBegin => Hover;
    public override System.Drawing.Color MenuItemSelectedGradientEnd => Hover;
    public override System.Drawing.Color SeparatorDark => Line;
    public override System.Drawing.Color SeparatorLight => Bg;
    public override System.Drawing.Color ImageMarginGradientBegin => Bg;
    public override System.Drawing.Color ImageMarginGradientMiddle => Bg;
    public override System.Drawing.Color ImageMarginGradientEnd => Bg;
}
