import SwiftUI
import UIKit

@main
struct NexusApp: App {
    @StateObject private var session = AppSessionStore()
    @Environment(\.scenePhase) private var scenePhase

    init() {
        // Outfit for navigation titles (display type); scaled so Dynamic Type still applies
        let bar = UINavigationBar.appearance()
        if let large = UIFont(name: "OutfitThin-SemiBold", size: 34) {
            bar.largeTitleTextAttributes = [.font: UIFontMetrics(forTextStyle: .largeTitle).scaledFont(for: large)]
        }
        if let inline = UIFont(name: "OutfitThin-SemiBold", size: 17) {
            bar.titleTextAttributes = [.font: UIFontMetrics(forTextStyle: .headline).scaledFont(for: inline)]
        }
    }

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
