import SwiftUI

/// The Inbox chips. Each maps to a real query on the threads API; For You also drops newsletters on the client.
enum InboxFilter: String, CaseIterable, Identifiable {
    case all, forYou, needsReply, starred, newsletters, archived
    var id: String { rawValue }

    var label: String {
        switch self {
        case .all: return "All"
        case .forYou: return "For You"
        case .needsReply: return "Needs Reply"
        case .starred: return "Starred"
        case .newsletters: return "Newsletters"
        case .archived: return "Archived"
        }
    }

    var emptyMessage: String {
        switch self {
        case .all: return "No synced conversations match."
        case .forYou: return "No unread mail outside newsletters."
        case .needsReply: return "Nobody is waiting on a reply."
        case .starred: return "No starred conversations."
        case .newsletters: return "No newsletters."
        case .archived: return "No archived conversations."
        }
    }
}

struct InboxView: View {
    @EnvironmentObject private var session: AppSessionStore

    @State private var filter: InboxFilter = .all
    @State private var accountId: String?
    @State private var searchText = ""
    @State private var showingImapSheet = false
    @State private var oauthError: String?
    @State private var showingCompose = false
    @State private var didSend = false
    @State private var showingSent = false
    @State private var pendingDelete: EmailThreadSummary?
    @Environment(\.openURL) private var openURL

    private func refresh() async {
        await session.refreshInbox(
            category: filter == .newsletters ? "newsletters" : nil,
            query: searchText,
            accountId: accountId,
            unreadOnly: filter == .forYou,
            starredOnly: filter == .starred,
            needsReply: filter == .needsReply,
            archived: filter == .archived
        )
    }

    private var visibleThreads: [EmailThreadSummary] {
        filter == .forYou ? session.threads.filter { $0.category != "newsletters" } : session.threads
    }

    private var sections: [(String, [EmailThreadSummary])] {
        let threads = visibleThreads
        let pinned = threads.filter(\.isStarred)
        let rest = threads.filter { !$0.isStarred }
        let today = rest.filter { NexusDateFormat.parse($0.lastMessageAt).map(Calendar.current.isDateInToday) ?? false }
        let earlier = rest.filter { !(NexusDateFormat.parse($0.lastMessageAt).map(Calendar.current.isDateInToday) ?? false) }
        return [("Pinned", pinned), ("Today", today), ("Earlier", earlier)].filter { !$0.1.isEmpty }
    }

    var body: some View {
        NavigationStack {
            List {
                chipsRow

                if let err = session.inboxError {
                    NexusErrorBanner(message: err) { Task { await refresh() } }
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                }

                if session.isLoadingInbox && session.threads.isEmpty {
                    ProgressView("Syncing mailbox threads...")
                        .frame(maxWidth: .infinity, minHeight: 120)
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                } else if visibleThreads.isEmpty && session.inboxError == nil {
                    NexusEmptyCard(
                        title: session.emailAccounts.isEmpty ? "No Mailboxes Connected" : "Nothing Here",
                        message: session.emailAccounts.isEmpty
                            ? "Tap + to connect an IMAP mailbox, Gmail, or Microsoft Graph account."
                            : filter.emptyMessage,
                        systemImage: "tray"
                    )
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
                } else {
                    ForEach(sections, id: \.0) { title, threads in
                        Section {
                            ForEach(threads) { thread in
                                threadLink(thread)
                            }
                        } header: {
                            Text(title)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(NexusColors.secondary)
                                .textCase(nil)
                        }
                    }
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(NexusColors.stage.ignoresSafeArea())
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
            .searchable(text: $searchText, prompt: "Search emails")
            .onSubmit(of: .search) { Task { await refresh() } }
            .refreshable { await refresh() }
            .navigationTitle("Inbox")
            .navigationBarTitleDisplayMode(.large)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { accountMenu }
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
                ConnectImapSheet { await refresh() }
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

    private var accountMenu: some View {
        Menu {
            Picker("Account", selection: $accountId) {
                Text("All accounts").tag(String?.none)
                ForEach(session.emailAccounts) { account in
                    Text(account.emailAddress).tag(Optional(account.id))
                }
            }
        } label: {
            Label(accountLabel, systemImage: "person.crop.circle")
                .labelStyle(.titleAndIcon)
                .font(.subheadline)
                .lineLimit(1)
                .frame(minHeight: 44)
        }
        .accessibilityLabel("Account filter: \(accountLabel)")
        .onChange(of: accountId) { _, _ in Task { await refresh() } }
    }

    private var accountLabel: String {
        guard let accountId, let account = session.emailAccounts.first(where: { $0.id == accountId }) else { return "All accounts" }
        return account.displayName.isEmpty ? account.emailAddress : account.displayName
    }

    private var chipsRow: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(InboxFilter.allCases) { item in
                    let active = filter == item
                    Button {
                        filter = item
                        Task { await refresh() }
                    } label: {
                        Text(item.label)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(active ? NexusColors.stage : .white)
                            .padding(.horizontal, 14)
                            .frame(minHeight: 36)
                            .background(active ? Color.white : NexusColors.card, in: Capsule())
                            .overlay(Capsule().strokeBorder(active ? Color.white : NexusColors.hairline, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    .frame(minHeight: 44)
                    .accessibilityAddTraits(active ? .isSelected : [])
                }
            }
            .padding(.horizontal, 16)
        }
        .listRowInsets(EdgeInsets())
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
    }

    private func threadLink(_ thread: EmailThreadSummary) -> some View {
        NavigationLink {
            ThreadDetailView(threadId: thread.id) { await refresh() }
        } label: {
            InboxRow(thread: thread)
        }
        .listRowBackground(NexusColors.stage)
        .listRowSeparatorTint(NexusColors.hairline)
        .swipeActions(edge: .trailing) {
            Button("Delete", systemImage: "trash") { pendingDelete = thread }
                .tint(NexusColors.criticalDot)
            if thread.isArchived {
                Button("Move to Inbox", systemImage: "tray.and.arrow.up") {
                    Task {
                        _ = try? await session.api.updateThreadFlags(threadId: thread.id, isArchived: false)
                        await refresh()
                    }
                }
                .tint(Color(hex: 0x5B47D6))
            } else {
                Button("Archive", systemImage: "archivebox") {
                    Task {
                        _ = try? await session.api.updateThreadFlags(threadId: thread.id, isArchived: true)
                        await refresh()
                    }
                }
                .tint(Color(hex: 0x5B47D6))
            }
        }
        .swipeActions(edge: .leading) {
            Button(thread.unreadCount > 0 ? "Mark Read" : "Mark Unread",
                   systemImage: thread.unreadCount > 0 ? "envelope.open" : "envelope.badge") {
                Task {
                    _ = try? await session.api.updateThreadFlags(threadId: thread.id, isRead: thread.unreadCount > 0)
                    await refresh()
                }
            }
            .tint(Color(hex: 0x2563EB))
            Button(thread.isStarred ? "Unstar" : "Star", systemImage: thread.isStarred ? "star.slash" : "star") {
                Task {
                    _ = try? await session.api.updateThreadFlags(threadId: thread.id, isStarred: !thread.isStarred)
                    await refresh()
                }
            }
            .tint(Color(hex: 0xB45309))
        }
    }

    /// Add as many Gmail and Outlook accounts as you like; each sign-in adds one.
    private func connect(_ provider: String) {
        Task {
            do { openURL(try await session.api.startMailOAuth(provider: provider)) }
            catch { oauthError = error.localizedDescription }
        }
    }
}

/// Initial avatar (no photos exist); the small dot marks unread.
struct MailAvatar: View {
    let name: String
    var unread = false
    var size: CGFloat = 40

    var body: some View {
        Text(initial)
            .font(.headline)
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(Color(hex: 0x2A2533), in: Circle())
            .overlay(alignment: .topLeading) {
                if unread {
                    Circle()
                        .fill(NexusColors.violet)
                        .frame(width: 11, height: 11)
                        .overlay(Circle().strokeBorder(NexusColors.stage, lineWidth: 2))
                        .offset(x: -2, y: -2)
                }
            }
            .accessibilityHidden(true)
    }

    private var initial: String {
        let letter = name.trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: "\"'<"))).first
        return letter.map { String($0).uppercased() } ?? "?"
    }
}

private struct InboxRow: View {
    let thread: EmailThreadSummary

    var body: some View {
        let sender = MailAddress.displayName(thread.participants.first ?? "Unknown sender")
        HStack(alignment: .top, spacing: 12) {
            MailAvatar(name: sender, unread: thread.unreadCount > 0)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline) {
                    Text(sender)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.white)
                        .lineLimit(1)
                    Spacer(minLength: 8)
                    Text(MailDate.short(thread.lastMessageAt))
                        .font(.caption)
                        .foregroundStyle(NexusColors.secondary)
                }
                Text(thread.subject.isEmpty ? "(No subject)" : thread.subject)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(.white)
                    .lineLimit(1)
                HStack(spacing: 6) {
                    Text(thread.snippet)
                        .font(.subheadline)
                        .foregroundStyle(NexusColors.secondary)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    if thread.isStarred {
                        Image(systemName: "star.fill")
                            .font(.caption)
                            .foregroundStyle(NexusColors.violet)
                            .accessibilityLabel("Starred")
                    }
                    if thread.messageCount > 1 {
                        Text("\(thread.messageCount)")
                            .font(.caption2.weight(.semibold))
                            .monospacedDigit()
                            .foregroundStyle(.white)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(NexusColors.hairline, in: Capsule())
                            .accessibilityLabel("\(thread.messageCount) messages")
                    }
                }
            }
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
        .accessibilityHint(thread.unreadCount > 0 ? "Unread" : "")
    }
}

enum MailDate {
    /// Time for today, "Dec 3" this year, a short date before that.
    static func short(_ iso: String?) -> String {
        guard let d = NexusDateFormat.parse(iso) else { return "" }
        let cal = Calendar.current
        if cal.isDateInToday(d) { return d.formatted(date: .omitted, time: .shortened) }
        if cal.isDate(d, equalTo: Date(), toGranularity: .year) { return d.formatted(.dateTime.month(.abbreviated).day()) }
        return d.formatted(date: .numeric, time: .omitted)
    }
}

/// The reader: system toolbar actions, the AI Conversation Summary card, then one card per message.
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
            VStack(alignment: .leading, spacing: 16) {
                if let actionError {
                    NexusErrorBanner(message: actionError)
                }
                if let errorMsg {
                    NexusErrorBanner(message: errorMsg) { Task { await load() } }
                } else if let detail {
                    Text(detail.thread.subject.isEmpty ? "(No subject)" : detail.thread.subject)
                        .font(NexusFont.display(28, weight: .semibold, relativeTo: .title))
                        .foregroundStyle(.white)
                        .accessibilityAddTraits(.isHeader)

                    ConversationSummaryCard(threadId: threadId)

                    ForEach(detail.messages) { msg in
                        MessageCard(message: msg)
                    }

                    footer
                } else {
                    ProgressView("Loading thread...")
                        .frame(maxWidth: .infinity, minHeight: 160)
                }
            }
            .padding(16)
        }
        .background(NexusColors.stage.ignoresSafeArea())
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let thread = detail?.thread {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button { flag(isArchived: !thread.isArchived) } label: {
                        Image(systemName: thread.isArchived ? "tray.and.arrow.up" : "archivebox")
                    }
                    .accessibilityLabel(thread.isArchived ? "Move to Inbox" : "Archive")

                    Button { flag(isStarred: !thread.isStarred) } label: {
                        Image(systemName: thread.isStarred ? "star.fill" : "star")
                    }
                    .accessibilityLabel(thread.isStarred ? "Unstar" : "Star")

                    Button { showingReply = true } label: {
                        Image(systemName: "arrowshape.turn.up.left")
                    }
                    .accessibilityLabel("Reply")

                    moreMenu(label: Image(systemName: "ellipsis.circle"))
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
        .task { await load() }
    }

    private func load() async {
        do {
            detail = try await session.api.fetchThreadDetail(threadId: threadId)
            errorMsg = nil
        } catch {
            errorMsg = error.localizedDescription
        }
    }

    private func moreMenu<L: View>(label: L) -> some View {
        Menu {
            Button { flag(isRead: false) } label: {
                Label("Mark Unread", systemImage: "envelope.badge")
            }
            Button(role: .destructive) { confirmingDelete = true } label: {
                Label("Delete", systemImage: "trash")
            }
        } label: {
            label
        }
        .accessibilityLabel("More actions")
    }

    private var footer: some View {
        HStack(spacing: 12) {
            Button { showingReply = true } label: {
                Label("Reply", systemImage: "arrowshape.turn.up.left")
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.bordered)
            .tint(.white)

            moreMenu(label:
                Label("More", systemImage: "ellipsis")
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity, minHeight: 44)
            )
            .buttonStyle(.bordered)
            .tint(.white)
        }
        .padding(.top, 4)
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

/// AI summary of the open conversation. Runs on open (owner's choice; the server caches it).
/// Hidden when the server has no AI configured; static placeholder lines while loading.
struct ConversationSummaryCard: View {
    @EnvironmentObject private var session: AppSessionStore
    let threadId: String

    private enum Phase { case loading, loaded(String), failed, hidden }
    @State private var phase: Phase = .loading

    var body: some View {
        Group {
            if case .hidden = phase {
                EmptyView()
            } else {
                VStack(alignment: .leading, spacing: 10) {
                    Label("Conversation Summary", systemImage: "text.quote")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(NexusColors.secondary)
                        .accessibilityAddTraits(.isHeader)
                    content
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(NexusColors.card, in: RoundedRectangle(cornerRadius: 16))
                .overlay(
                    RoundedRectangle(cornerRadius: 16)
                        .strokeBorder(
                            LinearGradient(colors: [NexusColors.summaryBlue, NexusColors.pinkMark],
                                           startPoint: .leading, endPoint: .trailing),
                            lineWidth: 1.5)
                )
            }
        }
        .task(id: threadId) { await load() }
    }

    @ViewBuilder
    private var content: some View {
        switch phase {
        case .loading:
            VStack(alignment: .leading, spacing: 8) {
                ForEach([1.0, 0.92, 0.6], id: \.self) { w in
                    GeometryReader { geo in
                        RoundedRectangle(cornerRadius: 4)
                            .fill(NexusColors.hairline)
                            .frame(width: geo.size.width * w, height: 12)
                    }
                    .frame(height: 12)
                }
            }
            .accessibilityElement()
            .accessibilityLabel("Summarizing the conversation")
        case .loaded(let text):
            Text(text)
                .font(.subheadline)
                .foregroundStyle(.white)
                .textSelection(.enabled)
        case .failed:
            HStack {
                Text("Summary unavailable")
                    .font(.subheadline)
                    .foregroundStyle(NexusColors.secondary)
                Spacer()
                Button("Retry") { Task { await load() } }
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(NexusColors.violet)
                    .frame(minWidth: 44, minHeight: 44)
            }
        case .hidden:
            EmptyView()
        }
    }

    private func load() async {
        phase = .loading
        do {
            phase = .loaded(try await session.api.threadSummary(threadId: threadId).summary)
        } catch NexusAPIError.aiNotConfigured {
            phase = .hidden
        } catch is CancellationError {
            return
        } catch {
            phase = .failed
        }
    }
}

private struct MessageCard: View {
    let message: EmailMessageItem

    var body: some View {
        let sender = MailAddress.displayName(message.fromAddr)
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 10) {
                MailAvatar(name: sender, size: 36)
                VStack(alignment: .leading, spacing: 2) {
                    Text(sender)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.white)
                        .lineLimit(1)
                    Text("To: \(recipients)")
                        .font(.caption)
                        .foregroundStyle(NexusColors.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 8)
                Text(MailDate.short(message.receivedAt))
                    .font(.caption)
                    .foregroundStyle(NexusColors.secondary)
            }
            .accessibilityElement(children: .combine)
            EmailBodyView(message: message)
        }
        .nexusCard(radius: 16, padding: 14)
    }

    private var recipients: String {
        let names = message.toAddrs.map(MailAddress.displayName)
        guard let first = names.first else { return "(no recipients)" }
        return names.count > 1 ? "\(first) and \(names.count - 1) more" : first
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

    /// "Ann Lee <ann@x.com>" -> "Ann Lee"; a bare address stays as it is.
    static func displayName(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if let open = trimmed.lastIndex(of: "<") {
            let name = trimmed[..<open].trimmingCharacters(in: .whitespaces.union(CharacterSet(charactersIn: "\"'")))
            if !name.isEmpty { return name }
            return bare(trimmed)
        }
        return trimmed.isEmpty ? "Unknown sender" : trimmed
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
    @State private var sendLater = false
    @State private var sendAt = TasksView.defaultDue()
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

                Section {
                    Toggle("Send later", isOn: $sendLater)
                    if sendLater {
                        DatePicker("Send at", selection: $sendAt, in: Date()..., displayedComponents: [.date, .hourAndMinute])
                    }
                } footer: {
                    if sendLater { Text("Nexus holds it and sends it then. Cancel it in Tasks on Home.") }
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
                    Button(isSending ? "Sending..." : sendLater ? "Schedule" : "Send") {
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
                body: bodyText,
                sendAt: sendLater ? sendAt : nil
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
