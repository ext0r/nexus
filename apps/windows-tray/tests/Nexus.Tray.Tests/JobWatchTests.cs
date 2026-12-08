using Nexus.Tray.Models;
using Nexus.Tray.Services;
using Xunit;

namespace Nexus.Tray.Tests;

public class JobWatchTests
{
    private static JarvisJob Job(string id, string state, string? outcome = null) =>
        new(id, "Archive the newsletters", state, outcome, null, null, false, false, "2026-12-08T10:00:00Z", "2026-12-08T10:00:00Z", null);

    [Fact]
    public void NotifiesOnceWhenAJobWaitsForApproval()
    {
        var w = new JobWatch();
        Assert.Empty(w.Update([Job("a", "PLANNING")]));
        Assert.Equal(("Jarvis needs your approval", "Archive the newsletters"), Assert.Single(w.Update([Job("a", "AWAITING_APPROVAL")])));
        Assert.Empty(w.Update([Job("a", "AWAITING_APPROVAL")]));
    }

    [Fact]
    public void AnApprovalAlreadyPendingAtStartIsAnnounced_AFinishedJobIsNot()
    {
        var notes = new JobWatch().Update([Job("a", "AWAITING_APPROVAL"), Job("b", "COMPLETED", "Done.")]);
        Assert.Equal("Jarvis needs your approval", Assert.Single(notes).Title);
    }

    [Fact]
    public void ReportsTheEndOfAJobItSawRunning_ButNotACancelTheOwnerMade()
    {
        var w = new JobWatch();
        w.Update([Job("a", "EXECUTING"), Job("b", "EXECUTING"), Job("c", "EXECUTING")]);
        var notes = w.Update([Job("a", "COMPLETED", "Archived 4 threads."), Job("b", "FAILED", "No model answered."), Job("c", "CANCELLED")]);
        Assert.Equal([("Job finished", "Archived 4 threads."), ("Job failed", "No model answered.")], notes);
    }

    [Fact]
    public void UncertainOutcomesAskForTheOwner()
    {
        var w = new JobWatch();
        w.Update([Job("a", "EXECUTING")]);
        Assert.Equal("Jarvis needs you", Assert.Single(w.Update([Job("a", "AWAITING_INPUT")])).Title);
    }
}
