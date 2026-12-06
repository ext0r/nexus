import SwiftUI

struct RootView: View {
    @EnvironmentObject private var session: AppSessionStore
    @State private var showSplash = true

    var body: some View {
        ZStack {
            NexusColors.stage.ignoresSafeArea()

            if !session.isAuthenticated {
                AuthView()
            } else if session.isBiometricLocked {
                BiometricLockView()
            } else {
                MainTabView()
            }

            if showSplash {
                LaunchSplashView()
                    .transition(.opacity)
                    .zIndex(1)
            }
        }
        .task {
            let start = Date()
            // the first load races a 3 s cap: the splash never outstays either
            await withTaskGroup(of: Void.self) { group in
                group.addTask { @MainActor in
                    await session.refreshOverview()
                    if session.isAuthenticated && !session.isBiometricLocked {
                        session.startRealtime()
                        await session.refreshAll()
                    }
                }
                group.addTask { try? await Task.sleep(for: .seconds(3)) }
                await group.next()
                // let the one sweep finish (0.9 s) before crossfading, then stop waiting on the loser
                let left = 0.9 - Date().timeIntervalSince(start)
                if left > 0 { try? await Task.sleep(for: .seconds(left)) }
                withAnimation(.easeInOut(duration: 0.35)) { showSplash = false }
                await group.waitForAll()
            }
        }
    }
}

/// The "N" ribbon on the stage: fades in, draws its gradient diagonal once, then RootView crossfades it away.
/// Under Reduce Motion the mark is shown whole and only the fades remain.
struct LaunchSplashView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var progress: CGFloat = 0
    @State private var visible = false

    var body: some View {
        ZStack {
            NexusColors.stage.ignoresSafeArea()
            NexusMark(size: 88, drawProgress: progress)
                .opacity(visible ? 1 : 0)
        }
        .accessibilityElement()
        .accessibilityLabel("Nexus is loading")
        .onAppear {
            if reduceMotion {
                progress = 1
                withAnimation(.easeOut(duration: 0.3)) { visible = true }
            } else {
                withAnimation(.easeOut(duration: 0.3)) { visible = true }
                withAnimation(.easeInOut(duration: 0.8).delay(0.1)) { progress = 1 }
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
    @State private var assistantDraft = ""
    @State private var assistantAlert: String?

    var body: some View {
        TabView(selection: $selectedTab) {
            OverviewView(selectedTab: $selectedTab) { draft in
                assistantDraft = draft
                showingAssistant = true
            }
                .tabItem {
                    Label("Home", systemImage: "house")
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
            Button { assistantDraft = ""; assistantAlert = nil; showingAssistant = true } label: {
                Label("Jarvis", systemImage: "bubble.left.and.text.bubble.right")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 16)
                    .frame(minHeight: 44)
                    .nexusGlass(prominent: true)
            }
            .buttonStyle(.plain)
            .padding(.trailing, 16)
            .padding(.bottom, 64)
            .accessibilityLabel("Ask Jarvis")
        }
        .sheet(isPresented: $showingAssistant) {
            AssistantView(initialDraft: assistantDraft, alert: assistantAlert)
                .presentationDetents([.large])
        }
        // a tapped Jarvis push (ntfy click) opens nexus://jarvis?alert=<text>: show it as Jarvis' message
        .onOpenURL { url in
            guard url.scheme == "nexus", url.host == "jarvis" else { return }
            let alert = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                .queryItems?.first(where: { $0.name == "alert" })?.value
            assistantDraft = ""
            assistantAlert = alert.map { String($0.prefix(600)) } // untrusted link text: shown, never sent on its own
            showingAssistant = true
        }
    }
}
