import SwiftUI

struct OverviewView: View {
    @EnvironmentObject private var session: AppSessionStore
    @Binding var selectedTab: Int

    @State private var auditEvents: [SecurityAuditEvent] = []
    @State private var auditError: String?
    @State private var briefing: NotificationItem?
    @State private var briefingLoaded = false
    @State private var briefingError: String?
    @State private var askedSummary: String?
    @State private var isAskingSummary = false

    var body: some View {
        NavigationStack {
            ZStack {
                LiLiBackdropView()

                ScrollView {
                    VStack(spacing: 18) {
                        VStack(spacing: 6) {
                            Text("Nexus Control Plane")
                                .font(.caption)
                                .foregroundStyle(NexusColors.textMuted)
                                .padding(.bottom, 4)

                            Text(greetingLine)
                                .font(.title3.weight(.light))
                                .foregroundStyle(Color(hex: 0x9EA1AB))

                            Text("Command center status")
                                .font(.title2.weight(.semibold))
                                .foregroundStyle(NexusColors.textPrimary)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.top, 8)

                        if let err = session.overviewError {
                            NexusErrorBanner(message: err) {
                                Task { await session.refreshOverview() }
                            }
                        }

                        liliLauncherCard

                        LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
                            Button {
                                selectedTab = 1
                            } label: {
                                summaryTile(
                                    title: "UNREAD MAIL",
                                    value: "\(session.unreadMailCount)",
                                    caption: "\(session.emailAccounts.count) mailboxes",
                                    systemImage: "envelope.fill",
                                    style: .blue
                                )
                            }
                            .buttonStyle(.plain)

                            Button {
                                selectedTab = 2
                            } label: {
                                summaryTile(
                                    title: "PACKAGES",
                                    value: "\(session.activePackageCount)",
                                    caption: nextEtaCaption,
                                    systemImage: "shippingbox.fill",
                                    style: .violet
                                )
                            }
                            .buttonStyle(.plain)

                            Button {
                                selectedTab = 3
                            } label: {
                                summaryTile(
                                    title: "WINDOWS PC",
                                    value: pcHeadlineValue,
                                    caption: session.pcHosts.first?.hostname ?? "Not paired yet",
                                    systemImage: "desktopcomputer",
                                    style: .emerald
                                )
                            }
                            .buttonStyle(.plain)

                            Button {
                                selectedTab = 3
                            } label: {
                                summaryTile(
                                    title: "XCC FLEET",
                                    value: xccHeadlineValue,
                                    caption: "\(session.xccNodes.count) nodes paired",
                                    systemImage: "server.rack",
                                    style: .teal
                                )
                            }
                            .buttonStyle(.plain)
                        }

                        todaySummarySection

                        securitySection

                        if let status = session.publicStatus {
                            VStack(alignment: .leading, spacing: 10) {
                                Text("SYSTEM SURFACES")
                                    .font(.system(size: 10, weight: .semibold))
                                    .tracking(1.6)
                                    .foregroundStyle(NexusColors.textMuted)

                                ForEach(status.components) { comp in
                                    HStack(spacing: 12) {
                                        Circle()
                                            .fill(NexusTone.fromNodeStatus(comp.status).dot)
                                            .frame(width: 7, height: 7)
                                            .accessibilityHidden(true)

                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(comp.name)
                                                .font(.subheadline.weight(.medium))
                                                .foregroundStyle(NexusColors.textPrimary)
                                            Text(comp.note)
                                                .font(.caption)
                                                .foregroundStyle(NexusColors.textMuted)
                                                .lineLimit(1)
                                        }
                                        Spacer()
                                        StatusPill(
                                            label: formattedComponentState(comp.status),
                                            tone: NexusTone.fromNodeStatus(comp.status)
                                        )
                                    }
                                    .padding(12)
                                    .background(NexusColors.liliTile)
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 12)
                                            .strokeBorder(NexusColors.liliTileBorder, lineWidth: 1)
                                    )
                                    .clipShape(RoundedRectangle(cornerRadius: 12))
                                }
                            }
                            .padding(.top, 4)
                        } else if session.isLoadingOverview {
                            ProgressView("Checking backend status...")
                                .frame(maxWidth: .infinity, minHeight: 100)
                        }
                    }
                    .padding(16)
                }
            }
            .navigationTitle("Overview")
            .navigationBarTitleDisplayMode(.inline)
            .refreshable {
                await session.refreshAll()
                await loadHomeExtras()
            }
            .task {
                await loadHomeExtras()
            }
        }
    }

    private var greetingLine: String {
        let hour = Calendar.current.component(.hour, from: Date())
        let greeting = hour < 12 ? "Good morning" : (hour < 18 ? "Good afternoon" : "Good evening")
        guard let name = session.currentUser?.displayName, !name.isEmpty else { return greeting }
        return "\(greeting), \(name)"
    }

    /// Earliest carrier ETA among packages still on the way.
    private var nextEtaCaption: String {
        let etas = session.packages
            .filter { $0.status != "delivered" && !$0.isArchived }
            .compactMap { NexusDateFormat.parse($0.estimatedDeliveryAt) }
        guard let next = etas.min() else {
            return session.activePackageCount == 0 ? "\(session.packages.count) total tracked" : "No ETA yet"
        }
        return "Next: \(next.formatted(date: .abbreviated, time: .omitted))"
    }

    private func loadHomeExtras() async {
        do {
            auditEvents = try await session.api.listSecurityAudit(limit: 5)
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

    private func askForSummary() {
        isAskingSummary = true
        Task {
            do {
                let reply = try await session.api.chat([ChatTurn(role: "user", content: "Summarize what needs my attention today.")])
                askedSummary = reply.reply
            } catch {
                briefingError = error.localizedDescription
            }
            isAskingSummary = false
        }
    }

    private func sectionHeader(_ title: String) -> some View {
        Text(title)
            .font(.system(size: 10, weight: .semibold))
            .tracking(1.6)
            .foregroundStyle(NexusColors.textMuted)
    }

    private var todaySummarySection: some View {
        VStack(alignment: .leading, spacing: 10) {
            sectionHeader("TODAY'S SUMMARY")

            VStack(alignment: .leading, spacing: 10) {
                if let briefing {
                    Text(briefing.body)
                        .font(.subheadline)
                        .foregroundStyle(NexusColors.textPrimary)
                        .textSelection(.enabled)
                    Text(NexusDateFormat.shortTime(briefing.createdAt))
                        .font(.caption)
                        .foregroundStyle(NexusColors.textMuted)
                } else if let askedSummary {
                    Text(askedSummary)
                        .font(.subheadline)
                        .foregroundStyle(NexusColors.textPrimary)
                        .textSelection(.enabled)
                } else if !briefingLoaded {
                    ProgressView()
                } else {
                    Text("Your first briefing arrives at 8:00.")
                        .font(.subheadline)
                        .foregroundStyle(NexusColors.textSecondary)
                    Button { askForSummary() } label: {
                        Label(isAskingSummary ? "Asking Nexus..." : "Ask Nexus for today's summary", systemImage: "sparkles")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(NexusColors.textPrimary)
                            .padding(.horizontal, 12)
                            .frame(minHeight: 36)
                            .nexusGlass()
                    }
                    .buttonStyle(.plain)
                    .frame(minHeight: 44)
                    .disabled(isAskingSummary)
                }
                if let briefingError {
                    Text(briefingError)
                        .font(.caption)
                        .foregroundStyle(NexusColors.criticalText)
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(NexusColors.liliTile)
            .overlay(
                RoundedRectangle(cornerRadius: 12)
                    .strokeBorder(NexusColors.liliTileBorder, lineWidth: 1)
            )
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
    }

    private var securitySection: some View {
        VStack(alignment: .leading, spacing: 10) {
            sectionHeader("RECENT SECURITY EVENTS")

            if let auditError {
                Text(auditError)
                    .font(.caption)
                    .foregroundStyle(NexusColors.criticalText)
            } else if auditEvents.isEmpty {
                Text("No security events yet.")
                    .font(.caption)
                    .foregroundStyle(NexusColors.textMuted)
            }

            ForEach(auditEvents) { event in
                Button {
                    selectedTab = 4
                } label: {
                    HStack(spacing: 12) {
                        Circle()
                            .fill(securityTone(event.eventType).dot)
                            .frame(width: 7, height: 7)
                            .accessibilityHidden(true)

                        VStack(alignment: .leading, spacing: 2) {
                            Text(securityLabel(event.eventType))
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(NexusColors.textPrimary)
                            Text([NexusDateFormat.shortTime(event.createdAt), event.ipAddress].compactMap { $0 }.joined(separator: " · "))
                                .font(.caption)
                                .foregroundStyle(NexusColors.textMuted)
                                .lineLimit(1)
                        }
                        Spacer()
                        if securityTone(event.eventType) != .neutral {
                            StatusPill(label: "Warning", tone: securityTone(event.eventType))
                        }
                    }
                    .padding(12)
                    .background(NexusColors.liliTile)
                    .overlay(
                        RoundedRectangle(cornerRadius: 12)
                            .strokeBorder(NexusColors.liliTileBorder, lineWidth: 1)
                    )
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                }
                .buttonStyle(.plain)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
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

    private var liliLauncherCard: some View {
        let tone = NexusTone.fromNodeStatus(session.publicStatus?.overallStatus == "operational" ? "operational" : (session.publicStatus?.overallStatus == "major_outage" ? "outage" : "degraded"))

        return VStack(alignment: .leading, spacing: 20) {
            HStack {
                HStack(spacing: 8) {
                    Circle()
                        .fill(tone.dot)
                        .frame(width: 7, height: 7)
                        .accessibilityHidden(true)
                    Text("Service status: \(session.publicStatus?.overallLabel ?? "Checking...")")
                        .font(.subheadline)
                        .foregroundStyle(NexusColors.textSecondary)
                }
                Spacer()
                Text(session.realtime.isConnected ? "WSS Live" : "HTTPS")
                    .font(.caption2.monospaced())
                    .foregroundStyle(NexusColors.textMuted)
            }

            HStack {
                HStack(spacing: 8) {
                    Button {
                        selectedTab = 3
                    } label: {
                        Label("Fleet", systemImage: "waveform.path.ecg")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(NexusColors.textPrimary)
                            .padding(.horizontal, 12)
                            .frame(minHeight: 36)
                            .nexusGlass()
                    }
                    .frame(minHeight: 44)

                    Button {
                        selectedTab = 4
                    } label: {
                        Label("Security", systemImage: "lock.shield")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(NexusColors.textPrimary)
                            .padding(.horizontal, 12)
                            .frame(minHeight: 36)
                            .nexusGlass()
                    }
                    .frame(minHeight: 44)
                }

                Spacer()

                Button {
                    selectedTab = 4
                } label: {
                    Image(systemName: "arrow.right")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(NexusColors.textPrimary)
                        .frame(width: 44, height: 44)
                        .nexusGlass()
                }
                .accessibilityLabel("Open Console")
            }
        }
        .padding(16)
        .background(NexusColors.liliLauncher)
        .clipShape(RoundedRectangle(cornerRadius: 16))
    }

    private func summaryTile(
        title: String,
        value: String,
        caption: String,
        systemImage: String,
        style: FlowFinAvatarStyle
    ) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                FlowFinRowAvatar(systemImage: systemImage, style: style)
                Spacer()
                Text(title)
                    .font(.system(size: 10, weight: .semibold))
                    .tracking(1.0)
                    .foregroundStyle(NexusColors.textMuted)
            }
            Text(value)
                .font(.title2.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(NexusColors.textPrimary)
                .lineLimit(1)
            Text(caption)
                .font(.caption)
                .foregroundStyle(NexusColors.textMuted)
                .lineLimit(1)
        }
        .padding(14)
        .frame(maxWidth: .infinity, minHeight: 110, alignment: .leading)
        .background(Color(hex: 0x0B0B0B))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(Color(hex: 0x262626), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    private var pcHeadlineValue: String {
        guard let host = session.pcHosts.first else { return "Unpaired" }
        return host.status.capitalized
    }

    private var xccHeadlineValue: String {
        if session.xccNodes.isEmpty { return "Unpaired" }
        let online = session.xccNodes.filter { $0.status == "online" }.count
        return "\(online)/\(session.xccNodes.count) Up"
    }

    private func formattedComponentState(_ state: String) -> String {
        switch state {
        case "operational": return "Operational"
        case "degraded": return "Degraded"
        case "outage": return "Outage"
        default: return "Not Monitored"
        }
    }
}
