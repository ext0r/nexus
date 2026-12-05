import AVFoundation
import Foundation
import Speech

/// Ask Nexus by voice: Apple's speech recognizer (on the phone when the language supports it) turns speech into
/// the question, and the system voice reads the answer when spoken replies are on. Audio never goes to Nexus.
@MainActor
final class VoiceInput: NSObject, ObservableObject {
    @Published private(set) var isListening = false
    @Published private(set) var transcript = ""
    @Published var problem: String?
    @Published var speakReplies: Bool = UserDefaults.standard.bool(forKey: "nexus.voice.speakReplies") {
        didSet {
            UserDefaults.standard.set(speakReplies, forKey: "nexus.voice.speakReplies")
            if !speakReplies { synthesizer.stopSpeaking(at: .immediate) }
        }
    }

    private let recognizer = SFSpeechRecognizer(locale: Locale.current) ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var silenceTimer: Timer?
    private var onFinish: ((String) -> Void)?
    private let synthesizer = AVSpeechSynthesizer()

    /// Starts listening; `finish` gets the question once the speaker pauses (about 1.5 s of silence).
    func start(finish: @escaping (String) -> Void) {
        guard !isListening else { stop(send: true); return }
        problem = nil
        synthesizer.stopSpeaking(at: .immediate)
        onFinish = finish
        Task {
            guard await Self.authorized() else {
                problem = "Allow Microphone and Speech Recognition for Nexus in Settings to ask by voice."
                return
            }
            do { try begin() } catch {
                problem = "Voice input isn't available right now."
                stop(send: false)
            }
        }
    }

    func stop(send: Bool) {
        silenceTimer?.invalidate()
        silenceTimer = nil
        if engine.isRunning {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
        }
        request?.endAudio()
        task?.cancel()
        request = nil
        task = nil
        let text = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
        let wasListening = isListening
        isListening = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        if send, wasListening, !text.isEmpty { onFinish?(text) }
        onFinish = nil
    }

    func speak(_ text: String) {
        guard speakReplies else { return }
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
        try? session.setActive(true)
        let utterance = AVSpeechUtterance(string: Self.speakable(text))
        utterance.voice = AVSpeechSynthesisVoice(language: Locale.current.identifier.replacingOccurrences(of: "_", with: "-"))
            ?? AVSpeechSynthesisVoice(language: "en-US")
        synthesizer.stopSpeaking(at: .immediate)
        synthesizer.speak(utterance)
    }

    /// Markdown and links are dropped so the voice reads words, not symbols.
    nonisolated static func speakable(_ text: String) -> String {
        var t = text.replacingOccurrences(of: #"\[([^\]]+)\]\([^)]+\)"#, with: "$1", options: .regularExpression)
        t = t.replacingOccurrences(of: #"https?://\S+"#, with: "a link", options: .regularExpression)
        t = t.replacingOccurrences(of: #"[*_`#>|]+"#, with: "", options: .regularExpression)
        t = t.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
        return t.count > 1200 ? String(t.prefix(1200)) + "... the rest is on screen." : t
    }

    private func begin() throws {
        guard let recognizer, recognizer.isAvailable else {
            problem = "Speech recognition isn't available right now."
            return
        }
        transcript = ""
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .measurement, options: .duckOthers)
        try session.setActive(true, options: .notifyOthersOnDeactivation)

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }
        request.addsPunctuation = true
        self.request = request

        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak request] buffer, _ in
            request?.append(buffer)
        }
        engine.prepare()
        try engine.start()
        isListening = true
        armSilenceTimer(seconds: 6) // nothing said yet

        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            Task { @MainActor in
                guard let self, self.isListening else { return }
                if let result {
                    self.transcript = result.bestTranscription.formattedString
                    if result.isFinal { self.stop(send: true); return }
                    self.armSilenceTimer(seconds: 1.5)
                }
                if error != nil { self.stop(send: true) }
            }
        }
    }

    private func armSilenceTimer(seconds: TimeInterval) {
        silenceTimer?.invalidate()
        silenceTimer = Timer.scheduledTimer(withTimeInterval: seconds, repeats: false) { [weak self] _ in
            Task { @MainActor in self?.stop(send: true) }
        }
    }

    private static func authorized() async -> Bool {
        let speech = await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
            SFSpeechRecognizer.requestAuthorization { c.resume(returning: $0 == .authorized) }
        }
        guard speech else { return false }
        return await AVAudioApplication.requestRecordPermission()
    }
}
