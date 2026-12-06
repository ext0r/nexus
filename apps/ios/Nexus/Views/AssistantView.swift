import SwiftUI

/// Chat with Jarvis, the Nexus assistant (Qwen for typed questions, Jarvis' GPT model for spoken ones). It can read mail, packages, the PC and the servers,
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
        var pending: [PendingControl] = []
        var screenshots: [PendingControl] = []
    }

    @State private var bubbles: [Bubble] = []
    @State private var turns: [ChatTurn] = []
    @State private var draft: String

    /// Text placed in the field, not sent: the owner reviews it first (Home's Remote control tile uses this).
    /// alert: a Jarvis push the owner tapped; it opens the chat as Jarvis' first message so a reply has context.
    init(initialDraft: String = "", alert: String? = nil) {
        _draft = State(initialValue: initialDraft)
        if let alert, !alert.isEmpty {
            _bubbles = State(initialValue: [Bubble(fromUser: false, text: alert)])
            _turns = State(initialValue: [ChatTurn(role: "assistant", content: alert)])
        }
    }
    @State private var isThinking = false
    @State private var decided: [String: String] = [:]
    @State private var shots: [String: UIImage] = [:]
    @FocusState private var inputFocused: Bool
    @StateObject private var voice = VoiceInput()
    @State private var askedByVoice = false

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
                                Text("Ask Jarvis about your mail, packages, PC or servers.")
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

                if voice.isListening || voice.problem != nil {
                    Text(voice.problem ?? (voice.transcript.isEmpty ? "Listening..." : voice.transcript))
                        .font(.footnote)
                        .foregroundStyle(voice.problem == nil ? NexusColors.accentText : NexusColors.criticalText)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 20)
                        .padding(.top, 8)
                }
                HStack(alignment: .bottom, spacing: 10) {
                    TextField("Ask Jarvis", text: $draft, axis: .vertical)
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
                    Button {
                        if voice.isSpeaking { voice.stopSpeaking() }
                        listen()
                    } label: {
                        Image(systemName: voice.isListening ? "mic.fill" : "mic")
                            .font(.body.weight(.semibold))
                            .foregroundStyle(voice.isListening ? .white : NexusColors.accentText)
                            .frame(width: 44, height: 44)
                            .nexusGlass(prominent: voice.isListening)
                    }
                    .buttonStyle(.plain)
                    .disabled(isThinking)
                    .accessibilityLabel(voice.isListening ? "Stop listening and send" : "Ask by voice")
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
            .onDisappear { voice.stop(send: false); voice.stopSpeaking() }
            .navigationTitle("Jarvis")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Done") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        voice.speakReplies.toggle()
                    } label: {
                        Image(systemName: voice.speakReplies ? "speaker.wave.2" : "speaker.slash")
                    }
                    .accessibilityLabel(voice.speakReplies ? "Spoken replies on" : "Spoken replies off")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("New chat") {
                        voice.stopSpeaking()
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
            ForEach(bubble.pending, id: \.self) { p in
                confirmRow(p)
            }
            ForEach(bubble.screenshots, id: \.self) { s in
                screenshotView(s)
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

    /// Nothing happens on the PC until Confirm is tapped.
    @ViewBuilder
    private func confirmRow(_ p: PendingControl) -> some View {
        if let outcome = decided[p.id] {
            Text("\(outcome): \(p.summary)").font(.caption).foregroundStyle(NexusColors.textMuted)
        } else {
            VStack(alignment: .leading, spacing: 8) {
                Text(p.summary).font(.footnote.weight(.semibold)).foregroundStyle(NexusColors.textPrimary)
                HStack(spacing: 10) {
                    Button { decide(p, confirm: true) } label: {
                        Text("Confirm").font(.footnote.weight(.semibold)).foregroundStyle(.white)
                            .padding(.horizontal, 16).frame(minHeight: 40).nexusGlass(prominent: true)
                    }
                    .buttonStyle(.plain)
                    Button { decide(p, confirm: false) } label: {
                        Text("Cancel").font(.footnote.weight(.medium)).foregroundStyle(NexusColors.textPrimary)
                            .padding(.horizontal, 16).frame(minHeight: 40).nexusGlass()
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.top, 4)
        }
    }

    @ViewBuilder
    private func screenshotView(_ s: PendingControl) -> some View {
        if let image = shots[s.id] {
            ShareLink(item: Image(uiImage: image), preview: SharePreview(s.summary, image: Image(uiImage: image))) {
                Image(uiImage: image).resizable().scaledToFit()
                    .clipShape(RoundedRectangle(cornerRadius: 10))
            }
            .accessibilityLabel(s.summary)
        } else if decided[s.id] == "Unavailable" {
            Text("The screenshot is no longer available.").font(.caption).foregroundStyle(NexusColors.textMuted)
        } else {
            Text("Loading \(s.summary)...")
                .font(.caption).foregroundStyle(NexusColors.textMuted)
                .task {
                    if let data = try? await session.api.controlImage(id: s.id), let image = UIImage(data: data) {
                        shots[s.id] = image
                    } else {
                        decided[s.id] = "Unavailable"
                    }
                }
        }
    }

    private func decide(_ p: PendingControl, confirm: Bool) {
        decided[p.id] = confirm ? "Sending" : "Cancelling"
        Task {
            do {
                let c = try await session.api.decideControl(id: p.id, confirm: confirm)
                decided[p.id] = c.status == "queued" ? "Sent" : c.status == "cancelled" ? "Cancelled" : c.status.capitalized
            } catch {
                decided[p.id] = "Failed (\(error.localizedDescription))"
            }
        }
    }

    /// followUp: right after a spoken answer, a few seconds to reply without pressing the mic again.
    private func listen(followUp: Bool = false) {
        voice.start(noSpeechSeconds: followUp ? 8 : 6) { heard in
            askedByVoice = true
            send(heard)
        }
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
                let spoken = askedByVoice
                askedByVoice = false
                let reply = try await session.api.chat(Array(turns.suffix(20)), byVoice: spoken)
                turns.append(ChatTurn(role: "assistant", content: reply.reply))
                bubbles.append(Bubble(
                    fromUser: false, text: reply.reply, actions: reply.actions,
                    pending: reply.pending ?? [], screenshots: reply.screenshots ?? []))
                isThinking = false
                if !reply.actions.isEmpty {
                    Task {
                        await session.refreshInbox()
                        await session.refreshPackages()
                    }
                }
                // spoken question: Jarvis answers aloud, then listens for a reply (silence hands back to the mic button)
                if spoken, await voice.speak(reply.reply, jarvis: { try await session.api.speak($0) }), !voice.isListening {
                    listen(followUp: true)
                }
                return
            } catch {
                askedByVoice = false
                turns.removeLast()
                bubbles.append(Bubble(fromUser: false, text: error.localizedDescription, isError: true))
            }
            isThinking = false
        }
    }
}
