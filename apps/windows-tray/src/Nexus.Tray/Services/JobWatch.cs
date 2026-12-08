using Nexus.Tray.Models;

namespace Nexus.Tray.Services;

/// <summary>
/// Turns the server's Job list into tray notifications: once when a Job starts waiting for the owner,
/// once when it ends. The states are the server's; the app never decides a Job's state itself.
/// </summary>
public sealed class JobWatch
{
    private readonly Dictionary<string, string> _last = [];

    public static bool IsFinished(string state) => state is "COMPLETED" or "FAILED" or "CANCELLED";

    public IReadOnlyList<(string Title, string Body)> Update(IReadOnlyList<JarvisJob> jobs)
    {
        var notes = new List<(string, string)>();
        foreach (var job in jobs)
        {
            var seen = _last.TryGetValue(job.Id, out var before);
            _last[job.Id] = job.State;
            if (seen && before == job.State) continue;
            var what = Short(job.Objective, 90);
            switch (job.State)
            {
                case "AWAITING_APPROVAL":
                    notes.Add(("Jarvis needs your approval", what));
                    break;
                case "AWAITING_INPUT":
                    notes.Add(("Jarvis needs you", "An action's outcome is uncertain. " + what));
                    break;
                // only a Job seen running ends with a notification; one already finished at start-up stays quiet
                case "COMPLETED" when seen && !IsFinished(before!):
                    notes.Add(("Job finished", Short(job.Outcome ?? what, 160)));
                    break;
                case "FAILED" when seen && !IsFinished(before!):
                    notes.Add(("Job failed", Short(job.Outcome ?? what, 160)));
                    break;
            }
        }
        return notes;
    }

    private static string Short(string s, int max) => s.Length <= max ? s : s[..(max - 1)] + "…";
}
