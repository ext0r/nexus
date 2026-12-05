using System.Windows;
using System.Windows.Media;
using System.Windows.Shapes;

namespace Nexus.Tray;

/// <summary>
/// One Lucide outline icon. The 24-unit path is scaled in the geometry, not the visual, so the stroke stays
/// 1.5 px at every size. Icon="star:fill" also fills the shape (a set star).
/// </summary>
public sealed class LucideIcon : Shape
{
    private static readonly Dictionary<string, Geometry> Parsed = new();

    public static readonly DependencyProperty IconProperty = DependencyProperty.Register(nameof(Icon), typeof(string), typeof(LucideIcon),
        new FrameworkPropertyMetadata("", FrameworkPropertyMetadataOptions.AffectsMeasure | FrameworkPropertyMetadataOptions.AffectsRender, (d, _) => ((LucideIcon)d).Repaint()));
    public static readonly DependencyProperty SizeProperty = DependencyProperty.Register(nameof(Size), typeof(double), typeof(LucideIcon),
        new FrameworkPropertyMetadata(16.0, FrameworkPropertyMetadataOptions.AffectsMeasure | FrameworkPropertyMetadataOptions.AffectsRender));
    // inherits the surrounding text colour (button, menu row) unless set, so icons track hover and active states
    public static readonly DependencyProperty ForegroundProperty = System.Windows.Documents.TextElement.ForegroundProperty.AddOwner(typeof(LucideIcon),
        new FrameworkPropertyMetadata(SystemColors.ControlTextBrush, FrameworkPropertyMetadataOptions.Inherits, (d, _) => ((LucideIcon)d).Repaint()));

    public string Icon { get => (string)GetValue(IconProperty); set => SetValue(IconProperty, value); }
    public double Size { get => (double)GetValue(SizeProperty); set => SetValue(SizeProperty, value); }
    public Brush? Foreground { get => (Brush?)GetValue(ForegroundProperty); set => SetValue(ForegroundProperty, value); }

    public LucideIcon()
    {
        StrokeThickness = 1.5;
        StrokeStartLineCap = StrokeEndLineCap = PenLineCap.Round;
        StrokeLineJoin = PenLineJoin.Round;
        SnapsToDevicePixels = false;
        Repaint();
        VerticalAlignment = VerticalAlignment.Center;
        Focusable = false;
    }

    private void Repaint()
    {
        Stroke = Foreground;
        Fill = Icon.EndsWith(":fill", StringComparison.Ordinal) ? Foreground : null;
    }

    internal static Geometry Path(string icon)
    {
        var name = icon.Split(':')[0];
        if (Parsed.TryGetValue(name, out var g)) return g;
        g = LucidePaths.All.TryGetValue(name, out var d) ? Geometry.Parse(d) : Geometry.Empty;
        g.Freeze();
        return Parsed[name] = g;
    }

    protected override Geometry DefiningGeometry
    {
        get
        {
            var g = Path(Icon ?? "").Clone();
            g.Transform = new ScaleTransform(Size / 24, Size / 24);
            return g;
        }
    }

    // the base passes build the geometry Shape renders; the box is always Size square whatever the stroke bounds are
    protected override Size MeasureOverride(Size constraint) { base.MeasureOverride(constraint); return new(Size, Size); }
    protected override Size ArrangeOverride(Size finalSize) { base.ArrangeOverride(finalSize); return new(Size, Size); }
}
