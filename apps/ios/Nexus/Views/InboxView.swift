import SwiftUI

struct InboxView: View {
    @EnvironmentObject private var session: AppSessionStore

    @State private var selectedCategory = "all"
    @State private var searchText = ""
    @State private var showingImapSheet = false
    @State private var oauthError: String?
    @Environment(\.openURL) private var openURL

    private let categories = [
        ("all", "All"),
        ("primary", "Primary"),
        ("delivery", "Delivery"),
        ("finance", "Finance"),
        ("infrastructure", "Infra")
    ]

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(categories, id: \.0) { key, label in
                            Button {
                                selectedCategory = key
                                Task { await session.refreshInbox(category: key, query: searchText) }
                            } label: {
                                Text(label)
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(selectedCategory == key ? NexusColors.pillActiveFg : NexusColors.textSecondary)
                                    .padding(.horizontal, 14)
                                    .frame(minHeight: 36)
                                    .background(selectedCategory == key ? NexusColors.pillActiveBg : Color(hex: 0x0B0B0B))
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 8)
                                            .strokeBorder(selectedCategory == key ? NexusColors.pillActiveBg : Color(hex: 0x262626), lineWidth: 1)
                                    )
                                    .clipShape(RoundedRectangle(cornerRadius: 8))
                            }
                            .frame(minHeight: 44)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 6)
                }

                if let err = session.inboxError {
                    NexusErrorBanner(message: err) {
                        Task { await session.refreshInbox(category: selectedCategory, query: searchText) }
                    }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 8)
                }

                List {
                    if session.isLoadingInbox && session.threads.isEmpty {
                        ProgressView("Syncing mailbox threads...")
                            .listRowBackground(Color(hex: 0x090909))
                    } else if session.threads.isEmpty {
                        NexusEmptyCard(
                            title: session.emailAccounts.isEmpty ? "No Mailboxes Connected" : "Inbox Empty",
                            message: session.emailAccounts.isEmpty
                                ? "Tap + to connect an IMAP mailbox, Gmail, or Microsoft Graph account."
                                : "No synced threads match this filter.",
                            systemImage: "tray"
                        )
                        .listRowBackground(Color(hex: 0x090909))
                        .listRowSeparator(.hidden)
                    } else {
                        ForEach(session.threads) { thread in
                            NavigationLink {
                                ThreadDetailView(threadId: thread.id)
                            } label: {
                                threadRow(thread)
                            }
                            .listRowBackground(Color(hex: 0x0B0B0B))
                            .swipeActions(edge: .trailing) {
                                Button("Archive") {
                                    Task {
                                        _ = try? await session.api.updateThreadFlags(threadId: thread.id, isArchived: true)
                                        await session.refreshInbox(category: selectedCategory, query: searchText)
                                    }
                                }
                                .tint(NexusColors.accent)
                            }
                            .swipeActions(edge: .leading) {
                                Button(thread.unreadCount > 0 ? "Mark Read" : "Mark Unread") {
                                    Task {
                                        _ = try? await session.api.updateThreadFlags(
                                            threadId: thread.id,
                                            isRead: thread.unreadCount > 0
                                        )
                                        await session.refreshInbox(category: selectedCategory, query: searchText)
                                    }
                                }
                                .tint(NexusColors.infoText)
                            }
                        }
                    }
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
                .background(Color(hex: 0x090909))
                .searchable(text: $searchText, prompt: "Search emails")
                .onSubmit(of: .search) {
                    Task { await session.refreshInbox(category: selectedCategory, query: searchText) }
                }
                .refreshable {
                    await session.refreshInbox(category: selectedCategory, query: searchText)
                }
            }
            .background(Color(hex: 0x090909))
            .navigationTitle("Inbox")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button("Connect Gmail") { connect("gmail") }
                        Button("Connect Outlook") { connect("outlook") }
                        Button("Connect IMAP") { showingImapSheet = true }
                    } label: {
                        Image(systemName: "plus")
                            .frame(minWidth: 44, minHeight: 44)
                    }
                    .accessibilityLabel("Connect a mail account")
                }
            }
            .alert("Could not start sign-in", isPresented: Binding(get: { oauthError != nil }, set: { if !$0 { oauthError = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(oauthError ?? "")
            }
            .sheet(isPresented: $showingImapSheet) {
                ConnectImapSheet {
                    await session.refreshInbox(category: selectedCategory, query: searchText)
                }
            }
        }
    }

    /// Add as many Gmail and Outlook accounts as you like; each sign-in adds one.
    private func connect(_ provider: String) {
        Task {
            do { openURL(try await session.api.startMailOAuth(provider: provider)) }
            catch { oauthError = error.localizedDescription }
        }
    }

    private func avatarStyleFor(_ category: String) -> FlowFinAvatarStyle {
        switch category {
        case "finance": return .emerald
        case "delivery": return .blue
        case "infrastructure": return .teal
        default: return .violet
        }
    }

    private func threadRow(_ thread: EmailThreadSummary) -> some View {
        HStack(alignment: .top, spacing: 12) {
            FlowFinRowAvatar(
                systemImage: thread.category == "delivery" ? "shippingbox" : "envelope",
                style: avatarStyleFor(thread.category)
            )

            VStack(alignment: .leading, spacing: 5) {
                HStack {
                    Text(thread.participants.first ?? "Unknown sender")
                        .font(.subheadline.weight(thread.unreadCount > 0 ? .semibold : .regular))
                        .foregroundStyle(NexusColors.textPrimary)
                        .lineLimit(1)
                    Spacer()
                    Text(NexusDateFormat.shortTime(thread.lastMessageAt))
                        .font(.caption2)
                        .foregroundStyle(NexusColors.textMuted)
                }

                Text(thread.subject)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(NexusColors.textPrimary)
                    .lineLimit(1)

                HStack {
                    FlowFinCategoryChip(text: thread.category.capitalized)
                    Spacer()
                    if thread.unreadCount > 0 {
                        FlowFinStatusBadge(label: "\(thread.unreadCount) New", isPrimary: true)
                    }
                }
            }
        }
        .padding(.vertical, 6)
    }
}

struct ThreadDetailView: View {
    @EnvironmentObject private var session: AppSessionStore
    let threadId: String

    @State private var detail: EmailThreadDetailResponse?
    @State private var errorMsg: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let errorMsg {
                    NexusErrorBanner(message: errorMsg)
                } else if let detail {
                    Text(detail.thread.subject)
                        .font(.title3.weight(.semibold))
                        .foregroundStyle(NexusColors.textPrimary)

                    ForEach(detail.messages) { msg in
                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                Text(msg.fromAddr)
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(NexusColors.textPrimary)
                                Spacer()
                                Text(NexusDateFormat.shortTime(msg.receivedAt))
                                    .font(.caption2)
                                    .foregroundStyle(NexusColors.textMuted)
                            }
                            Divider().overlay(NexusColors.border)
                            Text(msg.bodyText.isEmpty ? "(No plain-text preview)" : msg.bodyText)
                                .font(.footnote)
                                .foregroundStyle(NexusColors.textSecondary)
                                .textSelection(.enabled)
                        }
                        .padding(14)
                        .background(Color(hex: 0x0B0B0B))
                        .overlay(
                            RoundedRectangle(cornerRadius: 12)
                                .strokeBorder(Color(hex: 0x262626), lineWidth: 1)
                        )
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                    }
                } else {
                    ProgressView("Loading thread...")
                        .frame(maxWidth: .infinity, minHeight: 160)
                }
            }
            .padding(16)
        }
        .background(Color(hex: 0x090909))
        .navigationBarTitleDisplayMode(.inline)
        .task {
            do {
                detail = try await session.api.fetchThreadDetail(threadId: threadId)
            } catch {
                errorMsg = error.localizedDescription
            }
        }
    }
}

struct ConnectImapSheet: View {
    @EnvironmentObject private var session: AppSessionStore
    @Environment(\.dismiss) private var dismiss

    let onConnected: () async -> Void

    @State private var emailAddress = ""
    @State private var displayName = ""
    @State private var host = ""
    @State private var port = "993"
    @State private var username = ""
    @State private var password = ""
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

                Section("Account") {
                    TextField("Email address", text: $emailAddress)
                        .textInputAutocapitalization(.never)
                        .keyboardType(.emailAddress)
                    TextField("Label (e.g. Personal)", text: $displayName)
                }

                Section("IMAP Server") {
                    TextField("Host (e.g. imap.gmail.com)", text: $host)
                        .textInputAutocapitalization(.never)
                    TextField("Port", text: $port)
                        .keyboardType(.numberPad)
                    TextField("IMAP Username", text: $username)
                        .textInputAutocapitalization(.never)
                    SecureField("App Password", text: $password)
                }
            }
            .scrollContentBackground(.hidden)
            .background(Color(hex: 0x090909))
            .navigationTitle("Connect IMAP")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(isSaving ? "Saving..." : "Connect") {
                        Task { await save() }
                    }
                    .disabled(isSaving)
                }
            }
        }
    }

    private func save() async {
        errorMsg = nil
        guard !emailAddress.isEmpty, !host.isEmpty, !username.isEmpty, !password.isEmpty,
              let portInt = Int(port), portInt > 0 else {
            errorMsg = "Fill out all IMAP connection fields."
            return
        }
        isSaving = true
        defer { isSaving = false }
        do {
            _ = try await session.api.connectImapAccount(
                emailAddress: emailAddress.trimmingCharacters(in: .whitespaces),
                displayName: displayName.isEmpty ? emailAddress : displayName,
                host: host.trimmingCharacters(in: .whitespaces),
                port: portInt,
                secure: portInt == 993,
                username: username.trimmingCharacters(in: .whitespaces),
                password: password
            )
            await onConnected()
            dismiss()
        } catch {
            errorMsg = error.localizedDescription
        }
    }
}
