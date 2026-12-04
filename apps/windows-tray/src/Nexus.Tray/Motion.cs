using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Animation;

namespace Nexus.Tray;

/// <summary>
/// The web's motion vocabulary, in WPF: rise-in, step slide, error shake, refresh scan.
/// Everything is skipped when Windows "Show animations" is off (the desktop's reduced-motion setting).
/// </summary>
public static class Motion
{
    // cubic-bezier(0.16, 1, 0.3, 1) on the web; exponential ease-out is its WPF equivalent
    private static readonly IEasingFunction EaseOut = new ExponentialEase { EasingMode = EasingMode.EaseOut, Exponent = 6 };

    public static bool Enabled => SystemParameters.ClientAreaAnimation;

    public static void RiseIn(UIElement element, int delayMs = 0, double distance = 14, int durationMs = 700)
    {
        element.Opacity = 1;
        if (!Enabled) return;
        var move = EnsureTranslate(element);
        var delay = TimeSpan.FromMilliseconds(delayMs);
        var duration = TimeSpan.FromMilliseconds(durationMs);
        element.BeginAnimation(UIElement.OpacityProperty,
            new DoubleAnimation(0, 1, duration) { BeginTime = delay, EasingFunction = EaseOut, FillBehavior = FillBehavior.Stop });
        move.BeginAnimation(TranslateTransform.YProperty,
            new DoubleAnimation(distance, 0, duration) { BeginTime = delay, EasingFunction = EaseOut });
    }

    public static void SlideIn(UIElement element)
    {
        element.Opacity = 1;
        if (!Enabled) return;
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
