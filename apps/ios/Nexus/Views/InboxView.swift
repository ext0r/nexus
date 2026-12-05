import SwiftUI

struct InboxView: View {
    @EnvironmentObject private var session: AppSessionStore

    @State private var selectedCategory = "all"
    @State private var searchText = ""
    @State private var showingImapSheet = false
    @State private var oauthError: String?
    @State private var showingCompose = false
    @State private var didSend = false
    @State private var showingSent = false
    @State private var pendingDelete: EmailThreadSummary?
    @Environment(\.openURL) private var openURL

    private let categories = [
        ("all", "All"),
        ("primary", "Primary"),
        ("delivery", "Delivery"),
        ("finance", "Finance"),
        ("infrastructure", "Infra"),
        ("newsletters", "Newsletters")
    ]

    private func refresh() async {
        await session.refreshInbox(category: selectedCategory, query: searchText)
    }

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
                                ThreadDetailView(threadId: thread.id) { await refresh() }
                            } label: {
                                threadRow(thread)
                            }
                            .listRowBackground(Color(hex: 0x0B0B0B))
                            .swipeActions(edge: .trailing) {
                                Button("Delete") { pendingDelete = thread }
                                    .tint(NexusColors.criticalDot)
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
                                Button(thread.isStarred ? "Unstar" : "Star") {
                                    Task {
                                        _ = try? await session.api.updateThreadFlags(threadId: thread.id, isStarred: !thread.isStarred)
                                        await refresh()
                                    }
                                }
                                .tint(NexusColors.warningDot)
                            }
                        }
                    }
                }
                .confirmationDialog(
                    "Delete this conversation?",
                    isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }),
                    titleVisibility: .visible,
                    presenting: pendingDelete
                ) { thread in
                    Button("Move to Trash", role: .destructive) {
                        Task {
                            do {
                                try await session.api.deleteThread(threadId: thread.id)
                                await refresh()
                            } catch {
                                session.inboxError = error.localizedDescription
                            }
                        }
                    }
                    Button("Cancel", role: .cancel) {}
                } message: { _ in
                    Text("It moves to the Gmail or Outlook trash.")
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
                    Button { showingCompose = true } label: {
                        Image(systemName: "square.and.pencil")
                            .frame(minWidth: 44, minHeight: 44)
                    }
                    .accessibilityLabel("New email")
                }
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
            // the alert waits for the sheet to close; presenting both at once drops the alert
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
    @Environment(\.dismiss) private var dismiss
    let threadId: String
    /// Refreshes the inbox list with its current filter after a flag change or delete.
    var onChanged: () async -> Void = {}

    @State private var detail: EmailThreadDetailResponse?
    @State private var errorMsg: String?
    @State private var actionError: String?
    @State private var showingReply = false
    @State private var confirmingDelete = false
    @State private var didSend = false
    @State private var showingSent = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let actionError {
                    NexusErrorBanner(message: actionError)
                }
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
                            EmailBodyView(message: msg)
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
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if detail != nil {
                    Button { showingReply = true } label: {
                        Image(systemName: "arrowshape.turn.up.left")
                            .frame(minWidth: 44, minHeight: 44)
                    }
                    .accessibilityLabel("Reply")
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                if let thread = detail?.thread {
                    Menu {
                        Button { flag(isStarred: !thread.isStarred) } label: {
                            Label(thread.isStarred ? "Unstar" : "Star", systemImage: thread.isStarred ? "star.slash" : "star")
                        }
                        Button { flag(isRead: false) } label: {
                            Label("Mark Unread", systemImage: "envelope.badge")
                        }
                        Button { flag(isArchived: true) } label: {
                            Label("Archive", systemImage: "archivebox")
                        }
                        Button(role: .destructive) { confirmingDelete = true } label: {
                            Label("Delete", systemImage: "trash")
                        }
                    } label: {
                        Image(systemName: "ellipsis.circle")
                            .frame(minWidth: 44, minHeight: 44)
                    }
                    .accessibilityLabel("Thread actions")
                }
            }
        }
        .confirmationDialog("Delete this conversation?", isPresented: $confirmingDelete, titleVisibility: .visible) {
            Button("Move to Trash", role: .destructive) { deleteThread() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("It moves to the Gmail or Outlook trash.")
        }
        .sheet(isPresented: $showingReply, onDismiss: {
            if didSend { didSend = false; showingSent = true }
        }) {
            if let detail {
                ComposeMailSheet(
                    replyToThreadId: threadId,
                    to: MailAddress.bare(detail.messages.last?.fromAddr ?? ""),
                    subject: MailAddress.replySubject(detail.thread.subject)
                ) { didSend = true }
            }
        }
        .alert("Reply sent", isPresented: $showingSent) {
            Button("OK", role: .cancel) {}
        }
        .task {
            do {
                detail = try await session.api.fetchThreadDetail(threadId: threadId)
            } catch {
                errorMsg = error.localizedDescription
            }
        }
    }

    private func flag(isRead: Bool? = nil, isStarred: Bool? = nil, isArchived: Bool? = nil) {
        actionError = nil
        Task {
            do {
                let thread = try await session.api.updateThreadFlags(
                    threadId: threadId, isRead: isRead, isStarred: isStarred, isArchived: isArchived)
                if let current = detail {
                    detail = EmailThreadDetailResponse(thread: thread, messages: current.messages)
                }
                await onChanged()
                // archived or marked unread: done with this thread, back to the list
                if isArchived == true || isRead == false { dismiss() }
            } catch {
                actionError = error.localizedDescription
            }
        }
    }

    private func deleteThread() {
        actionError = nil
        Task {
            do {
                try await session.api.deleteThread(threadId: threadId)
                await onChanged()
                dismiss()
            } catch {
                actionError = error.localizedDescription
            }
        }
    }
}

enum MailAddress {
    /// "Ann <ann@x.com>" -> "ann@x.com"; the send endpoint only takes bare addresses.
    static func bare(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if let open = trimmed.lastIndex(of: "<"), let close = trimmed.lastIndex(of: ">"), open < close {
            return String(trimmed[trimmed.index(after: open)..<close]).trimmingCharacters(in: .whitespaces)
        }
        return trimmed
    }

    /// Comma or semicolon separated field -> bare addresses, blanks dropped.
    static func list(_ raw: String) -> [String] {
        raw.split(whereSeparator: { $0 == "," || $0 == ";" }).map { bare(String($0)) }.filter { !$0.isEmpty }
    }

    static func replySubject(_ subject: String) -> String {
        subject.lowercased().hasPrefix("re:") ? subject : "Re: \(subject)"
    }
}

/// New email or reply. Nothing is sent until the user taps Send.
struct ComposeMailSheet: View {
    @EnvironmentObject private var session: AppSessionStore
    @Environment(\.dismiss) private var dismiss

    let replyToThreadId: String?
    let onSent: () async -> Void

    @State private var accountId = ""
    @State private var to: String
    @State private var cc = ""
    @State private var subject: String
    @State private var bodyText = ""
    @State private var isSending = false
    @State private var errorMsg: String?

    init(replyToThreadId: String? = nil, to: String = "", subject: String = "", onSent: @escaping () async -> Void) {
        self.replyToThreadId = replyToThreadId
        self.onSent = onSent
        _to = State(initialValue: to)
        _subject = State(initialValue: subject)
    }

    /// IMAP accounts are read-only; only Gmail and Outlook can send.
    private var sendableAccounts: [EmailAccountSummary] {
        session.emailAccounts.filter { $0.provider == "gmail" || $0.provider == "outlook" }
    }

    var body: some View {
        NavigationStack {
            Form {
                if let errorMsg {
                    Section {
                        NexusErrorBanner(message: errorMsg)
                    }
                }

                if replyToThreadId == nil {
                    Section("From") {
                        if sendableAccounts.isEmpty {
                            Text("Connect a Gmail or Outlook account to send email.")
                                .font(.subheadline)
                                .foregroundStyle(NexusColors.textSecondary)
                        } else {
                            Picker("From", selection: $accountId) {
                                ForEach(sendableAccounts) { account in
                                    Text(account.emailAddress).tag(account.id)
                                }
                            }
                        }
                    }
                }

                Section("Recipients") {
                    TextField("To (comma separated)", text: $to)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.emailAddress)
                    TextField("Cc (optional)", text: $cc)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.emailAddress)
                }

                Section("Subject") {
                    TextField("Subject", text: $subject)
                }

                Section("Message") {
                    TextEditor(text: $bodyText)
                        .frame(minHeight: 200)
                }
            }
            .scrollContentBackground(.hidden)
            .background(Color(hex: 0x090909))
            .navigationTitle(replyToThreadId == nil ? "New Email" : "Reply")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(isSending ? "Sending..." : "Send") {
                        Task { await send() }
                    }
                    .disabled(isSending)
                }
            }
            .onAppear {
                if accountId.isEmpty { accountId = sendableAccounts.first?.id ?? "" }
            }
        }
    }

    private func send() async {
        errorMsg = nil
        let toList = MailAddress.list(to)
        guard !toList.isEmpty else {
            errorMsg = "Add at least one recipient."
            return
        }
        if replyToThreadId == nil && accountId.isEmpty {
            errorMsg = "Choose a Gmail or Outlook account to send from."
            return
        }
        isSending = true
        defer { isSending = false }
        do {
            try await session.api.sendMail(
                accountId: replyToThreadId == nil ? accountId : nil,
                replyToThreadId: replyToThreadId,
                to: toList,
                cc: MailAddress.list(cc),
                subject: subject.trimmingCharacters(in: .whitespacesAndNewlines),
                body: bodyText
            )
            await onSent()
            dismiss()
        } catch {
            errorMsg = error.localizedDescription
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
