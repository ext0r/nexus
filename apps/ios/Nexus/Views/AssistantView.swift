import SwiftUI

/// Chat with the Nexus assistant (Qwen through the server). It can read mail, packages, the PC and the servers,
/// mark mail read, star, archive and track packages. It cannot send or delete anything.
struct AssistantView: View {
    @EnvironmentObject private var session: AppSessionStore
    @Environment(\.dismiss) private var dismiss

    private struct Bubble: Identifiable, Hashable {
        let id = UUID()
        let fromUser: Bool
        let text: String
        var actions: [AssistantAction] = []
        var isError = false
    }

    @State private var bubbles: [Bubble] = []
    @State private var turns: [ChatTurn] = []
    @State private var draft = ""
    @State private var isThinking = false
    @FocusState private var inputFocused: Bool

    private let prompts = [
        "Brief me: what needs my attention right now?",
        "Summarize my unread email, most important first.",
        "Where are my packages?",
        "How is my PC doing?",
        "Are my servers OK?"
    ]

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 12) {
                            if bubbles.isEmpty {
                                Text("Ask about your mail, packages, PC or servers.")
                                    .font(.subheadline)
                                    .foregroundStyle(NexusColors.textSecondary)
                                    .padding(.bottom, 4)
                                ForEach(prompts, id: \.self) { prompt in
                                    Button { send(prompt) } label: {
                                        Text(prompt)
                                            .font(.footnote.weight(.medium))
                                            .foregroundStyle(NexusColors.textPrimary)
                                            .padding(.horizontal, 14)
                                            .frame(minHeight: 40)
                                            .nexusGlass()
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                            ForEach(bubbles) { bubble in
                                bubbleView(bubble).id(bubble.id)
                            }
                            if isThinking {
                                HStack(spacing: 8) {
                                    ProgressView().tint(NexusColors.accentText)
                                    Text("Thinking...").font(.footnote).foregroundStyle(NexusColors.textMuted)
                                }
                                .id("thinking")
                            }
                        }
                        .padding(16)
                    }
                    .onChange(of: bubbles.count) { _, _ in
                        if let last = bubbles.last?.id {
                            withAnimation { proxy.scrollTo(last, anchor: .bottom) }
                        }
                    }
                }

                HStack(alignment: .bottom, spacing: 10) {
                    TextField("Ask Nexus", text: $draft, axis: .vertical)
                        .lineLimit(1...5)
                        .focused($inputFocused)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 12)
                        .background(NexusColors.liliCanvas)
                        .overlay(RoundedRectangle(cornerRadius: 20).strokeBorder(NexusColors.borderStrong, lineWidth: 1))
                        .clipShape(RoundedRectangle(cornerRadius: 20))
                        .foregroundStyle(NexusColors.textPrimary)
                        .submitLabel(.send)
                        .onSubmit { send(draft) }
                    Button { send(draft) } label: {
                        Image(systemName: "arrow.up")
                            .font(.body.weight(.semibold))
                            .foregroundStyle(.white)
                            .frame(width: 44, height: 44)
                            .nexusGlass(prominent: true)
                    }
                    .buttonStyle(.plain)
                    .disabled(isThinking || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .accessibilityLabel("Send")
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                .background(NexusColors.canvas)
            }
            .background(NexusColors.canvas)
            .navigationTitle("Ask Nexus")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Done") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("New chat") {
                        bubbles = []
                        turns = []
                    }
                    .disabled(bubbles.isEmpty || isThinking)
                }
            }
        }
    }

    @ViewBuilder
    private func bubbleView(_ bubble: Bubble) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(bubble.text)
                .font(.subheadline)
                .foregroundStyle(bubble.isError ? NexusColors.criticalText : NexusColors.textPrimary)
                .textSelection(.enabled)
            if !bubble.actions.isEmpty {
                ForEach(bubble.actions, id: \.self) { action in
                    Label(action.summary, systemImage: "checkmark")
                        .font(.caption)
                        .foregroundStyle(NexusColors.accentText)
                }
            }
        }
        .padding(12)
        .background(bubble.fromUser ? Color(hex: 0x231E2B) : NexusColors.surface)
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(bubble.fromUser ? Color(hex: 0x362E45) : NexusColors.border, lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .frame(maxWidth: .infinity, alignment: bubble.fromUser ? .trailing : .leading)
    }

    private func send(_ text: String) {
        let content = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !content.isEmpty, !isThinking else { return }
        draft = ""
        turns.append(ChatTurn(role: "user", content: content))
        bubbles.append(Bubble(fromUser: true, text: content))
        isThinking = true
        Task {
            do {
                let reply = try await session.api.chat(Array(turns.suffix(20)))
                turns.append(ChatTurn(role: "assistant", content: reply.reply))
                bubbles.append(Bubble(fromUser: false, text: reply.reply, actions: reply.actions))
                if !reply.actions.isEmpty {
                    await session.refreshInbox()
                    await session.refreshPackages()
                }
            } catch {
                turns.removeLast()
                bubbles.append(Bubble(fromUser: false, text: error.localizedDescription, isError: true))
            }
            isThinking = false
        }
    }
}
