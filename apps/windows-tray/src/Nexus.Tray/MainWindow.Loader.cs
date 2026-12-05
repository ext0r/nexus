using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Animation;

namespace Nexus.Tray;

/// <summary>
/// Launch: the N's diagonal draws between its two pillars and the dot lands while the session resumes,
/// then the loader crossfades into sign-in or the dashboard. It plays once and never loops.
/// With reduced motion the mark simply fades in and out.
/// </summary>
public partial class MainWindow
{
    private DateTime _loaderStarted;
    private bool _loaderDone;

    private void PlayLoader()
    {
        _loaderStarted = DateTime.UtcNow;
        if (!Motion.Enabled) { Motion.Fade(LoaderMark, 0, 260); return; }

        var ease = new ExponentialEase { EasingMode = EasingMode.EaseOut, Exponent = 5 };
        Motion.RiseIn(PillarLeft, 0, 140, 520);
        Motion.RiseIn(PillarRight, 110, -140, 520);
        // the dash is longer than the line, so sliding its offset from 4 to 0 draws the stroke from top-left;
        // the base value starts hidden too, or the finished stroke would flash before the draw begins
        RibbonStroke.StrokeDashOffset = 4;
        RibbonStroke.BeginAnimation(System.Windows.Shapes.Shape.StrokeDashOffsetProperty,
            new DoubleAnimation(4, 0, TimeSpan.FromMilliseconds(620)) { BeginTime = TimeSpan.FromMilliseconds(260), EasingFunction = new CubicEase { EasingMode = EasingMode.EaseInOut } });
        var dot = (ScaleTransform)RibbonDot.RenderTransform;
        var pop = new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(420)) { BeginTime = TimeSpan.FromMilliseconds(820), EasingFunction = ease };
        dot.ScaleX = dot.ScaleY = 0;
        dot.BeginAnimation(ScaleTransform.ScaleXProperty, pop);
        dot.BeginAnimation(ScaleTransform.ScaleYProperty, pop);
    }

    /// <summary>A slow server gets a word after a moment, instead of a mark that seems stuck.</summary>
    private async Task LoaderStatusLaterAsync(string host)
    {
        await Task.Delay(1800);
        if (!_loaderDone) LoaderStatus.Text = $"Connecting to {host}...";
    }

    private async Task HideLoaderAsync(Action reveal)
    {
        if (_loaderDone) { reveal(); return; }
        _loaderDone = true;
        // let the mark finish drawing so the launch never cuts off mid-stroke
        var minimum = TimeSpan.FromMilliseconds(Motion.Enabled ? 1250 : 350) - (DateTime.UtcNow - _loaderStarted);
        if (minimum > TimeSpan.Zero) await Task.Delay(minimum);
        var fade = new DoubleAnimation(1, 0, TimeSpan.FromMilliseconds(Motion.Enabled ? 360 : 220)) { EasingFunction = new QuadraticEase { EasingMode = EasingMode.EaseIn } };
        fade.Completed += (_, _) => Loader.Visibility = Visibility.Collapsed;
        Loader.IsHitTestVisible = false;
        Loader.BeginAnimation(OpacityProperty, fade);
        reveal(); // the view underneath arrives as the loader leaves
    }
}
