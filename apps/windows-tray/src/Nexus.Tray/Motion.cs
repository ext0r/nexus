using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Animation;

namespace Nexus.Tray;

/// <summary>
/// The web's motion vocabulary, in WPF: rise-in, step slide, error shake, refresh scan.
/// With Windows "Show animations" off (the desktop's reduced-motion setting) nothing moves: arrivals
/// become a short fade instead, so state changes still read. Decoration (the refresh streak, the shake) is dropped.
/// </summary>
public static class Motion
{
    // cubic-bezier(0.16, 1, 0.3, 1) on the web; exponential ease-out is its WPF equivalent
    private static readonly IEasingFunction EaseOut = new ExponentialEase { EasingMode = EasingMode.EaseOut, Exponent = 6 };

    public static bool Enabled => SystemParameters.ClientAreaAnimation;

    /// <summary>Cards (Style "Card") brighten their hairline from 6% to 12% white over 150 ms while hovered.</summary>
    public static void InstallCardHover(Style card)
    {
        void Fade(object sender, byte alpha)
        {
            if (sender is not System.Windows.Controls.Border b || b.Style != card || b.Tag is "alert") return; // an alert edge keeps its colour
            if (b.BorderBrush is not SolidColorBrush { IsFrozen: false } brush) b.BorderBrush = brush = new SolidColorBrush(Color.FromArgb(0x0F, 0xFF, 0xFF, 0xFF));
            brush.BeginAnimation(SolidColorBrush.ColorProperty, new ColorAnimation(Color.FromArgb(alpha, 0xFF, 0xFF, 0xFF), TimeSpan.FromMilliseconds(150)));
        }
        EventManager.RegisterClassHandler(typeof(System.Windows.Controls.Border), UIElement.MouseEnterEvent, new System.Windows.Input.MouseEventHandler((s, _) => Fade(s, 0x1F)));
        EventManager.RegisterClassHandler(typeof(System.Windows.Controls.Border), UIElement.MouseLeaveEvent, new System.Windows.Input.MouseEventHandler((s, _) => Fade(s, 0x0F)));
    }

    /// <summary>The reduced-motion stand-in for any arrival: opacity only.</summary>
    public static void Fade(UIElement element, int delayMs = 0, int durationMs = 200)
    {
        element.Opacity = 1;
        element.BeginAnimation(UIElement.OpacityProperty, OpacityIn(delayMs / 3, durationMs, null));
    }

    /// <summary>Holds at 0 through the delay (a plain BeginTime would show the element first), then rises to 1.</summary>
    private static DoubleAnimationUsingKeyFrames OpacityIn(int delayMs, int durationMs, IEasingFunction? ease)
    {
        var a = new DoubleAnimationUsingKeyFrames { Duration = TimeSpan.FromMilliseconds(delayMs + durationMs), FillBehavior = FillBehavior.Stop };
        a.KeyFrames.Add(new DiscreteDoubleKeyFrame(0, KeyTime.FromTimeSpan(TimeSpan.Zero)));
        a.KeyFrames.Add(new DiscreteDoubleKeyFrame(0, KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(delayMs))));
        a.KeyFrames.Add(new EasingDoubleKeyFrame(1, KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(delayMs + durationMs)), ease));
        return a;
    }

    public static void RiseIn(UIElement element, int delayMs = 0, double distance = 14, int durationMs = 700)
    {
        if (!Enabled) { Fade(element, delayMs); return; }
        element.Opacity = 1;
        var move = EnsureTranslate(element);
        var delay = TimeSpan.FromMilliseconds(delayMs);
        var duration = TimeSpan.FromMilliseconds(durationMs);
        element.BeginAnimation(UIElement.OpacityProperty, OpacityIn(delayMs, durationMs, EaseOut));
        move.BeginAnimation(TranslateTransform.YProperty,
            new DoubleAnimation(distance, 0, duration) { BeginTime = delay, EasingFunction = EaseOut });
    }

    public static void SlideIn(UIElement element)
    {
        if (!Enabled) { Fade(element, 0, 160); return; }
        element.Opacity = 1;
        var move = EnsureTranslate(element);
        var duration = TimeSpan.FromMilliseconds(280);
        element.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0, 1, duration) { EasingFunction = EaseOut, FillBehavior = FillBehavior.Stop });
        move.BeginAnimation(TranslateTransform.XProperty, new DoubleAnimation(16, 0, duration) { EasingFunction = EaseOut });
    }

    public static void Shake(UIElement element)
    {
        if (!Enabled) return;
        var move = EnsureTranslate(element);
        var shake = new DoubleAnimationUsingKeyFrames { Duration = TimeSpan.FromMilliseconds(340) };
        foreach (var (t, x) in new[] { (0.0, 0.0), (0.2, -6.0), (0.4, 6.0), (0.6, -6.0), (0.8, 6.0), (1.0, 0.0) })
            shake.KeyFrames.Add(new LinearDoubleKeyFrame(x, KeyTime.FromPercent(t)));
        move.BeginAnimation(TranslateTransform.XProperty, shake);
    }

    /// <summary>One light streak along the panel's top edge, played on every data refresh.</summary>
    public static void Scan(FrameworkElement streak, double trackWidth)
    {
        if (!Enabled || trackWidth <= 0) return;
        var move = EnsureTranslate(streak);
        var duration = TimeSpan.FromMilliseconds(1100);
        move.BeginAnimation(TranslateTransform.XProperty,
            new DoubleAnimation(-streak.Width, trackWidth, duration) { EasingFunction = new CubicEase { EasingMode = EasingMode.EaseInOut } });
        var fade = new DoubleAnimationUsingKeyFrames { Duration = duration };
        fade.KeyFrames.Add(new LinearDoubleKeyFrame(0, KeyTime.FromPercent(0)));
        fade.KeyFrames.Add(new LinearDoubleKeyFrame(1, KeyTime.FromPercent(0.15)));
        fade.KeyFrames.Add(new LinearDoubleKeyFrame(1, KeyTime.FromPercent(0.85)));
        fade.KeyFrames.Add(new LinearDoubleKeyFrame(0, KeyTime.FromPercent(1)));
        streak.BeginAnimation(UIElement.OpacityProperty, fade);
    }

    private static TranslateTransform EnsureTranslate(UIElement element)
    {
        if (element.RenderTransform is TranslateTransform existing) return existing;
        var t = new TranslateTransform();
        element.RenderTransform = t;
        return t;
    }
}
