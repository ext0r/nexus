using System.Text.RegularExpressions;

namespace Nexus.Tray.Services;

/// <summary>
/// Spoken phrases handled on this PC, before anything goes to the server: instant, and no model call.
/// </summary>
public static partial class VoiceShortcuts
{
    public enum Kind { None, Clip, YouUp, DaddysHome }

    public const string YouUpReply = "For you sir, always.";
    public const string DaddysHomeReply = "Welcome home, sir.";

    /// <summary>What a transcribed phrase asks for; None sends it to the server as usual.</summary>
    public static Kind Match(string heard)
    {
        var t = Normalize(heard);
        if (ClipRx().IsMatch(t)) return Kind.Clip;
        if (DaddyRx().IsMatch(t)) return Kind.DaddysHome;
        if (YouUpRx().IsMatch(t)) return Kind.YouUp;
        return Kind.None;
    }

    /// <summary>lower case, letters and spaces only, without a leading or trailing "(hey) jarvis"</summary>
    internal static string Normalize(string text)
    {
        var t = Regex.Replace(text.ToLowerInvariant().Replace("'", "").Replace("’", ""), @"[^a-z0-9 ]+", " ");
        t = Regex.Replace(t, @"\s+", " ").Trim();
        t = Regex.Replace(t, @"^(hey |ok |okay |yo )?jarvis\b ?", "");
        t = Regex.Replace(t, @" ?\bjarvis$", "");
        return t.Trim();
    }

    [GeneratedRegex(@"^(please )?(clip|clipped|clips) (that|it|this)( please)?$|^(clip|save) (that|the last \w+( minutes?)?)( please)?$|^clip$")]
    private static partial Regex ClipRx();

    [GeneratedRegex(@"^(are )?(you|ya|u|youre) (up|awake)$")]
    private static partial Regex YouUpRx();

    [GeneratedRegex(@"\bwake up\b.*\bdadd(y|ys|ies|ie)( is)? home$|^dadd(y|ys)( is)? home$")]
    private static partial Regex DaddyRx();
}
