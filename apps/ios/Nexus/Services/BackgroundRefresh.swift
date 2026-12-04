import BackgroundTasks
import Foundation

/// iOS wakes the app every so often (it decides how often, usually 15 min to a few hours) to check for new alerts.
/// Instant pushes come from the ntfy app; this covers the case where ntfy is not set up.
enum BackgroundRefresh {
    static let id = "xyz.xtor.nexus.refresh"

    static func schedule() {
        let request = BGAppRefreshTaskRequest(identifier: id)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
        try? BGTaskScheduler.shared.submit(request)
    }
}
