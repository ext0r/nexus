namespace Nexus.Tray.Services;

/// <summary>
/// Hears two claps in a row on the idle mic stream (16 kHz). A clap is a loud, sharp sound out of quiet that dies away
/// at once: the 80 ms block with it peaks far above its own average (a clap lasts a few ms; a syllable fills the block),
/// the block before is quiet and the next is much quieter. Speech and music fail one of these. Runs on this PC only.
/// </summary>
public sealed class ClapDetector
{
    private const int Rate = 16000;
    private const short MinPeak = 9000;           // about -11 dBFS: a real clap near the mic, not a tap on the desk
    private const double MinGap = 0.12, MaxGap = 1.0; // seconds between the two claps
    private static readonly double Cooldown = 3.0;

    private double _clock;        // seconds of audio seen
    private double _floor = -1;   // the room's usual block level (RMS)
    private (double At, double Rms)? _candidate;
    private double _prevRms;
    private double _lastClap = double.NegativeInfinity;
    private double _lastDouble = double.NegativeInfinity;

    /// <summary>Feeds one block of samples; true when this block completes a double clap.</summary>
    public bool Add(short[] samples)
    {
        if (samples.Length == 0) return false;
        var at = _clock;
        _clock += samples.Length / (double)Rate;
        var peak = 0;
        double sum = 0;
        foreach (var s in samples) { var a = Math.Abs((int)s); if (a > peak) peak = a; sum += (double)s * s; }
        var rms = Math.Sqrt(sum / samples.Length);

        var doubled = false;
        if (_candidate is { } c)
        {
            _candidate = null;
            // it died away: a clap. Still loud: a voice, music or a bang that rings on
            if (rms < c.Rms * 0.45)
            {
                var gap = c.At - _lastClap;
                if (gap >= MinGap && gap <= MaxGap && c.At - _lastDouble > Cooldown)
                {
                    doubled = true;
                    _lastDouble = c.At;
                    _lastClap = double.NegativeInfinity;
                }
                else _lastClap = c.At;
            }
        }
        var floor = _floor < 0 ? rms : _floor;
        // shortcut: tuned on synthetic claps and TTS speech (WakeClips); retune with a recording of the owner's claps if it misses
        if (peak >= MinPeak && peak >= floor * 12 && rms >= floor * 4 && peak >= rms * 6 && _prevRms <= rms * 0.3) _candidate = (at, rms);
        else _floor = _floor < 0 ? rms : _floor * 0.98 + rms * 0.02; // loud blocks don't raise the room level
        _prevRms = rms;
        return doubled;
    }
}
