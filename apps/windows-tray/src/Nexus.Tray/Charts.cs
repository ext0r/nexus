using System.Globalization;
using System.Windows;
using System.Windows.Media;

namespace Nexus.Tray;

/// <summary>Chart colours and the diagonal hatch, shared by the Home charts.</summary>
internal static class ChartPaint
{
    public static readonly Color Violet = Color.FromRgb(0xA8, 0x7B, 0xFA);
    public static readonly Color VioletDeep = Color.FromRgb(0x8F, 0x7B, 0xFE);
    public static readonly Color Magenta = Color.FromRgb(0xD6, 0x3E, 0x8A);
    public static readonly Color Pink = Color.FromRgb(0xE8, 0x6B, 0xD8);
    public static readonly Brush Axis = Frozen(new SolidColorBrush(Color.FromRgb(0x91, 0x8D, 0x99)));

    public static readonly Brush VioletFill = Frozen(new LinearGradientBrush(Color.FromRgb(0xB8, 0x86, 0xFA), VioletDeep, 90));
    public static readonly Brush MagentaFill = Frozen(new LinearGradientBrush(Magenta, Color.FromRgb(0xB8, 0x1E, 0x6E), 90));
    public static readonly Brush Lilac = Frozen(new LinearGradientBrush(Color.FromRgb(0xC8, 0x9B, 0xF5), Color.FromRgb(0xEE, 0xE6, 0xFB), 90));
    public static readonly Brush Wave = Frozen(new LinearGradientBrush(Pink, Violet, 90));

    /// <summary>Thin diagonal lines, the reference's "remainder" texture.</summary>
    public static Brush Hatch(Color line)
    {
        var pen = new Pen(new SolidColorBrush(line), 1.1);
        var g = new GeometryGroup();
        g.Children.Add(new LineGeometry(new Point(0, 6), new Point(6, 0)));
        g.Children.Add(new LineGeometry(new Point(-1, 1), new Point(1, -1)));
        g.Children.Add(new LineGeometry(new Point(5, 7), new Point(7, 5)));
        return Frozen(new DrawingBrush(new GeometryDrawing(null, pen, g))
        {
            TileMode = TileMode.Tile,
            Viewport = new Rect(0, 0, 6, 6),
            ViewportUnits = BrushMappingMode.Absolute,
            Viewbox = new Rect(0, 0, 6, 6),
            ViewboxUnits = BrushMappingMode.Absolute
        });
    }

    public static readonly Brush HatchMint = Hatch(Color.FromRgb(0x9F, 0xB8, 0xB0));
    public static readonly Brush HatchGrey = Hatch(Color.FromRgb(0x6E, 0x6B, 0x76));

    public static T Frozen<T>(T f) where T : Freezable { f.Freeze(); return f; }

    public static FormattedText Text(Visual v, string s, double size, Brush brush) =>
        new(s, CultureInfo.CurrentCulture, FlowDirection.LeftToRight, new Typeface("Segoe UI"), size, brush, VisualTreeHelper.GetDpi(v).PixelsPerDip);
}

/// <summary>A ring of segments; a null brush index draws the hatch.</summary>
internal sealed class DonutChart : FrameworkElement
{
    public IReadOnlyList<(double Value, Brush Fill)> Segments { get; init; } = [];
    public double Thickness { get; init; } = 34;

    protected override void OnRender(DrawingContext dc)
    {
        var size = Math.Min(ActualWidth, ActualHeight);
        if (size < 20) return;
        var c = new Point(ActualWidth / 2, ActualHeight / 2);
        var outer = size / 2;
        var inner = Math.Max(4, outer - Math.Min(Thickness, size / 4));
        var total = Segments.Sum(s => s.Value);
        if (total <= 0) { Ring(dc, c, outer, inner, 0, 359.99, ChartPaint.HatchGrey); return; }

        var gap = Segments.Count(s => s.Value > 0) > 1 ? 4.0 : 0;
        var angle = 120.0; // the first segment starts at the lower left, as in the reference
        foreach (var (value, fill) in Segments)
        {
            if (value <= 0) continue;
            var sweep = 360 * value / total;
            Ring(dc, c, outer, inner, angle + gap / 2, Math.Max(0.5, sweep - gap), fill);
            angle += sweep;
        }
    }

    private static void Ring(DrawingContext dc, Point c, double r1, double r0, double start, double sweep, Brush fill)
    {
        static Point At(Point c, double r, double deg) => new(c.X + r * Math.Cos(deg * Math.PI / 180), c.Y + r * Math.Sin(deg * Math.PI / 180));
        var end = start + Math.Min(sweep, 359.99);
        var large = end - start > 180;
        var g = new StreamGeometry();
        using (var ctx = g.Open())
        {
            ctx.BeginFigure(At(c, r1, start), true, true);
            ctx.ArcTo(At(c, r1, end), new Size(r1, r1), 0, large, SweepDirection.Clockwise, true, false);
            ctx.LineTo(At(c, r0, end), true, false);
            ctx.ArcTo(At(c, r0, start), new Size(r0, r0), 0, large, SweepDirection.Counterclockwise, true, false);
        }
        g.Freeze();
        dc.DrawGeometry(fill, null, g);
    }
}

/// <summary>Dense vertical bars (CPU per bucket) with a smooth line over them (GPU); null buckets are gaps.</summary>
internal sealed class WaveChart : FrameworkElement
{
    public IReadOnlyList<double?> Bars { get; init; } = [];
    public IReadOnlyList<double?> Line { get; init; } = [];

    protected override void OnRender(DrawingContext dc)
    {
        if (Bars.Count == 0 || ActualWidth < 20) return;
        var mid = ActualHeight / 2;
        var step = ActualWidth / Bars.Count;
        var pen = new Pen(ChartPaint.Wave, Math.Clamp(step * 0.45, 1.2, 3));
        for (var i = 0; i < Bars.Count; i++)
        {
            if (Bars[i] is not { } v) continue;
            var h = ActualHeight * (0.22 + 0.78 * Math.Clamp(v, 0, 100) / 100) / 2;
            var x = step * (i + 0.5);
            dc.DrawLine(pen, new Point(x, mid - h), new Point(x, mid + h));
        }

        // the line breaks at offline gaps; each run is smoothed (Catmull-Rom as Bezier)
        var line = new Pen(new SolidColorBrush(Color.FromArgb(0xC8, 0xEE, 0xE8, 0xF4)), 1.3);
        var run = new List<Point>();
        void Flush()
        {
            if (run.Count >= 2)
            {
                var g = new StreamGeometry();
                using (var ctx = g.Open())
                {
                    ctx.BeginFigure(run[0], false, false);
                    for (var i = 0; i < run.Count - 1; i++)
                    {
                        var p0 = run[Math.Max(0, i - 1)]; var p1 = run[i]; var p2 = run[i + 1]; var p3 = run[Math.Min(run.Count - 1, i + 2)];
                        ctx.BezierTo(new Point(p1.X + (p2.X - p0.X) / 6, p1.Y + (p2.Y - p0.Y) / 6),
                                     new Point(p2.X - (p3.X - p1.X) / 6, p2.Y - (p3.Y - p1.Y) / 6), p2, true, false);
                    }
                }
                dc.DrawGeometry(null, line, g);
            }
            run.Clear();
        }
        var lstep = Line.Count == 0 ? 0 : ActualWidth / Line.Count;
        for (var i = 0; i < Line.Count; i++)
        {
            if (Line[i] is { } v) run.Add(new Point(lstep * (i + 0.5), ActualHeight * (1 - Math.Clamp(v, 0, 100) / 100)));
            else Flush();
        }
        Flush();
    }
}

/// <summary>Bars of solid (Value) plus hatched (Rest) on top, with a y axis and day labels.</summary>
internal sealed class StackBarChart : FrameworkElement
{
    public IReadOnlyList<(string Label, int Value, int Read)> Bars { get; init; } = [];

    protected override void OnRender(DrawingContext dc)
    {
        if (Bars.Count == 0 || ActualWidth < 60) return;
        var max = Math.Max(4, Bars.Max(b => b.Value + b.Read));
        var top = (int)Math.Ceiling(max / 4.0) * 4; // four even steps on the axis
        const double axisW = 30, labelH = 26;
        var plotH = ActualHeight - labelH - 8;
        for (var i = 0; i <= 4; i++)
        {
            var t = ChartPaint.Text(this, (top * i / 4).ToString(CultureInfo.CurrentCulture), 11, ChartPaint.Axis);
            dc.DrawText(t, new Point(axisW - 8 - t.Width, 8 + plotH * (1 - i / 4.0) - t.Height / 2));
        }

        var slot = (ActualWidth - axisW) / Bars.Count;
        var w = Math.Min(64, slot * 0.78);
        var tallest = Bars.Select((b, i) => (b.Value + b.Read, i)).Max().i;
        var edge = new Pen(new SolidColorBrush(ChartPaint.Violet), 1.5);
        for (var i = 0; i < Bars.Count; i++)
        {
            var (label, value, rest) = Bars[i];
            var x = axisW + slot * i + (slot - w) / 2;
            var solidH = plotH * value / top;
            var restH = plotH * rest / top;
            var baseY = 8 + plotH;
            if (restH > 0)
            {
                var r = new Rect(x, baseY - solidH - restH, w, restH);
                dc.DrawRoundedRectangle(ChartPaint.HatchGrey, null, r, 3, 3);
                dc.DrawLine(edge, r.TopLeft, r.TopRight);
            }
            if (solidH > 0)
                dc.DrawRoundedRectangle(i == tallest ? ChartPaint.Lilac : ChartPaint.VioletFill, null, new Rect(x, baseY - solidH, w, solidH), 3, 3);
            var t = ChartPaint.Text(this, label, 12, ChartPaint.Axis);
            dc.DrawText(t, new Point(x + w / 2 - t.Width / 2, baseY + 10));
        }
    }
}
