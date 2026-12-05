using System.IO;
using System.Windows;
using System.Windows.Media;

namespace Nexus.Tray;

/// <summary>
/// Accent presets. Every preset's button colour carries white text at 4.5:1 or better
/// (violet #7A5CE6 4.67, emerald #047857 5.48, amber #B45309 5.02, ice blue #0369A1 5.93).
/// The choice is per machine, kept next to the session file.
/// </summary>
public static class Accents
{
    public sealed record Preset(string Name, Color Accent, Color Text, Color Strong, Color StrongEnd, Color Glow);

    public static readonly Preset[] All =
    [
        new("Violet", C(0x8F7BFE), C(0xA99BFF), C(0x7A5CE6), C(0x5F40CF), C(0xA855F7)),
        new("Emerald", C(0x34D399), C(0x6EE7B7), C(0x047857), C(0x065F46), C(0x10B981)),
        new("Amber", C(0xF59E0B), C(0xFCD34D), C(0xB45309), C(0x92400E), C(0xF59E0B)),
        new("Ice Blue", C(0x38BDF8), C(0x7DD3FC), C(0x0369A1), C(0x075985), C(0x0EA5E9)),
    ];

    private static string FilePath => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Nexus", "accent.txt");

    public static string Current { get; private set; } = "Violet";

    public static void LoadSaved()
    {
        try { Apply(File.Exists(FilePath) ? File.ReadAllText(FilePath).Trim() : "Violet", save: false); }
        catch (IOException) { Apply("Violet", save: false); }
    }

    /// <summary>Replaces the accent resources; everything bound with DynamicResource repaints at once.</summary>
    public static void Apply(string name, bool save = true)
    {
        var p = All.FirstOrDefault(x => x.Name == name) ?? All[0];
        var r = Application.Current.Resources;
        r["Accent"] = Frozen(new SolidColorBrush(p.Accent));
        r["AccentText"] = Frozen(new SolidColorBrush(p.Text));
        r["AccentSoft"] = Frozen(new SolidColorBrush(Color.FromArgb(0x26, p.Accent.R, p.Accent.G, p.Accent.B)));
        r["AccentStrong"] = Frozen(new SolidColorBrush(p.Strong));
        r["GlowColor"] = p.Glow;
        r["PrimaryFill"] = Frozen(new LinearGradientBrush(Color.FromArgb(0xF2, p.Strong.R, p.Strong.G, p.Strong.B), Color.FromArgb(0xF2, p.StrongEnd.R, p.StrongEnd.G, p.StrongEnd.B), new Point(0, 0), new Point(1, 1)));
        var glow = new RadialGradientBrush { Center = new Point(0.5, 0), GradientOrigin = new Point(0.5, 0), RadiusX = 0.7, RadiusY = 0.55 };
        glow.GradientStops.Add(new GradientStop(Color.FromArgb(0x14, p.Glow.R, p.Glow.G, p.Glow.B), 0));
        glow.GradientStops.Add(new GradientStop(Color.FromArgb(0, p.Glow.R, p.Glow.G, p.Glow.B), 1));
        r["AmbientGlow"] = Frozen(glow);
        Current = p.Name;
        if (!save) return;
        try { Directory.CreateDirectory(Path.GetDirectoryName(FilePath)!); File.WriteAllText(FilePath, p.Name); }
        catch (IOException) { } // the colour still applies for this run
    }

    private static Color C(int rgb) => Color.FromRgb((byte)(rgb >> 16), (byte)(rgb >> 8), (byte)rgb);
    private static T Frozen<T>(T f) where T : Freezable { f.Freeze(); return f; }
}
