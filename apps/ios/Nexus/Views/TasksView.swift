import SwiftUI

/// Reminders (pushed to this phone through ntfy at their time) and email set to send later.
/// Same server data as the desktop Tasks view.
struct TasksView: View {
    @EnvironmentObject private var session: AppSessionStore
    @Environment(\.dismiss) private var dismiss

    @State private var reminders: [ReminderItem] = []
    @State private var scheduled: [ScheduledSendItem] = []
    @State private var errorMsg: String?
    @State private var isLoading = true

    @State private var newTitle = ""
    @State private var newDue = Self.defaultDue()
    @State private var newRepeat: String?
    @State private var isAdding = false
    @FocusState private var titleFocused: Bool

    static let repeatChoices: [(value: String?, label: String)] = [
        (nil, "Doesn't repeat"), ("daily", "Every day"), ("weekdays", "Every weekday"), ("weekly", "Every week"), ("monthly", "Every month")
    ]

    static func repeatLabel(_ value: String?) -> String {
        repeatChoices.first { $0.value == value }?.label ?? "Doesn't repeat"
    }

    /// The next whole hour, at least 30 minutes away.
    static func defaultDue(now: Date = Date()) -> Date {
        let cal = Calendar.current
        let start = cal.date(byAdding: .minute, value: 30, to: now) ?? now
        return cal.nextDate(after: start, matching: DateComponents(minute: 0), matchingPolicy: .nextTime) ?? start
    }

    private var groups: [(name: String, items: [ReminderItem])] {
        let now = Date()
        let cal = Calendar.current
        var overdue: [ReminderItem] = [], today: [ReminderItem] = [], later: [ReminderItem] = []
        for r in reminders {
            let at = NexusDateFormat.parse(r.dueAt) ?? now
            if at < now { overdue.append(r) } else if cal.isDateInToday(at) { today.append(r) } else { later.append(r) }
        }
        return [("Overdue", overdue), ("Today", today), ("Upcoming", later)].filter { !$0.items.isEmpty }
    }

    var body: some View {
        NavigationStack {
            List {
                if let errorMsg {
                    NexusErrorBanner(message: errorMsg) { Task { await load() } }
                        .listRowBackground(NexusColors.canvas)
                }

                Section {
                    TextField("Remind me to...", text: $newTitle)
                        .focused($titleFocused)
                        .submitLabel(.done)
                        .onSubmit { Task { await add() } }
                    DatePicker("When", selection: $newDue, in: Date()..., displayedComponents: [.date, .hourAndMinute])
                    Picker("Repeat", selection: $newRepeat) {
                        ForEach(Self.repeatChoices, id: \.label) { choice in
                            Text(choice.label).tag(choice.value)
                        }
                    }
                    Button(isAdding ? "Adding..." : "Add reminder") { Task { await add() } }
                        .disabled(isAdding || newTitle.trimmingCharacters(in: .whitespaces).isEmpty)
                } header: {
                    Text("New reminder")
                }
                .listRowBackground(NexusColors.surface)

                if isLoading && reminders.isEmpty {
                    ProgressView().listRowBackground(NexusColors.canvas)
                } else if reminders.isEmpty {
                    Text("No reminders. Add one above, or ask Nexus: \"remind me tomorrow at 9 to...\"")
                        .font(.footnote)
                        .foregroundStyle(NexusColors.textSecondary)
                        .listRowBackground(NexusColors.canvas)
                }

                ForEach(groups, id: \.name) { group in
                    Section(group.name) {
                        ForEach(group.items) { r in reminderRow(r) }
                    }
                    .listRowBackground(NexusColors.surface)
                }

                if !scheduled.isEmpty {
                    Section("Scheduled email") {
                        ForEach(scheduled) { s in scheduledRow(s) }
                    }
                    .listRowBackground(NexusColors.surface)
                }
            }
            .scrollContentBackground(.hidden)
            .background(NexusColors.canvas)
            .navigationTitle("Tasks")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Button("Done") { dismiss() } }
            }
            .refreshable { await load() }
            .task { await load() }
        }
    }

    @ViewBuilder
    private func reminderRow(_ r: ReminderItem) -> some View {
        HStack(spacing: 12) {
            Button {
                Task { await complete(r) }
            } label: {
                Image(systemName: "circle")
                    .font(.title3)
                    .foregroundStyle(NexusColors.accentText)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(r.repeats == nil ? "Done: \(r.title)" : "Done for this time: \(r.title)")

            VStack(alignment: .leading, spacing: 2) {
                Text(r.title)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(NexusColors.textPrimary)
                Text(meta(r))
                    .font(.caption)
                    .foregroundStyle(NexusColors.textMuted)
            }
        }
        .swipeActions(edge: .trailing) {
            Button(role: .destructive) { Task { await delete(r) } } label: { Label("Delete", systemImage: "trash") }
            if r.repeats != nil {
                Button { Task { await stopRepeating(r) } } label: { Label("Stop repeating", systemImage: "repeat") }
                    .tint(NexusColors.accent)
            }
        }
    }

    private func meta(_ r: ReminderItem) -> String {
        var parts = [NexusDateFormat.shortTime(r.dueAt)]
        if r.status == "sent" { parts.append("sent to your phone") }
        if r.repeats != nil { parts.append(Self.repeatLabel(r.repeats).lowercased()) }
        return parts.joined(separator: " · ")
    }

    @ViewBuilder
    private func scheduledRow(_ s: ScheduledSendItem) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(s.subject.isEmpty ? "(no subject)" : s.subject)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(NexusColors.textPrimary)
            Text("To \(s.to.joined(separator: ", ")) · \(scheduledState(s))")
                .font(.caption)
                .foregroundStyle(s.status == "failed" ? NexusColors.criticalText : NexusColors.textMuted)
        }
        .swipeActions(edge: .trailing) {
            if s.status == "pending" || s.status == "failed" {
                Button(role: .destructive) { Task { await cancel(s) } } label: {
                    Label(s.status == "failed" ? "Remove" : "Cancel", systemImage: "xmark")
                }
            }
        }
    }

    private func scheduledState(_ s: ScheduledSendItem) -> String {
        switch s.status {
        case "sent": return "sent \(NexusDateFormat.shortTime(s.sendAt))"
        case "failed": return "failed: \(s.error ?? "the provider refused")"
        case "sending": return "sending now"
        default: return "sends \(NexusDateFormat.shortTime(s.sendAt))"
        }
    }

    // MARK: actions

    private func load() async {
        isLoading = true
        defer { isLoading = false }
        do {
            async let r = session.api.listReminders()
            async let s = session.api.listScheduledSends()
            (reminders, scheduled) = try await (r, s)
            errorMsg = nil
        } catch {
            errorMsg = error.localizedDescription
        }
    }

    private func run(_ action: () async throws -> Void) async {
        do { try await action(); await load() } catch { errorMsg = error.localizedDescription }
    }

    private func add() async {
        let title = newTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty, !isAdding else { return }
        isAdding = true
        defer { isAdding = false }
        await run {
            _ = try await session.api.createReminder(title: title, dueAt: newDue, repeats: newRepeat)
            newTitle = ""
            newRepeat = nil
            newDue = Self.defaultDue()
            titleFocused = false
        }
    }

    private func complete(_ r: ReminderItem) async { await run { try await session.api.completeReminder(id: r.id) } }
    private func delete(_ r: ReminderItem) async { await run { try await session.api.deleteReminder(id: r.id) } }
    private func stopRepeating(_ r: ReminderItem) async { await run { try await session.api.stopRepeating(id: r.id) } }
    private func cancel(_ s: ScheduledSendItem) async { await run { try await session.api.cancelScheduledSend(id: s.id) } }
}
