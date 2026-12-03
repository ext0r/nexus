import SwiftUI

struct OverviewView: View {
    @EnvironmentObject private var session: AppSessionStore
    @Binding var selectedTab: Int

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

                            Text("\(greetingText) \(session.currentUser?.displayName ?? "XTor")")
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
                                    caption: "\(session.packages.count) total tracked",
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
            }
        }
    }

    private var greetingText: String {
        let hour = Calendar.current.component(.hour, from: Date())
        if hour < 12 { return "Good morning," }
        if hour < 18 { return "Good afternoon," }
        return "Good evening,"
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
                            .overlay(
                                Capsule()
                                    .strokeBorder(Color(hex: 0x33353D), lineWidth: 1)
                            )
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
                            .overlay(
                                Capsule()
                                    .strokeBorder(Color(hex: 0x33353D), lineWidth: 1)
                            )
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
                        .overlay(
                            Circle()
                                .strokeBorder(Color(hex: 0x3A3C44), lineWidth: 1)
                        )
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
