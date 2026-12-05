using System.Globalization;
using System.Windows;
using System.Windows.Markup;
using System.Windows.Media;

namespace Nexus.Tray;

/// <summary>
/// A single line of display text with letter-spacing, which TextBlock cannot do: each glyph's advance is
/// shortened by <see cref="Tracking"/> em (the greeting uses -0.02em at weight 500).
/// </summary>
public sealed class TrackedText : FrameworkElement
{
    public static readonly DependencyProperty TextProperty = DependencyProperty.Register(nameof(Text), typeof(string), typeof(TrackedText),
        new FrameworkPropertyMetadata("", FrameworkPropertyMetadataOptions.AffectsMeasure | FrameworkPropertyMetadataOptions.AffectsRender,
            (d, e) => System.Windows.Automation.AutomationProperties.SetName(d, (string)e.NewValue)));

    // screen readers and UI Automation read it as text, like the TextBlock it replaces
    protected override System.Windows.Automation.Peers.AutomationPeer OnCreateAutomationPeer() => new Peer(this);

    private sealed class Peer(TrackedText owner) : System.Windows.Automation.Peers.FrameworkElementAutomationPeer(owner)
    {
        protected override System.Windows.Automation.Peers.AutomationControlType GetAutomationControlTypeCore() => System.Windows.Automation.Peers.AutomationControlType.Text;
        protected override string GetNameCore() => owner.Text;
        protected override bool IsControlElementCore() => true;
    }
    public static readonly DependencyProperty FontSizeProperty = DependencyProperty.Register(nameof(FontSize), typeof(double), typeof(TrackedText),
        new FrameworkPropertyMetadata(44.0, FrameworkPropertyMetadataOptions.AffectsMeasure | FrameworkPropertyMetadataOptions.AffectsRender));
    public static readonly DependencyProperty TrackingProperty = DependencyProperty.Register(nameof(Tracking), typeof(double), typeof(TrackedText),
        new FrameworkPropertyMetadata(0.0, FrameworkPropertyMetadataOptions.AffectsMeasure | FrameworkPropertyMetadataOptions.AffectsRender));

    public string Text { get => (string)GetValue(TextProperty); set => SetValue(TextProperty, value); }
    public double FontSize { get => (double)GetValue(FontSizeProperty); set => SetValue(FontSizeProperty, value); }
    public double Tracking { get => (double)GetValue(TrackingProperty); set => SetValue(TrackingProperty, value); }

    private GlyphRun? Run(out double width, out double height)
    {
        width = 0;
        height = FontSize * 1.25;
        var family = (FontFamily)FindResource("Display");
        var face = new Typeface(family, FontStyles.Normal, FontWeights.Medium, FontStretches.Normal);
        if (!face.TryGetGlyphTypeface(out var glyphs) || string.IsNullOrEmpty(Text)) return null;
        var ids = new List<ushort>();
        var advances = new List<double>();
        foreach (var ch in Text)
        {
            var id = glyphs.CharacterToGlyphMap.TryGetValue(ch, out var g) ? g : (ushort)0;
            ids.Add(id);
            var advance = glyphs.AdvanceWidths[id] * FontSize + Tracking * FontSize;
            advances.Add(advance);
            width += advance;
        }
        height = glyphs.Height * FontSize;
        var dpi = VisualTreeHelper.GetDpi(this).PixelsPerDip;
        return new GlyphRun(glyphs, 0, false, FontSize, (float)dpi, ids, new Point(0, glyphs.Baseline * FontSize), advances,
            null, Text.ToCharArray(), null, null, null, XmlLanguage.GetLanguage(CultureInfo.CurrentUICulture.IetfLanguageTag));
    }

    protected override Size MeasureOverride(Size availableSize)
    {
        Run(out var w, out var h);
        return new Size(Math.Ceiling(w), Math.Ceiling(h));
    }

    protected override void OnRender(DrawingContext dc)
    {
        if (Run(out _, out _) is { } run) dc.DrawGlyphRun((Brush)FindResource("Text"), run);
    }
}
