import Charts
import SwiftUI

/// Home: the owner's dashboard reference (welcome title, quick tiles, three chart cards, the Today board, newest unread).
/// Every number comes from the live API; each card leads to the screen where you act on it.
struct OverviewView: View {
    @EnvironmentObject private var session: AppSessionStore
    @Binding var selectedTab: Int
    /// Opens the assistant sheet with an optional draft (never sent automatically).
    var openAssistant: (String) -> Void = { _ in }

    /// Home fetches its own thread list so the Inbox tab's filter never changes the charts.
    static let chartThreadLimit = 200
    @State private var homeThreads: [EmailThreadSummary]?
    @State private var threadsError: String?

    @State private var pcAnalytics: PcAnalyticsResponse?
    @State private var pcError: String?
    @State private var pcLoaded = false

    @State private var auditEvents: [SecurityAuditEvent] = []
    @State private var auditError: String?
    @State private var briefing: NotificationItem?
    @State private var briefingLoaded = false
    @State private var briefingError: String?
    @State private var askedSummary: String?
    @State private var isAskingSummary = false

    @State private var showingCompose = false
    @State private var showingTasks = false
    @State private var didSend = false
    @State private var showingSent = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let err = session.overviewError {
                        NexusErrorBanner(message: err) {
                            Task { await session.refreshOverview() }
                        }
                    }

                    quickTiles

                    InboxDonutCard(threads: homeThreads, error: threadsError,
                                   hasAccounts: !session.emailAccounts.isEmpty, limit: Self.chartThreadLimit,
                                   onRetry: { Task { await loadThreads() } },
                                   onOpen: { selectedTab = 1 })

                    PcLoadCard(host: session.pcHosts.first, analytics: pcAnalytics, error: pcError, loaded: pcLoaded,
                               onRetry: { Task { await loadPc() } },
                               onOpen: { selectedTab = 3 })

                    MailPerDayCard(threads: homeThreads, error: threadsError, limit: Self.chartThreadLimit,
                                   onRetry: { Task { await loadThreads() } },
                                   onOpen: { selectedTab = 1 })

                    sectionTitle("Today")
                    briefingCard
                    deliveriesCard
                    serversCard
                    securityCard

                    sectionTitle("Inboxes")
                    unreadList
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 96) // room for the floating Ask Nexus button
            }
            .background(NexusColors.stage.ignoresSafeArea())
            .navigationTitle(welcomeTitle)
            .navigationBarTitleDisplayMode(.large)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { showingTasks = true } label: { Image(systemName: "checklist") }
                        .accessibilityLabel("Tasks and reminders")
                }
                ToolbarItem(placement: .topBarTrailing) { ProfileAvatar() }
            }
            .sheet(isPresented: $showingTasks) { TasksView() }
            .refreshable {
                await session.refreshAll()
                await loadHomeExtras()
                await loadPc()
            }
            .task { await loadHomeExtras() }
            .task(id: session.pcHosts.first?.id) { await loadPc() }
            .sheet(isPresented: $showingCompose, onDismiss: {
                if didSend { didSend = false; showingSent = true }
            }) {
                ComposeMailSheet { didSend = true }
            }
            .alert("Email sent", isPresented: $showingSent) {
                Button("OK", role: .cancel) {}
            }
        }
    }

    private var welcomeTitle: String {
        let raw = session.currentUser?.displayName.trimmingCharacters(in: .whitespaces) ?? ""
        let first = raw.split(separator: " ").first.map(String.init) ?? ""
        return first.isEmpty ? "Welcome" : "Welcome, \(first)"
    }

    // MARK: Loading

    private func loadHomeExtras() async {
        await loadThreads()
        do {
            auditEvents = try await session.api.listSecurityAudit(limit: 3)
            auditError = nil
        } catch {
            auditError = error.localizedDescription
        }
        do {
            briefing = try await session.api.latestBriefing()
            briefingError = nil
        } catch {
            briefingError = error.localizedDescription
        }
        briefingLoaded = true
    }

    private func loadThreads() async {
        do {
            homeThreads = try await session.api.listThreads(limit: Self.chartThreadLimit)
            threadsError = nil
        } catch {
            threadsError = error.localizedDescription
        }
    }

    private func loadPc() async {
        guard let host = session.pcHosts.first else { pcLoaded = true; return }
        do {
            pcAnalytics = try await session.api.fetchPcAnalytics(hostId: host.id, range: "1h")
            pcError = nil
        } catch {
            pcError = error.localizedDescription
        }
        pcLoaded = true
    }

    private func askForSummary() {
        isAskingSummary = true
        Task {
            do {
                // read-only endpoint: the chat path has write tools an injected email could trigger
                askedSummary = try await session.api.briefing().summary
                briefingError = nil
            } catch {
                briefingError = error.localizedDescription
            }
            isAskingSummary = false
        }
    }

    // MARK: Quick tiles

    private var quickTiles: some View {
        HStack(spacing: 10) {
            QuickTile(title: "Ask Nexus", systemImage: "bubble.left.and.text.bubble.right") {
                openAssistant("")
            }
            QuickTile(title: "Remote control", systemImage: "desktopcomputer") {
                openAssistant("Take a screenshot of my PC")
            }
            .accessibilityHint("Opens the assistant with a PC command ready to review")
            QuickTile(title: "New email", systemImage: "square.and.pencil") {
                showingCompose = true
            }
        }
    }

    private func sectionTitle(_ text: String) -> some View {
        Text(text)
            .font(NexusFont.display(22, weight: .semibold, relativeTo: .title2))
            .foregroundStyle(.white)
            .padding(.top, 8)
            .accessibilityAddTraits(.isHeader)
    }

    // MARK: Today board

    private var briefingCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            CardHeader(title: "Briefing", systemImage: "text.alignleft")
            if let briefing {
                Text(briefing.body)
                    .font(.subheadline)
                    .foregroundStyle(.white)
                    .textSelection(.enabled)
                Text(NexusDateFormat.shortTime(briefing.createdAt))
                    .font(.caption)
                    .foregroundStyle(NexusColors.secondary)
            } else if let askedSummary {
                Text(askedSummary)
                    .font(.subheadline)
                    .foregroundStyle(.white)
                    .textSelection(.enabled)
            } else if !briefingLoaded {
                ProgressView().frame(maxWidth: .infinity, alignment: .leading)
            } else {
                Text("Your first briefing arrives at 8:00.")
                    .font(.subheadline)
                    .foregroundStyle(NexusColors.secondary)
            }
            if briefing == nil && briefingLoaded {
                Button { askForSummary() } label: {
                    Label(isAskingSummary ? "Summarizing..." : "Summarize now", systemImage: "sparkles")
                        .font(.subheadline.weight(.semibold))
                        .frame(minHeight: 44)
                }
                .buttonStyle(.bordered)
                .tint(NexusColors.violet)
                .disabled(isAskingSummary)
            }
            if let briefingError {
                Text(briefingError)
                    .font(.caption)
                    .foregroundStyle(NexusColors.criticalText)
            }
        }
        .nexusCard()
    }

    private var activePackages: [PackageSummary] {
        session.packages.filter { $0.status != "delivered" && !$0.isArchived }
    }

    private var deliveriesCard: some View {
        Button { selectedTab = 2 } label: {
            VStack(alignment: .leading, spacing: 10) {
                CardHeader(title: "Deliveries", systemImage: "shippingbox", trailing: "\(activePackages.count) on the way")
                if session.isLoadingPackages && session.packages.isEmpty {
                    ProgressView()
                } else if let err = session.packagesError {
                    Text(err).font(.caption).foregroundStyle(NexusColors.criticalText)
                } else if activePackages.isEmpty {
                    Text("Nothing on the way.")
                        .font(.subheadline)
                        .foregroundStyle(NexusColors.secondary)
                } else {
                    ForEach(activePackages.prefix(3)) { pkg in
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(pkg.customLabel ?? pkg.carrierName)
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(.white)
                                    .lineLimit(1)
                                Text(etaText(pkg))
                                    .font(.caption)
                                    .foregroundStyle(NexusColors.secondary)
                            }
                            Spacer()
                            StatusPill(label: PackageStatusText.label(pkg.status), tone: PackageStatusText.tone(pkg.status))
                        }
                    }
                }
            }
            .nexusCard()
        }
        .buttonStyle(.plain)
    }

    private func etaText(_ pkg: PackageSummary) -> String {
        guard let eta = NexusDateFormat.parse(pkg.estimatedDeliveryAt) else { return "\(pkg.carrierName), no ETA yet" }
        return "\(pkg.carrierName), ETA \(eta.formatted(date: .abbreviated, time: .omitted))"
    }

    private var serversCard: some View {
        Button { selectedTab = 3 } label: {
            VStack(alignment: .leading, spacing: 10) {
                let online = session.xccNodes.filter { $0.status == "online" }.count
                CardHeader(title: "Servers", systemImage: "server.rack",
                           trailing: session.xccNodes.isEmpty ? nil : "\(online) of \(session.xccNodes.count) online")
                if session.isLoadingMonitoring && session.xccNodes.isEmpty {
                    ProgressView()
                } else if let err = session.monitoringError {
                    Text(err).font(.caption).foregroundStyle(NexusColors.criticalText)
                } else if session.xccNodes.isEmpty {
                    Text("No servers paired yet.")
                        .font(.subheadline)
                        .foregroundStyle(NexusColors.secondary)
                } else {
                    ForEach(session.xccNodes.prefix(3)) { node in
                        HStack {
                            Text(node.name)
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(.white)
                                .lineLimit(1)
                            Spacer()
                            StatusPill(label: node.status.capitalized, tone: NexusTone.fromNodeStatus(node.status))
                        }
                    }
                }
                if let status = session.publicStatus {
                    Text("Nexus service: \(status.overallLabel)")
                        .font(.caption)
                        .foregroundStyle(NexusColors.secondary)
                }
            }
            .nexusCard()
        }
        .buttonStyle(.plain)
    }

    private var securityCard: some View {
        Button { selectedTab = 4 } label: {
            VStack(alignment: .leading, spacing: 10) {
                CardHeader(title: "Security", systemImage: "lock.shield")
                if let auditError {
                    Text(auditError).font(.caption).foregroundStyle(NexusColors.criticalText)
                } else if auditEvents.isEmpty {
                    Text("No security events yet.")
                        .font(.subheadline)
                        .foregroundStyle(NexusColors.secondary)
                }
                ForEach(auditEvents) { event in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(securityLabel(event.eventType))
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(.white)
                            Text([NexusDateFormat.shortTime(event.createdAt), event.ipAddress].compactMap { $0 }.joined(separator: ", "))
                                .font(.caption)
                                .foregroundStyle(NexusColors.secondary)
                                .lineLimit(1)
                        }
                        Spacer()
                        if securityTone(event.eventType) != .neutral {
                            StatusPill(label: "Warning", tone: securityTone(event.eventType))
                        }
                    }
                }
            }
            .nexusCard()
        }
        .buttonStyle(.plain)
    }

    private func securityLabel(_ type: String) -> String {
        switch type {
        case "login_failed": return "Failed sign-in"
        case "login_succeeded": return "Signed in"
        case "login_succeeded_2fa": return "Signed in with 2FA"
        case "login_2fa_failed": return "Failed 2FA code"
        case "mail_account_connected": return "Mail account connected"
        case "device_paired": return "Device paired"
        case "refresh_token_reuse_detected": return "Token reuse detected"
        case "session_revoked": return "Session revoked"
        case "device_revoked": return "Device revoked"
        default: return type.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }

    private func securityTone(_ type: String) -> NexusTone {
        switch type {
        case "login_failed", "login_2fa_failed": return .warning
        case "refresh_token_reuse_detected": return .critical
        default: return .neutral
        }
    }

    // MARK: Inboxes

    @ViewBuilder
    private var unreadList: some View {
        if let threadsError {
            NexusErrorBanner(message: threadsError) { Task { await loadThreads() } }
        } else if let homeThreads {
            let unread = homeThreads.filter { $0.unreadCount > 0 }.prefix(6)
            if unread.isEmpty {
                Text(session.emailAccounts.isEmpty ? "Connect a mailbox in the Inbox tab." : "No unread mail.")
                    .font(.subheadline)
                    .foregroundStyle(NexusColors.secondary)
                    .nexusCard()
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(unread.enumerated()), id: \.element.id) { idx, thread in
                        if idx > 0 { Divider().overlay(NexusColors.hairline) }
                        NavigationLink {
                            ThreadDetailView(threadId: thread.id) { await loadThreads() }
                        } label: {
                            UnreadRow(thread: thread)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .nexusCard(padding: 12)
            }
        } else {
            ProgressView().frame(maxWidth: .infinity).nexusCard()
        }
    }
}

// MARK: - Pieces

private struct QuickTile: View {
    let title: String
    let systemImage: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 10) {
                Image(systemName: systemImage)
                    .font(.title3)
                    .foregroundStyle(NexusColors.violet)
                    .accessibilityHidden(true)
                Text(title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.white)
                    .lineLimit(2)
                    .minimumScaleFactor(0.8)
                    .multilineTextAlignment(.leading)
            }
            .frame(maxWidth: .infinity, minHeight: 72, alignment: .topLeading)
            .nexusCard(radius: 20, padding: 14)
            .contentShape(RoundedRectangle(cornerRadius: 20))
        }
        .buttonStyle(.plain)
    }
}

struct CardHeader: View {
    let title: String
    let systemImage: String
    var trailing: String?

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: systemImage)
                .font(.subheadline)
                .foregroundStyle(NexusColors.secondary)
                .accessibilityHidden(true)
            Text(title)
                .font(NexusFont.display(17, weight: .medium, relativeTo: .headline))
                .foregroundStyle(.white)
            Spacer()
            if let trailing {
                Text(trailing)
                    .font(.caption)
                    .foregroundStyle(NexusColors.secondary)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

private struct CardState: View {
    let text: String
    var onRetry: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(text)
                .font(.subheadline)
                .foregroundStyle(NexusColors.secondary)
            if let onRetry {
                Button("Retry", action: onRetry)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(NexusColors.violet)
                    .frame(minHeight: 44)
            }
        }
        .frame(maxWidth: .infinity, minHeight: 120, alignment: .leading)
    }
}

private struct UnreadRow: View {
    let thread: EmailThreadSummary

    var body: some View {
        HStack(spacing: 12) {
            MailAvatar(name: MailAddress.displayName(thread.participants.first ?? ""), unread: true)
            VStack(alignment: .leading, spacing: 2) {
                HStack {
                    Text(MailAddress.displayName(thread.participants.first ?? "Unknown sender"))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.white)
                        .lineLimit(1)
                    Spacer()
                    Text(MailDate.short(thread.lastMessageAt))
                        .font(.caption)
                        .foregroundStyle(NexusColors.secondary)
                }
                Text(thread.subject.isEmpty ? "(No subject)" : thread.subject)
                    .font(.subheadline)
                    .foregroundStyle(NexusColors.secondary)
                    .lineLimit(1)
            }
        }
        .padding(.vertical, 8)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }
}

// MARK: - Inbox donut

private struct InboxDonutCard: View {
    let threads: [EmailThreadSummary]?
    let error: String?
    let hasAccounts: Bool
    let limit: Int
    let onRetry: () -> Void
    let onOpen: () -> Void

    struct Slice: Identifiable {
        let id: String
        let label: String
        let count: Int
        let color: Color
    }

    private static let categories: [(String, String, Color)] = [
        ("primary", "Primary", NexusColors.violet),
        ("delivery", "Delivery", NexusColors.magenta),
        ("finance", "Finance", NexusColors.pinkMark),
        ("infrastructure", "Infra", NexusColors.lilac),
        ("newsletters", "Newsletters", NexusColors.chartGrayLight)
    ]

    private var slices: [Slice] {
        guard let threads else { return [] }
        return Self.categories.compactMap { key, label, color in
            let n = threads.filter { $0.category == key }.count
            return n > 0 ? Slice(id: key, label: label, count: n, color: color) : nil
        }
    }

    var body: some View {
        Button(action: onOpen) {
            VStack(alignment: .leading, spacing: 12) {
                CardHeader(title: "Inbox by category", systemImage: "chart.pie",
                           trailing: threads.map { $0.count >= limit ? "Newest \(limit)" : "\($0.count) conversations" })
                content
            }
            .nexusCard()
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private var content: some View {
        if let error {
            CardState(text: error, onRetry: onRetry)
        } else if threads == nil {
            ProgressView().frame(maxWidth: .infinity, minHeight: 120)
        } else if slices.isEmpty {
            CardState(text: hasAccounts ? "No conversations in the inbox." : "Connect a mailbox to see this.")
        } else {
            HStack(spacing: 16) {
                donut
                callouts
            }
        }
    }

    private var donut: some View {
        let total = slices.reduce(0) { $0 + $1.count }
        return Chart(slices) { slice in
            SectorMark(angle: .value("Conversations", slice.count), innerRadius: .ratio(0.64), angularInset: 1.5)
                .foregroundStyle(slice.color)
                .cornerRadius(3)
        }
        .chartBackground { _ in
            VStack(spacing: 0) {
                Text("\(total)")
                    .font(NexusFont.display(24, weight: .semibold, relativeTo: .title2))
                    .foregroundStyle(.white)
                Text("total")
                    .font(.caption)
                    .foregroundStyle(NexusColors.secondary)
            }
        }
        .frame(width: 128, height: 128)
        .accessibilityHidden(true)
    }

    private var callouts: some View {
        let total = max(1, slices.reduce(0) { $0 + $1.count })
        return VStack(alignment: .leading, spacing: 8) {
            ForEach(slices) { slice in
                HStack(spacing: 8) {
                    RoundedRectangle(cornerRadius: 2)
                        .fill(slice.color)
                        .frame(width: 10, height: 10)
                        .accessibilityHidden(true)
                    Text(slice.label)
                        .font(.footnote)
                        .foregroundStyle(.white)
                    Spacer(minLength: 4)
                    Text("\(slice.count)")
                        .font(.footnote.weight(.semibold))
                        .monospacedDigit()
                        .foregroundStyle(.white)
                    Text("\(slice.count * 100 / total)%")
                        .font(.caption)
                        .monospacedDigit()
                        .foregroundStyle(NexusColors.secondary)
                        .frame(minWidth: 34, alignment: .trailing)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }
}

// MARK: - PC load

private struct PcLoadCard: View {
    let host: PcHostSummary?
    let analytics: PcAnalyticsResponse?
    let error: String?
    let loaded: Bool
    let onRetry: () -> Void
    let onOpen: () -> Void

    struct Point: Identifiable {
        let id: String
        let at: Date
        let cpu: Double?
        let gpu: Double?
    }

    private var points: [Point] {
        (analytics?.points ?? []).compactMap { b in
            guard !b.isOfflineGap, let at = NexusDateFormat.parse(b.bucketAt) else { return nil }
            if b.cpuPctAvg == nil && b.gpuPctAvg == nil { return nil }
            return Point(id: b.bucketAt, at: at, cpu: b.cpuPctAvg, gpu: b.gpuPctAvg)
        }
    }

    var body: some View {
        Button(action: onOpen) {
            VStack(alignment: .leading, spacing: 12) {
                CardHeader(title: "PC load", systemImage: "cpu", trailing: trailing)
                content
            }
            .nexusCard()
        }
        .buttonStyle(.plain)
    }

    private var trailing: String? {
        guard let host else { return nil }
        if let peak = analytics?.summary.maxCpuPct { return "\(host.hostname), CPU peak \(Int(peak.rounded()))%" }
        return host.hostname
    }

    @ViewBuilder
    private var content: some View {
        if host == nil {
            CardState(text: loaded ? "Pair your PC to see its load." : "Loading...")
        } else if let error {
            CardState(text: error, onRetry: onRetry)
        } else if analytics == nil {
            ProgressView().frame(maxWidth: .infinity, minHeight: 140)
        } else if points.isEmpty {
            CardState(text: "No samples in the last hour.")
        } else {
            chart
            legend
        }
    }

    private var hasGpu: Bool { points.contains { $0.gpu != nil } }

    private var chart: some View {
        Chart {
            ForEach(points.filter { $0.cpu != nil }) { p in
                BarMark(x: .value("Time", p.at), y: .value("CPU", p.cpu ?? 0))
                    .foregroundStyle(NexusColors.violet)
                    .cornerRadius(2)
            }
            if hasGpu {
                ForEach(points.filter { $0.gpu != nil }) { p in
                    LineMark(x: .value("Time", p.at), y: .value("GPU", p.gpu ?? 0), series: .value("Series", "GPU"))
                        .foregroundStyle(NexusColors.pinkMark)
                        .lineStyle(StrokeStyle(lineWidth: 2))
                        .interpolationMethod(.monotone)
                }
            }
        }
        .chartYScale(domain: 0...100)
        .chartYAxis {
            AxisMarks(values: [0, 50, 100]) { v in
                AxisGridLine().foregroundStyle(NexusColors.hairline)
                AxisValueLabel { Text("\(v.as(Int.self) ?? 0)%").foregroundStyle(NexusColors.secondary) }
            }
        }
        .chartXAxis {
            AxisMarks(values: .stride(by: .minute, count: 20)) { _ in
                AxisValueLabel(format: .dateTime.hour().minute()).foregroundStyle(NexusColors.secondary)
            }
        }
        .frame(height: 150)
        .accessibilityLabel("CPU and GPU load over the last hour")
    }

    private var legend: some View {
        HStack(spacing: 16) {
            LegendSwatch(color: NexusColors.violet, label: "CPU average")
            if hasGpu { LegendSwatch(color: NexusColors.pinkMark, label: "GPU", isLine: true) }
        }
    }
}

private struct LegendSwatch: View {
    let color: Color
    let label: String
    var isLine = false

    var body: some View {
        HStack(spacing: 6) {
            RoundedRectangle(cornerRadius: 1.5)
                .fill(color)
                .frame(width: isLine ? 14 : 10, height: isLine ? 3 : 10)
                .accessibilityHidden(true)
            Text(label)
                .font(.caption)
                .foregroundStyle(NexusColors.secondary)
        }
    }
}

// MARK: - Mail per day

private struct MailPerDayCard: View {
    let threads: [EmailThreadSummary]?
    let error: String?
    let limit: Int
    let onRetry: () -> Void
    let onOpen: () -> Void

    struct Day: Identifiable {
        var id: Date { day }
        let day: Date
        let read: Int
        let unread: Int
        var total: Int { read + unread }
    }

    private var days: [Day] {
        let cal = Calendar.current
        let today = cal.startOfDay(for: Date())
        let dated = (threads ?? []).compactMap { t in NexusDateFormat.parse(t.lastMessageAt).map { (cal.startOfDay(for: $0), t.unreadCount > 0) } }
        return (0..<7).reversed().compactMap { offset in
            guard let day = cal.date(byAdding: .day, value: -offset, to: today) else { return nil }
            let onDay = dated.filter { $0.0 == day }
            let unread = onDay.filter { $0.1 }.count
            return Day(day: day, read: onDay.count - unread, unread: unread)
        }
    }

    /// The fetch is capped; when the oldest fetched conversation is newer than the window start, older days are incomplete.
    private var isPartial: Bool {
        guard let threads, threads.count >= limit,
              let oldest = threads.compactMap({ NexusDateFormat.parse($0.lastMessageAt) }).min(),
              let start = Calendar.current.date(byAdding: .day, value: -6, to: Calendar.current.startOfDay(for: Date()))
        else { return false }
        return oldest > start
    }

    var body: some View {
        Button(action: onOpen) {
            VStack(alignment: .leading, spacing: 12) {
                CardHeader(title: "Mail per day", systemImage: "chart.bar", trailing: "Last 7 days")
                content
            }
            .nexusCard()
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private var content: some View {
        let days = self.days
        if let error {
            CardState(text: error, onRetry: onRetry)
        } else if threads == nil {
            ProgressView().frame(maxWidth: .infinity, minHeight: 140)
        } else if days.allSatisfy({ $0.total == 0 }) {
            CardState(text: "No conversations in the last 7 days.")
        } else {
            chart(days)
            HStack(spacing: 16) {
                LegendSwatch(color: NexusColors.chartGrayLight, label: "Unread")
                LegendSwatch(color: NexusColors.chartGray, label: "Read")
                Spacer()
            }
            Text(isPartial ? "Conversations by last activity. Only the newest \(limit) were counted, so earlier days are incomplete."
                           : "Conversations by last activity.")
                .font(.caption)
                .foregroundStyle(NexusColors.secondary)
        }
    }

    private func chart(_ days: [Day]) -> some View {
        // only the single tallest day is lilac; a tie goes to the most recent day
        let peak = days.last(where: { $0.total == days.map(\.total).max() })?.day
        return Chart {
            ForEach(days) { d in
                let isPeak = d.day == peak
                BarMark(x: .value("Day", d.day, unit: .day), y: .value("Unread", d.unread))
                    .foregroundStyle(isPeak ? NexusColors.lilac : NexusColors.chartGrayLight)
                BarMark(x: .value("Day", d.day, unit: .day), y: .value("Read", d.read))
                    .foregroundStyle(isPeak ? NexusColors.lilac.opacity(0.6) : NexusColors.chartGray)
            }
        }
        .chartXAxis {
            AxisMarks(values: .stride(by: .day)) { _ in
                AxisValueLabel(format: .dateTime.weekday(.abbreviated), centered: true).foregroundStyle(NexusColors.secondary)
            }
        }
        .chartYAxis {
            AxisMarks { _ in
                AxisGridLine().foregroundStyle(NexusColors.hairline)
                AxisValueLabel().foregroundStyle(NexusColors.secondary)
            }
        }
        .frame(height: 150)
        .accessibilityElement()
        .accessibilityLabel(days.map { "\($0.day.formatted(.dateTime.weekday(.wide))): \($0.unread) unread, \($0.read) read" }.joined(separator: "; "))
    }
}

/// The owner's picture from Profile settings, or their initial.
struct ProfileAvatar: View {
    @EnvironmentObject private var session: AppSessionStore

    var body: some View {
        Group {
            if let data = session.avatarImageData, let image = UIImage(data: data) {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                Text(String(session.currentUser?.displayName.first ?? "N").uppercased())
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(NexusColors.violet)
            }
        }
        .frame(width: 32, height: 32)
        .clipShape(Circle())
        .accessibilityLabel("Signed in as \(session.currentUser?.displayName ?? "owner")")
    }
}
