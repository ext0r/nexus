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

    /// <summary>The donut's largest slice: magenta into lavender along the arc.</summary>
    public static readonly Brush PrimaryArc = Frozen(new LinearGradientBrush(Color.FromRgb(0xD9, 0x46, 0xEF), Color.FromRgb(0xC4, 0xB5, 0xFD), 45));
    /// <summary>Mail bars: lilac at the top running into violet at the base.</summary>
    public static readonly Brush BarFill = Frozen(new LinearGradientBrush(Color.FromRgb(0xC4, 0xB5, 0xFD), Color.FromRgb(0x7C, 0x5C, 0xE6), 90));
    public static readonly Brush BarPeak = Frozen(new LinearGradientBrush(Color.FromRgb(0xE9, 0xD5, 0xFF), Color.FromRgb(0xA7, 0x8B, 0xFA), 90));
    public static readonly Pen Grid = Frozen(new Pen(new SolidColorBrush(Color.FromArgb(0x0F, 0xFF, 0xFF, 0xFF)), 1));

    /// <summary>Thin diagonal lines, the reference's "remainder" texture.</summary>
    public static Brush Hatch(Color line)
    {
        var pen = new Pen(new SolidColorBrush(line), 0.8);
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
    public static readonly Brush HatchSoft = Hatch(Color.FromArgb(0x8C, 0xC4, 0xB5, 0xFD));

    public static T Frozen<T>(T f) where T : Freezable { f.Freeze(); return f; }

    public static FormattedText Text(Visual v, string s, double size, Brush brush) =>
        new(s, CultureInfo.CurrentCulture, FlowDirection.LeftToRight, new Typeface((FontFamily)Application.Current.FindResource("Sans"), FontStyles.Normal, FontWeights.Normal, FontStretches.Normal), size, brush, VisualTreeHelper.GetDpi(v).PixelsPerDip);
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
        // fine bars that fade out toward their tips: full colour at the centre line, nearly clear at the edges
        var fade = new LinearGradientBrush { StartPoint = new Point(0, 0), EndPoint = new Point(0, ActualHeight), MappingMode = BrushMappingMode.Absolute };
        fade.GradientStops.Add(new GradientStop(Color.FromArgb(0x10, 0xA8, 0x55, 0xF7), 0));
        fade.GradientStops.Add(new GradientStop(Color.FromArgb(0xFF, 0xB9, 0x8C, 0xFA), 0.42));
        fade.GradientStops.Add(new GradientStop(Color.FromArgb(0xFF, 0xE8, 0x6B, 0xD8), 0.5));
        fade.GradientStops.Add(new GradientStop(Color.FromArgb(0xFF, 0xB9, 0x8C, 0xFA), 0.58));
        fade.GradientStops.Add(new GradientStop(Color.FromArgb(0x10, 0xA8, 0x55, 0xF7), 1));
        var pen = new Pen(fade, Math.Clamp(step * 0.32, 1, 2)) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round };
        // slots with no sample (PC offline or not yet reporting) get a faint stub, so the hour always spans the card
        var stub = new Pen(new SolidColorBrush(Color.FromArgb(0x24, 0xF4, 0xF4, 0xF6)), pen.Thickness) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round };
        for (var i = 0; i < Bars.Count; i++)
        {
            if (Bars[i] is not { } v)
            {
                var x0 = step * (i + 0.5);
                dc.DrawLine(stub, new Point(x0, mid - 3), new Point(x0, mid + 3));
                continue;
            }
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

        for (var i = 0; i <= 4; i++)
        {
            var y = Math.Round(8 + plotH * (1 - i / 4.0)) + 0.5;
            dc.DrawLine(ChartPaint.Grid, new Point(axisW, y), new Point(ActualWidth, y));
        }

        var slot = (ActualWidth - axisW) / Bars.Count;
        var w = Math.Min(56, slot * 0.62);
        var tallest = Bars.Select((b, i) => (b.Value + b.Read, i)).Max().i;
        var edge = new Pen(new SolidColorBrush(Color.FromArgb(0xB0, 0xC4, 0xB5, 0xFD)), 1);
        for (var i = 0; i < Bars.Count; i++)
        {
            var (label, value, rest) = Bars[i];
            var x = axisW + slot * i + (slot - w) / 2;
            var solidH = plotH * value / top;
            var restH = plotH * rest / top;
            var baseY = 8 + plotH;
            // one bar: unread solid at the base, read hatched above it, rounded only at the very top
            if (solidH > 0)
                dc.DrawGeometry(i == tallest ? ChartPaint.BarPeak : ChartPaint.BarFill, null, TopRounded(new Rect(x, baseY - solidH, w, solidH), restH > 0 ? 0 : 6));
            if (restH > 0)
            {
                var r = new Rect(x, baseY - solidH - restH, w, restH);
                var g = TopRounded(r, 6);
                dc.DrawGeometry(ChartPaint.HatchSoft, edge, g);
            }
            var t = ChartPaint.Text(this, label, 12, ChartPaint.Axis);
            dc.DrawText(t, new Point(x + w / 2 - t.Width / 2, baseY + 10));
        }
    }

    /// <summary>A bar with its two top corners rounded and a square base.</summary>
    internal static Geometry TopRounded(Rect r, double radius)
    {
        radius = Math.Min(radius, Math.Min(r.Width / 2, r.Height));
        var g = new StreamGeometry();
        using (var ctx = g.Open())
        {
            ctx.BeginFigure(new Point(r.Left, r.Bottom), true, true);
            ctx.LineTo(new Point(r.Left, r.Top + radius), true, false);
            if (radius > 0) ctx.ArcTo(new Point(r.Left + radius, r.Top), new Size(radius, radius), 0, false, SweepDirection.Clockwise, true, false);
            ctx.LineTo(new Point(r.Right - radius, r.Top), true, false);
            if (radius > 0) ctx.ArcTo(new Point(r.Right, r.Top + radius), new Size(radius, radius), 0, false, SweepDirection.Clockwise, true, false);
            ctx.LineTo(new Point(r.Right, r.Bottom), true, false);
        }
        g.Freeze();
        return g;
    }
}
