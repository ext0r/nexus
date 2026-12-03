import SwiftUI

struct OverviewView: View {
    @EnvironmentObject private var session: AppSessionStore
    @Binding var selectedTab: Int

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(greetingText)
                            .font(.subheadline)
                            .foregroundStyle(NexusColors.textSecondary)
                        Text(session.currentUser?.displayName ?? "XTor")
                            .font(.largeTitle.weight(.bold))
                            .foregroundStyle(NexusColors.textPrimary)
                    }
                    .padding(.top, 6)

                    if let err = session.overviewError {
                        NexusErrorBanner(message: err) {
                            Task { await session.refreshOverview() }
                        }
                    }

                    statusStripCard

                    LazyVGrid(columns: [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)], spacing: 12) {
                        Button {
                            selectedTab = 1
                        } label: {
                            overviewTile(
                                title: "UNREAD MAIL",
                                value: "\(session.unreadMailCount)",
                                caption: "\(session.emailAccounts.count) accounts",
                                tone: session.unreadMailCount > 0 ? .warning : .healthy
                            )
                        }
                        .buttonStyle(.plain)

                        Button {
                            selectedTab = 2
                        } label: {
                            overviewTile(
                                title: "ACTIVE PACKAGES",
                                value: "\(session.activePackageCount)",
                                caption: "\(session.packages.count) total tracked",
                                tone: .neutral
                            )
                        }
                        .buttonStyle(.plain)

                        Button {
                            selectedTab = 3
                        } label: {
                            overviewTile(
                                title: "WINDOWS PC",
                                value: pcHeadlineValue,
                                caption: session.pcHosts.first?.hostname ?? "Not paired yet",
                                tone: pcTone
                            )
                        }
                        .buttonStyle(.plain)

                        Button {
                            selectedTab = 3
                        } label: {
                            overviewTile(
                                title: "XCC FLEET",
                                value: xccHeadlineValue,
                                caption: "\(session.xccNodes.count) nodes paired",
                                tone: xccTone
                            )
                        }
                        .buttonStyle(.plain)
                    }

                    if let status = session.publicStatus {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("SERVICE HEALTH")
                                .font(.caption.weight(.semibold))
                                .tracking(0.8)
                                .foregroundStyle(NexusColors.textMuted)

                            ForEach(status.components) { comp in
                                HStack {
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
                                .background(NexusColors.surface)
                                .overlay(
                                    RoundedRectangle(cornerRadius: 10)
                                        .strokeBorder(NexusColors.border, lineWidth: 1)
                                )
                                .clipShape(RoundedRectangle(cornerRadius: 10))
                            }
                        }
                    } else if session.isLoadingOverview {
                        ProgressView("Checking backend status...")
                            .frame(maxWidth: .infinity, minHeight: 100)
                    }
                }
                .padding(16)
            }
            .background(NexusColors.canvas)
            .navigationTitle("Nexus")
            .navigationBarTitleDisplayMode(.inline)
            .refreshable {
                await session.refreshAll()
            }
        }
    }

    private var greetingText: String {
        let hour = Calendar.current.component(.hour, from: Date())
        if hour < 12 { return "Good morning," }
        if hour < 18 { return "Good afternoon," }
        return "Good evening,"
    }

    private var statusStripCard: some View {
        HStack {
            VStack(alignment: .leading, spacing: 4) {
                Text("CENTRAL VPS STATUS")
                    .font(.system(size: 10, weight: .semibold))
                    .tracking(0.8)
                    .foregroundStyle(NexusColors.textMuted)
                Text(session.publicStatus?.overallLabel ?? "Checking...")
                    .font(.headline)
                    .foregroundStyle(NexusColors.textPrimary)
            }
            Spacer()
            if session.realtime.isConnected {
                StatusPill(label: "Live WSS", tone: .healthy)
            } else {
                StatusPill(label: "HTTPS", tone: .neutral)
            }
        }
        .padding(16)
        .background(NexusColors.surface)
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(NexusColors.border, lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 14))
    }

    private func overviewTile(title: String, value: String, caption: String, tone: NexusTone) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 5) {
                Circle().fill(tone.dot).frame(width: 6, height: 6)
                Text(title)
                    .font(.system(size: 10, weight: .semibold))
                    .tracking(0.8)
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
        .frame(maxWidth: .infinity, minHeight: 96, alignment: .leading)
        .background(tone.cardBg)
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(tone.cardBorder, lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    private var pcHeadlineValue: String {
        guard let host = session.pcHosts.first else { return "Unpaired" }
        return host.status.capitalized
    }

    private var pcTone: NexusTone {
        guard let host = session.pcHosts.first else { return .neutral }
        return NexusTone.fromNodeStatus(host.status)
    }

    private var xccHeadlineValue: String {
        if session.xccNodes.isEmpty { return "Unpaired" }
        let online = session.xccNodes.filter { $0.status == "online" }.count
        return "\(online)/\(session.xccNodes.count) Up"
    }

    private var xccTone: NexusTone {
        if session.xccNodes.isEmpty { return .neutral }
        if session.xccNodes.contains(where: { $0.status == "critical" || $0.status == "offline" }) {
            return .critical
        }
        if session.xccNodes.contains(where: { $0.status == "degraded" }) {
            return .warning
        }
        return .healthy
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
