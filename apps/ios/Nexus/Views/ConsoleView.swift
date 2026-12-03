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
                    .listRowBackground(NexusColors.canvas)
                }

                Section("Notifications") {
                    if session.notifications.isEmpty {
                        Text("No notifications recorded yet.")
                            .font(.subheadline)
                            .foregroundStyle(NexusColors.textMuted)
                            .listRowBackground(NexusColors.surface)
                    } else {
                        ForEach(session.notifications.prefix(12)) { item in
                            VStack(alignment: .leading, spacing: 4) {
                                HStack {
                                    Text(item.title)
                                        .font(.subheadline.weight(item.readAt == nil ? .semibold : .regular))
                                        .foregroundStyle(NexusColors.textPrimary)
                                    Spacer()
                                    if item.readAt == nil {
                                        Circle()
                                            .fill(NexusColors.accentText)
                                            .frame(width: 7, height: 7)
                                    }
                                }
                                Text(item.body)
                                    .font(.caption)
                                    .foregroundStyle(NexusColors.textSecondary)
                                Text(NexusDateFormat.shortTime(item.createdAt))
                                    .font(.caption2)
                                    .foregroundStyle(NexusColors.textMuted)
                            }
                            .padding(.vertical, 2)
                            .listRowBackground(NexusColors.surface)
                        }

                        if session.unreadNotificationCount > 0 {
                            Button("Mark All Notifications Read") {
                                Task {
                                    try? await session.api.markAllNotificationsRead()
                                    await session.refreshConsole()
                                }
                            }
                            .foregroundStyle(NexusColors.accentText)
                            .listRowBackground(NexusColors.surface)
                        }
                    }
                }

                Section("Security and Registered Devices") {
                    Button {
                        showingPairSheet = true
                    } label: {
                        Label("Generate Agent Pairing Code", systemImage: "qrcode")
                            .foregroundStyle(NexusColors.pillActiveBg)
                    }
                    .listRowBackground(NexusColors.surface)

                    ForEach(session.devices) { device in
                        HStack {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(device.name)
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(NexusColors.textPrimary)
                                Text("\(device.platform) | Last seen \(NexusDateFormat.shortTime(device.lastSeenAt))")
                                    .font(.caption)
                                    .foregroundStyle(NexusColors.textMuted)
                            }
                            Spacer()
                            Text(device.revokedAt == nil ? "Active" : "Revoked")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(device.revokedAt == nil ? NexusColors.pillActiveFg : NexusColors.textMuted)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 4)
                                .background(device.revokedAt == nil ? NexusColors.pillActiveBg : NexusColors.surfaceElevated)
                                .clipShape(Capsule())
                        }
                        .listRowBackground(NexusColors.surface)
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
                        .listRowBackground(NexusColors.surface)

                    Button("Enable Local Alert Previews") {
                        Task {
                            await session.realtime.requestLocalNotificationPermission()
                        }
                    }
                    .foregroundStyle(NexusColors.textPrimary)
                    .listRowBackground(NexusColors.surface)

                    HStack {
                        Text("Server")
                            .foregroundStyle(NexusColors.textSecondary)
                        Spacer()
                        Text(session.serverURL)
                            .font(.caption.monospaced())
                            .foregroundStyle(NexusColors.textMuted)
                            .lineLimit(1)
                    }
                    .listRowBackground(NexusColors.surface)

                    Button("Sign Out", role: .destructive) {
                        Task { await session.signOut() }
                    }
                    .listRowBackground(NexusColors.surface)
                }
            }
            .scrollContentBackground(.hidden)
            .background(NexusColors.canvas)
            .navigationTitle("Console")
            .refreshable {
                await session.refreshConsole()
            }
            .sheet(isPresented: $showingPairSheet) {
                PairAgentSheet(pairingResult: $pairingResult)
            }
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
            .background(NexusColors.canvas)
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
