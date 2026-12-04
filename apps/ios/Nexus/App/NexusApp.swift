import SwiftUI

@main
struct NexusApp: App {
    @StateObject private var session = AppSessionStore()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        let store = session
        WindowGroup {
            RootView()
                .environmentObject(session)
                .preferredColorScheme(.dark)
        }
        .onChange(of: scenePhase) { _, phase in
            session.handleScenePhase(phase)
        }
        .backgroundTask(.appRefresh(BackgroundRefresh.id)) {
            BackgroundRefresh.schedule() // keep the chain going
            await store.checkForNewAlerts()
        }
    }
}
