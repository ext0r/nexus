using Nexus.Tray.Models;

namespace Nexus.Tray.Services;

/// <summary>Same tones as the web status panel: green only ever means done / healthy.</summary>
public enum Tone { Ok, Warn, Bad, Off, Active }

public static class Tracking
{
    public static (string Label, Tone Tone) PackageState(string status) => status switch
    {
        "delivered" => ("Delivered", Tone.Ok),
        "out_for_delivery" => ("Out for delivery", Tone.Active),
        "in_transit" => ("In transit", Tone.Active),
        "info_received" => ("Label created", Tone.Off),
        "pending" => ("Pending", Tone.Off),
        "exception" => ("Exception", Tone.Bad),
        "expired" => ("Expired", Tone.Warn),
        _ => (status, Tone.Off)
    };

    public static string PackageTitle(PackageSummary p) =>
        string.IsNullOrWhiteSpace(p.CustomLabel) ? $"{p.CarrierName} {p.TrackingNumber}" : p.CustomLabel!;

    private static readonly HashSet<string> NotifyStatuses = ["out_for_delivery", "delivered", "exception"];

    /// <summary>Packages that moved into a status worth a notification since the last poll.</summary>
    public static IReadOnlyList<PackageSummary> PackageChanges(
        IReadOnlyDictionary<string, string>? previous, IReadOnlyList<PackageSummary> current)
    {
        if (previous is null) return []; // first load: nothing has "changed" yet
        return current
            .Where(p => NotifyStatuses.Contains(p.Status)
                        && (!previous.TryGetValue(p.Id, out var before) || before != p.Status))
            .ToList();
    }

    /// <summary>Unread threads that were not unread at the last poll.</summary>
    public static IReadOnlyList<EmailThreadSummary> NewUnread(
        IReadOnlySet<string>? previousUnread, IReadOnlyList<EmailThreadSummary> current)
    {
        if (previousUnread is null) return [];
        return current.Where(t => t.UnreadCount > 0 && !previousUnread.Contains(t.Id)).ToList();
    }
}
