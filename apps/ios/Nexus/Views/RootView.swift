import SwiftUI

struct RootView: View {
    @EnvironmentObject private var session: AppSessionStore

    var body: some View {
        ZStack {
            NexusColors.canvas.ignoresSafeArea()

            if !session.isAuthenticated {
                AuthView()
            } else if session.isBiometricLocked {
                BiometricLockView()
            } else {
                MainTabView()
            }
        }
        .task {
            await session.refreshOverview()
            if session.isAuthenticated && !session.isBiometricLocked {
                session.startRealtime()
                await session.refreshAll()
            }
        }
    }
}

struct BiometricLockView: View {
    @EnvironmentObject private var session: AppSessionStore
    @State private var lockError: String?

    var body: some View {
        VStack(spacing: 20) {
            Spacer()
            Image(systemName: "faceid")
                .font(.system(size: 48))
                .foregroundStyle(NexusColors.accentText)
                .accessibilityHidden(true)

            Text("Nexus is Locked")
                .font(.title2.weight(.semibold))
                .foregroundStyle(NexusColors.textPrimary)

            Text("Authenticate with Face ID or passcode to open your private command center.")
                .font(.subheadline)
                .foregroundStyle(NexusColors.textSecondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 32)

            if let lockError {
                NexusErrorBanner(message: lockError)
                    .padding(.horizontal, 24)
            }

            Button {
                Task {
                    lockError = await session.unlockWithBiometrics()
                }
            } label: {
                Text("Unlock Nexus")
                    .font(.headline)
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .nexusGlass(prominent: true)
            }
            .padding(.horizontal, 28)

            Button("Sign Out") {
                Task { await session.signOut() }
            }
            .font(.subheadline)
            .foregroundStyle(NexusColors.textMuted)
            .frame(minWidth: 44, minHeight: 44)

            Spacer()
        }
        .task {
            lockError = await session.unlockWithBiometrics()
        }
    }
}

struct MainTabView: View {
    @EnvironmentObject private var session: AppSessionStore
    @State private var selectedTab = 0
    @State private var showingAssistant = false

    var body: some View {
        TabView(selection: $selectedTab) {
            OverviewView(selectedTab: $selectedTab)
                .tabItem {
                    Label("Overview", systemImage: "square.grid.2x2")
                }
                .tag(0)

            InboxView()
                .tabItem {
                    Label("Inbox", systemImage: "envelope")
                }
                .badge(session.unreadMailCount)
                .tag(1)

            PackagesView()
                .tabItem {
                    Label("Packages", systemImage: "shippingbox")
                }
                .badge(session.activePackageCount)
                .tag(2)

            MonitoringView()
                .tabItem {
                    Label("Monitoring", systemImage: "cpu")
                }
                .tag(3)

            ConsoleView()
                .tabItem {
                    Label("Console", systemImage: "slider.horizontal.3")
                }
                .badge(session.unreadNotificationCount)
                .tag(4)
        }
        .tint(NexusColors.pillActiveBg)
        // the assistant floats above every tab: a glass button just over the tab bar
        .overlay(alignment: .bottomTrailing) {
            Button { showingAssistant = true } label: {
                Label("Ask Nexus", systemImage: "bubble.left.and.text.bubble.right")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 16)
                    .frame(minHeight: 44)
                    .nexusGlass(prominent: true)
            }
            .buttonStyle(.plain)
            .padding(.trailing, 16)
            .padding(.bottom, 64)
            .accessibilityLabel("Ask the Nexus assistant")
        }
        .sheet(isPresented: $showingAssistant) {
            AssistantView()
                .presentationDetents([.large])
        }
    }
}
