import Foundation
import LocalAuthentication
import SwiftUI
import UIKit

@MainActor
final class AppSessionStore: ObservableObject {
    @Published var isAuthenticated = false
    @Published var isBiometricLocked = false
    @Published var biometricLockEnabled: Bool {
        didSet {
            UserDefaults.standard.set(biometricLockEnabled, forKey: "nexus_biometric_lock")
        }
    }
    @Published var serverURL: String
    @Published var currentUser: UserProfile?
    /// Set in the desktop app's Profile settings; nil means show initials.
    @Published var avatarImageData: Data?
    private var avatarVersion: String?

    @Published var publicStatus: PublicStatusResponse?
    @Published var isLoadingOverview = false
    @Published var overviewError: String?

    @Published var emailAccounts: [EmailAccountSummary] = []
    @Published var threads: [EmailThreadSummary] = []
    @Published var isLoadingInbox = false
    @Published var inboxError: String?

    @Published var packages: [PackageSummary] = []
    @Published var isLoadingPackages = false
    @Published var packagesError: String?

    @Published var pcHosts: [PcHostSummary] = []
    @Published var xccNodes: [XccNodeSummary] = []
    @Published var isLoadingMonitoring = false
    @Published var monitoringError: String?

    @Published var notifications: [NotificationItem] = []
    @Published var devices: [DeviceSummary] = []
    @Published var sessions: [SessionSummary] = []
    @Published var isLoadingConsole = false
    @Published var consoleError: String?

    let api = NexusAPIClient()
    let realtime = RealtimeClient()

    init() {
        let savedURL = KeychainStore.loadString(account: KeychainKeys.serverURL) ?? KeychainKeys.defaultServerURL
        self.serverURL = savedURL
        let lockPref = UserDefaults.standard.bool(forKey: "nexus_biometric_lock")
        self.biometricLockEnabled = lockPref

        if let token = KeychainStore.loadString(account: KeychainKeys.accessToken), !token.isEmpty {
            self.isAuthenticated = true
            self.isBiometricLocked = lockPref
            if let userJson = KeychainStore.loadString(account: KeychainKeys.userProfile),
               let data = userJson.data(using: .utf8),
               let profile = try? JSONDecoder().decode(UserProfile.self, from: data) {
                self.currentUser = profile
            }
        }
    }

    var unreadMailCount: Int {
        threads.reduce(0) { $0 + $1.unreadCount }
    }

    var activePackageCount: Int {
        packages.filter { $0.status != "delivered" && !$0.isArchived }.count
    }

    var unreadNotificationCount: Int {
        notifications.filter { $0.readAt == nil }.count
    }

    func updateServerURL(_ newURL: String) async {
        let clean = NexusAPIClient.normalizeBaseURL(newURL)
        serverURL = clean
        await api.updateServerURL(clean)
    }

    func bootstrapOwner(username: String, displayName: String, password: String) async throws -> OwnerBootstrapResponse {
        await updateServerURL(serverURL)
        return try await api.bootstrapOwner(username: username, displayName: displayName, password: password)
    }

    func login(username: String, password: String) async throws -> LoginResponse {
        await updateServerURL(serverURL)
        let deviceName = UIDevice.current.name.isEmpty ? "iPhone 17 Pro Max" : UIDevice.current.name
        let res = try await api.login(username: username, password: password, deviceName: deviceName)
        if !res.requires2fa,
           let access = res.accessToken,
           let refresh = res.refreshToken,
           let user = res.user {
            await completeSignIn(access: access, refresh: refresh, user: user)
        }
        return res
    }

    func verify2FA(challengeToken: String, code: String) async throws {
        let deviceName = UIDevice.current.name.isEmpty ? "iPhone 17 Pro Max" : UIDevice.current.name
        let res = try await api.verify2FA(challengeToken: challengeToken, code: code, deviceName: deviceName)
        await completeSignIn(access: res.accessToken, refresh: res.refreshToken, user: res.user)
    }

    private func completeSignIn(access: String, refresh: String, user: UserProfile) async {
        await api.updateTokens(accessToken: access, refreshToken: refresh, user: user)
        currentUser = user
        isAuthenticated = true
        isBiometricLocked = false
        startRealtime()
        await realtime.requestLocalNotificationPermission()
        await refreshAll()
    }

    // MARK: - App lifecycle: re-lock on leave, alerts while away

    private static let lastAlertKey = "nexus_last_alert_at"
    private var wasInBackground = false

    func handleScenePhase(_ phase: ScenePhase) {
        switch phase {
        case .background:
            wasInBackground = true
            if isAuthenticated && biometricLockEnabled {
                isBiometricLocked = true
            }
            realtime.disconnect()
            BackgroundRefresh.schedule()
            Task { await self.markAlertsSeen() }
        case .active:
            guard wasInBackground else { return }
            wasInBackground = false
            if isAuthenticated && !isBiometricLocked {
                startRealtime()
                Task { await self.refreshAll() }
            }
        default:
            break
        }
    }

    /// Everything up to now has been seen in the app; background checks only alert on what comes after.
    private func markAlertsSeen() async {
        guard isAuthenticated, let items = try? await api.listNotifications(),
              let newest = items.map(\.createdAt).max() else { return }
        UserDefaults.standard.set(newest, forKey: Self.lastAlertKey)
    }

    /// Runs from iOS background refresh: posts a local notification for each alert created since the last check.
    func checkForNewAlerts() async {
        guard isAuthenticated, let items = try? await api.listNotifications() else { return }
        let last = UserDefaults.standard.string(forKey: Self.lastAlertKey)
        if let newest = items.map(\.createdAt).max() {
            UserDefaults.standard.set(newest, forKey: Self.lastAlertKey)
        }
        guard let last else { return } // first run sets the baseline only
        // server timestamps are ISO 8601 in UTC with the same shape, so string order is time order
        let fresh = items.filter { $0.readAt == nil && $0.createdAt > last }.sorted { $0.createdAt < $1.createdAt }
        for item in fresh.suffix(5) {
            await realtime.postLocalNotification(title: item.title, body: item.body)
        }
    }

    func signOut() async {
        realtime.disconnect()
        await api.logout()
        isAuthenticated = false
        isBiometricLocked = false
        currentUser = nil
        avatarImageData = nil
        avatarVersion = nil
        threads = []
        packages = []
        pcHosts = []
        xccNodes = []
        notifications = []
        devices = []
        sessions = []
    }

    func unlockWithBiometrics() async -> String? {
        let context = LAContext()
        var authError: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &authError) else {
            isBiometricLocked = false
            return nil
        }
        do {
            let ok = try await context.evaluatePolicy(
                .deviceOwnerAuthentication,
                localizedReason: "Unlock Nexus Command Center"
            )
            if ok {
                isBiometricLocked = false
                startRealtime()
                await refreshAll()
                return nil
            }
            return "Authentication was cancelled."
        } catch {
            return error.localizedDescription
        }
    }

    func startRealtime() {
        guard isAuthenticated && !isBiometricLocked else { return }
        realtime.connect(api: api) { [weak self] eventType in
            guard let self else { return }
            if eventType == "notification.new" || eventType.hasPrefix("pc.") || eventType.hasPrefix("xcc.") {
                Task {
                    await self.refreshMonitoring()
                    await self.refreshConsole()
                }
            }
        }
    }

    func refreshAll() async {
        guard isAuthenticated && !isBiometricLocked else { return }
        await withTaskGroup(of: Void.self) { group in
            group.addTask { await self.refreshOverview() }
            group.addTask { await self.refreshInbox() }
            group.addTask { await self.refreshPackages() }
            group.addTask { await self.refreshMonitoring() }
            group.addTask { await self.refreshConsole() }
        }
    }

    func refreshOverview() async {
        isLoadingOverview = true
        overviewError = nil
        defer { isLoadingOverview = false }
        do {
            publicStatus = try await api.fetchPublicStatus()
        } catch {
            overviewError = error.localizedDescription
        }
        await syncProfile()
    }

    /// Picks up a name or picture changed on another device; the picture is fetched only when its version moves.
    func syncProfile() async {
        guard let profile = try? await api.fetchProfile() else { return }
        if let user = currentUser, user.displayName != profile.displayName {
            currentUser = UserProfile(id: user.id, username: user.username, displayName: profile.displayName, totpEnabled: user.totpEnabled, createdAt: user.createdAt)
        }
        guard profile.avatarUpdatedAt != avatarVersion else { return }
        if profile.avatarUpdatedAt == nil {
            avatarImageData = nil
        } else if let picture = try? await api.fetchAvatar() {
            avatarImageData = Data(base64Encoded: picture.data)
        } else {
            return
        }
        avatarVersion = profile.avatarUpdatedAt
    }

    func refreshInbox(
        category: String? = nil,
        query: String? = nil,
        accountId: String? = nil,
        unreadOnly: Bool = false,
        starredOnly: Bool = false,
        needsReply: Bool = false,
        archived: Bool = false
    ) async {
        isLoadingInbox = true
        inboxError = nil
        defer { isLoadingInbox = false }
        do {
            async let accts = api.listEmailAccounts()
            async let list = api.listThreads(
                category: category, query: query, accountId: accountId, unreadOnly: unreadOnly,
                starredOnly: starredOnly, needsReply: needsReply, archived: archived)
            emailAccounts = try await accts
            threads = try await list
        } catch {
            inboxError = error.localizedDescription
        }
    }

    func refreshPackages() async {
        isLoadingPackages = true
        packagesError = nil
        defer { isLoadingPackages = false }
        do {
            packages = try await api.listPackages()
        } catch {
            packagesError = error.localizedDescription
        }
    }

    func refreshMonitoring() async {
        isLoadingMonitoring = true
        monitoringError = nil
        defer { isLoadingMonitoring = false }
        do {
            async let hosts = api.listPcHosts()
            async let nodes = api.listXccNodes()
            pcHosts = try await hosts
            xccNodes = try await nodes
        } catch {
            monitoringError = error.localizedDescription
        }
    }

    func refreshConsole() async {
        isLoadingConsole = true
        consoleError = nil
        defer { isLoadingConsole = false }
        do {
            async let notifs = api.listNotifications()
            async let devs = api.listDevices()
            async let sess = api.listSessions()
            notifications = try await notifs
            devices = try await devs
            sessions = try await sess
        } catch {
            consoleError = error.localizedDescription
        }
    }
}
