import SwiftUI
import UIKit

struct ConsoleView: View {
    @EnvironmentObject private var session: AppSessionStore

    @State private var showingPairSheet = false
    @State private var pairingResult: PairingInitResponse?

    var body: some View {
        NavigationStack {
            List {
                if let err = session.consoleError {
                    NexusErrorBanner(message: err) {
                        Task { await session.refreshConsole() }
                    }
                    .listRowBackground(Color(hex: 0x090909))
                }

                Section {
                    HStack(spacing: 10) {
                        flowKpiCard(
                            label: "Sessions",
                            value: "\(session.sessions.count)",
                            valueColor: NexusColors.healthyText,
                            icon: "arrow.up.right",
                            style: .emerald
                        )
                        flowKpiCard(
                            label: "Devices",
                            value: "\(session.devices.count)",
                            valueColor: NexusColors.infoText,
                            icon: "iphone",
                            style: .blue
                        )
                        flowKpiCard(
                            label: "Nodes",
                            value: "\(session.pcHosts.count + session.xccNodes.count)",
                            valueColor: NexusColors.accentText,
                            icon: "server.rack",
                            style: .violet
                        )
                    }
                    .listRowInsets(EdgeInsets(top: 6, leading: 0, bottom: 6, trailing: 0))
                    .listRowBackground(Color(hex: 0x090909))
                }

                Section("Recent Notifications") {
                    if session.notifications.isEmpty {
                        Text("No notifications recorded yet.")
                            .font(.subheadline)
                            .foregroundStyle(NexusColors.textMuted)
                            .listRowBackground(Color(hex: 0x0B0B0B))
                    } else {
                        ForEach(session.notifications.prefix(12)) { item in
                            HStack(spacing: 12) {
                                FlowFinRowAvatar(
                                    systemImage: item.readAt == nil ? "bell.badge" : "bell",
                                    style: item.priority == "high" || item.priority == "critical" ? .violet : .blue
                                )
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(item.title)
                                        .font(.subheadline.weight(item.readAt == nil ? .semibold : .regular))
                                        .foregroundStyle(NexusColors.textPrimary)
                                    Text(item.body)
                                        .font(.caption)
                                        .foregroundStyle(NexusColors.textSecondary)
                                        .lineLimit(2)
                                    HStack(spacing: 8) {
                                        FlowFinCategoryChip(text: item.category.replacingOccurrences(of: "_", with: " "))
                                        Text(NexusDateFormat.shortTime(item.createdAt))
                                            .font(.caption2)
                                            .foregroundStyle(NexusColors.textMuted)
                                    }
                                }
                                Spacer()
                                FlowFinStatusBadge(label: item.readAt == nil ? "Unread" : "Read", isPrimary: item.readAt == nil)
                            }
                            .padding(.vertical, 4)
                            .listRowBackground(Color(hex: 0x0B0B0B))
                        }

                        if session.unreadNotificationCount > 0 {
                            Button("Mark All Notifications Read") {
                                Task {
                                    try? await session.api.markAllNotificationsRead()
                                    await session.refreshConsole()
                                }
                            }
                            .foregroundStyle(NexusColors.accentText)
                            .listRowBackground(Color(hex: 0x0B0B0B))
                        }
                    }
                }

                Section("Registered Devices") {
                    Button {
                        showingPairSheet = true
                    } label: {
                        Label("Generate Agent Pairing Code", systemImage: "qrcode")
                            .foregroundStyle(NexusColors.pillActiveBg)
                    }
                    .listRowBackground(Color(hex: 0x0B0B0B))

                    ForEach(session.devices) { device in
                        HStack(spacing: 12) {
                            FlowFinRowAvatar(
                                systemImage: device.platform == "ios" ? "iphone" : (device.platform == "xcc_agent" ? "server.rack" : "desktopcomputer"),
                                style: avatarStyle(for: device.platform)
                            )
                            VStack(alignment: .leading, spacing: 3) {
                                Text(device.name)
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(NexusColors.textPrimary)
                                Text("ID: \(device.id.prefix(8)) | \(NexusDateFormat.shortTime(device.lastSeenAt))")
                                    .font(.caption.monospaced())
                                    .foregroundStyle(NexusColors.textMuted)
                                FlowFinCategoryChip(text: device.platform)
                            }
                            Spacer()
                            FlowFinStatusBadge(label: device.revokedAt == nil ? "Active" : "Revoked", isPrimary: device.revokedAt == nil)
                        }
                        .padding(.vertical, 4)
                        .listRowBackground(Color(hex: 0x0B0B0B))
                        .swipeActions {
                            if device.revokedAt == nil {
                                Button("Revoke", role: .destructive) {
                                    Task {
                                        try? await session.api.revokeDevice(id: device.id)
                                        await session.refreshConsole()
                                    }
                                }
                            }
                        }
                    }
                }

                Section("Security Settings") {
                    Toggle("Require Face ID on Launch", isOn: $session.biometricLockEnabled)
                        .listRowBackground(Color(hex: 0x0B0B0B))

                    Button("Enable Local Alert Previews") {
                        Task {
                            await session.realtime.requestLocalNotificationPermission()
                        }
                    }
                    .foregroundStyle(NexusColors.textPrimary)
                    .listRowBackground(Color(hex: 0x0B0B0B))

                    HStack {
                        Text("Server")
                            .foregroundStyle(NexusColors.textSecondary)
                        Spacer()
                        Text(session.serverURL)
                            .font(.caption.monospaced())
                            .foregroundStyle(NexusColors.textMuted)
                            .lineLimit(1)
                    }
                    .listRowBackground(Color(hex: 0x0B0B0B))

                    Button("Sign Out", role: .destructive) {
                        Task { await session.signOut() }
                    }
                    .listRowBackground(Color(hex: 0x0B0B0B))
                }
            }
            .scrollContentBackground(.hidden)
            .background(Color(hex: 0x090909))
            .navigationTitle("Console")
            .refreshable {
                await session.refreshConsole()
            }
            .sheet(isPresented: $showingPairSheet) {
                PairAgentSheet(pairingResult: $pairingResult)
            }
        }
    }

    private func flowKpiCard(
        label: String,
        value: String,
        valueColor: Color,
        icon: String,
        style: FlowFinAvatarStyle
    ) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            FlowFinRowAvatar(systemImage: icon, style: style)
            Text(label)
                .font(.caption2)
                .foregroundStyle(NexusColors.textMuted)
            Text(value)
                .font(.title3.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(valueColor)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(hex: 0x0B0B0B))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .strokeBorder(Color(hex: 0x262626), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 10))
    }

    private func avatarStyle(for platform: String) -> FlowFinAvatarStyle {
        switch platform {
        case "ios": return .blue
        case "windows_agent": return .emerald
        case "xcc_agent": return .teal
        default: return .violet
        }
    }
}

struct PairAgentSheet: View {
    @EnvironmentObject private var session: AppSessionStore
    @Environment(\.dismiss) private var dismiss

    @Binding var pairingResult: PairingInitResponse?

    @State private var name = "XTor Workstation"
    @State private var platform = "windows_agent"
    @State private var isGenerating = false
    @State private var errorMsg: String?

    private let platforms = [
        ("windows_agent", "Windows Monitoring Agent"),
        ("xcc_agent", "XCC Linux Node Agent"),
        ("windows_desktop", "Windows Desktop Client")
    ]

    var body: some View {
        NavigationStack {
            Form {
                if let errorMsg {
                    Section {
                        NexusErrorBanner(message: errorMsg)
                    }
                }

                Section("Device Details") {
                    TextField("Device Name", text: $name)
                    Picker("Platform", selection: $platform) {
                        ForEach(platforms, id: \.0) { key, label in
                            Text(label).tag(key)
                        }
                    }
                }

                if let result = pairingResult {
                    Section("Single-Use Code (Expires in 5m)") {
                        Text(result.pairingCode)
                            .font(.title2.monospaced().weight(.bold))
                            .foregroundStyle(NexusColors.healthyText)
                            .textSelection(.enabled)

                        Button("Copy Pairing Code") {
                            UIPasteboard.general.string = result.pairingCode
                        }
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(Color(hex: 0x090909))
            .navigationTitle("Pair Agent")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(isGenerating ? "Generating..." : "Generate") {
                        Task { await generate() }
                    }
                    .disabled(isGenerating)
                }
            }
        }
    }

    private func generate() async {
        errorMsg = nil
        isGenerating = true
        defer { isGenerating = false }
        do {
            pairingResult = try await session.api.initPairing(
                name: name.trimmingCharacters(in: .whitespacesAndNewlines),
                platform: platform
            )
            await session.refreshConsole()
        } catch {
            errorMsg = error.localizedDescription
        }
    }
}
