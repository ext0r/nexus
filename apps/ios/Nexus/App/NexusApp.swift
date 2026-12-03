import SwiftUI

@main
struct NexusApp: App {
    @StateObject private var session = AppSessionStore()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(session)
                .preferredColorScheme(.dark)
        }
    }
}
