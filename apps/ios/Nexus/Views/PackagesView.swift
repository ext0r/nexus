import SwiftUI

struct PackagesView: View {
    @EnvironmentObject private var session: AppSessionStore
    @State private var showingAddSheet = false

    var body: some View {
        NavigationStack {
            List {
                if let err = session.packagesError {
                    NexusErrorBanner(message: err) {
                        Task { await session.refreshPackages() }
                    }
                    .listRowBackground(Color(hex: 0x090909))
                }

                if session.isLoadingPackages && session.packages.isEmpty {
                    ProgressView("Loading packages...")
                        .listRowBackground(Color(hex: 0x090909))
                } else if session.packages.isEmpty {
                    NexusEmptyCard(
                        title: "No Packages Tracked",
                        message: "Add a tracking number with + or let Nexus auto-detect shipments from your synced emails.",
                        systemImage: "shippingbox"
                    )
                    .listRowBackground(Color(hex: 0x090909))
                    .listRowSeparator(.hidden)
                } else {
                    ForEach(session.packages) { pkg in
                        NavigationLink {
                            PackageDetailView(packageId: pkg.id)
                        } label: {
                            packageRow(pkg)
                        }
                        .listRowBackground(Color(hex: 0x0B0B0B))
                    }
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(Color(hex: 0x090909))
            .navigationTitle("Packages")
            .refreshable {
                await session.refreshPackages()
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        showingAddSheet = true
                    } label: {
                        Image(systemName: "plus")
                            .frame(minWidth: 44, minHeight: 44)
                    }
                    .accessibilityLabel("Add package tracking")
                }
            }
            .sheet(isPresented: $showingAddSheet) {
                AddPackageSheet {
                    await session.refreshPackages()
                }
            }
        }
    }

    private func packageRow(_ pkg: PackageSummary) -> some View {
        let isDelivered = pkg.status == "delivered"
        let style: FlowFinAvatarStyle = isDelivered ? .emerald : (pkg.trackingSource == "email_parsed" ? .violet : .blue)
        return HStack(spacing: 12) {
            FlowFinRowAvatar(systemImage: "shippingbox", style: style)

            VStack(alignment: .leading, spacing: 4) {
                Text(pkg.customLabel ?? pkg.carrierName)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(NexusColors.textPrimary)
                Text("ID: \(pkg.trackingNumber)")
                    .font(.caption.monospaced())
                    .foregroundStyle(NexusColors.textMuted)
                    .lineLimit(1)
                FlowFinCategoryChip(text: pkg.trackingSource == "email_parsed" ? "Email-tracked" : pkg.carrierName)
            }
            Spacer()
            FlowFinStatusBadge(
                label: pkg.status.replacingOccurrences(of: "_", with: " ").capitalized,
                isPrimary: isDelivered
            )
        }
        .padding(.vertical, 6)
    }
}

struct PackageDetailView: View {
    @EnvironmentObject private var session: AppSessionStore
    let packageId: String

    @State private var detail: PackageDetailResponse?
    @State private var errorMsg: String?
    @State private var isRefreshing = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let errorMsg {
                    NexusErrorBanner(message: errorMsg)
                } else if let detail {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Text(detail.package.customLabel ?? detail.package.carrierName)
                                .font(.title3.weight(.semibold))
                                .foregroundStyle(NexusColors.textPrimary)
                            Spacer()
                            FlowFinStatusBadge(
                                label: detail.package.status.replacingOccurrences(of: "_", with: " ").capitalized,
                                isPrimary: detail.package.status == "delivered"
                            )
                        }
                        Text(detail.package.trackingNumber)
                            .font(.footnote.monospaced())
                            .foregroundStyle(NexusColors.textSecondary)
                            .textSelection(.enabled)
                        Text(detail.package.trackingSource == "email_parsed"
                             ? "Source: Email-parsed (Amazon does not expose a free public TBA API)"
                             : "Source: Direct Carrier API (\(detail.package.carrierName))")
                            .font(.caption)
                            .foregroundStyle(NexusColors.textMuted)
                    }
                    .padding(14)
                    .background(Color(hex: 0x0B0B0B))
                    .overlay(
                        RoundedRectangle(cornerRadius: 12)
                            .strokeBorder(Color(hex: 0x262626), lineWidth: 1)
                    )
                    .clipShape(RoundedRectangle(cornerRadius: 12))

                    Text("TRACKING EVENTS")
                        .font(.caption.weight(.semibold))
                        .tracking(0.8)
                        .foregroundStyle(NexusColors.textMuted)

                    if detail.events.isEmpty {
                        NexusEmptyCard(
                            title: "No Carrier Scans Yet",
                            message: "Waiting for the next carrier poll or email delivery update.",
                            systemImage: "clock"
                        )
                    } else {
                        ForEach(detail.events) { ev in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(ev.description)
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(NexusColors.textPrimary)
                                HStack {
                                    Text(NexusDateFormat.shortTime(ev.occurredAt))
                                    if let loc = ev.location {
                                        Text("| \(loc)")
                                    }
                                }
                                .font(.caption)
                                .foregroundStyle(NexusColors.textMuted)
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
                    }
                } else {
                    ProgressView("Loading shipment timeline...")
                        .frame(maxWidth: .infinity, minHeight: 160)
                }
            }
            .padding(16)
        }
        .background(Color(hex: 0x090909))
        .navigationTitle("Shipment")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button(isRefreshing ? "Updating..." : "Refresh") {
                    Task {
                        isRefreshing = true
                        defer { isRefreshing = false }
                        _ = try? await session.api.refreshPackage(id: packageId)
                        detail = try? await session.api.fetchPackageDetail(id: packageId)
                    }
                }
                .disabled(isRefreshing)
                .frame(minWidth: 44, minHeight: 44)
            }
        }
        .task {
            do {
                detail = try await session.api.fetchPackageDetail(id: packageId)
            } catch {
                errorMsg = error.localizedDescription
            }
        }
    }
}

struct AddPackageSheet: View {
    @EnvironmentObject private var session: AppSessionStore
    @Environment(\.dismiss) private var dismiss

    let onAdded: () async -> Void

    @State private var trackingNumber = ""
    @State private var customLabel = ""
    @State private var isSaving = false
    @State private var errorMsg: String?

    var body: some View {
        NavigationStack {
            Form {
                if let errorMsg {
                    Section {
                        NexusErrorBanner(message: errorMsg)
                    }
                }

                Section("Shipment") {
                    TextField("Tracking number", text: $trackingNumber)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                    TextField("Label (optional, e.g. GPU Waterblock)", text: $customLabel)
                }
            }
            .scrollContentBackground(.hidden)
            .background(Color(hex: 0x090909))
            .navigationTitle("Add Package")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(isSaving ? "Adding..." : "Track") {
                        Task { await add() }
                    }
                    .disabled(isSaving)
                }
            }
        }
    }

    private func add() async {
        errorMsg = nil
        let cleanNum = trackingNumber.trimmingCharacters(in: .whitespacesAndNewlines)
        guard cleanNum.count >= 6 else {
            errorMsg = "Enter a valid tracking number (at least 6 characters)."
            return
        }
        isSaving = true
        defer { isSaving = false }
        do {
            _ = try await session.api.addPackage(
                trackingNumber: cleanNum,
                customLabel: customLabel.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    ? nil
                    : customLabel.trimmingCharacters(in: .whitespacesAndNewlines)
            )
            await onAdded()
            dismiss()
        } catch {
            errorMsg = error.localizedDescription
        }
    }
}
