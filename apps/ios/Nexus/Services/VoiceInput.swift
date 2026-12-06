import AVFoundation
import Foundation
import Speech

/// Ask Jarvis by voice: Apple's speech recognizer (on the phone when the language supports it) turns speech into
/// the question. Answers are read in Jarvis' ElevenLabs voice (text to the server, MP3 back), else the system voice.
/// Question audio never leaves the phone.
@MainActor
final class VoiceInput: NSObject, ObservableObject, AVAudioPlayerDelegate, AVSpeechSynthesizerDelegate {
    @Published private(set) var isListening = false
    @Published private(set) var transcript = ""
    @Published var problem: String?
    @Published private(set) var isSpeaking = false
    /// On by default: spoken questions get spoken answers.
    @Published var speakReplies: Bool = UserDefaults.standard.object(forKey: "nexus.voice.speakReplies") as? Bool ?? true {
        didSet {
            UserDefaults.standard.set(speakReplies, forKey: "nexus.voice.speakReplies")
            if !speakReplies { stopSpeaking() }
        }
    }

    private let recognizer = SFSpeechRecognizer(locale: Locale.current) ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var silenceTimer: Timer?
    private var onFinish: ((String) -> Void)?
    private let synthesizer = AVSpeechSynthesizer()
    private var player: AVAudioPlayer?
    private var spoken: CheckedContinuation<Void, Never>?

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    /// Starts listening; `finish` gets the question once the speaker pauses (about 1.5 s of silence).
    func start(noSpeechSeconds: TimeInterval = 6, finish: @escaping (String) -> Void) {
        guard !isListening else { stop(send: true); return }
        problem = nil
        stopSpeaking()
        onFinish = finish
        Task {
            guard await Self.authorized() else {
                problem = "Allow Microphone and Speech Recognition for Nexus in Settings to ask by voice."
                return
            }
            do { try begin(noSpeechSeconds: noSpeechSeconds) } catch {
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
        if send, wasListening, Self.isQuestion(text) { onFinish?(text) }
        onFinish = nil
    }

    /// Reads the answer and returns when it has finished (or was stopped). False when nothing was spoken.
    @discardableResult
    func speak(_ text: String, jarvis: (String) async throws -> Data) async -> Bool {
        guard speakReplies else { return false }
        stopSpeaking()
        let line = Self.speakable(text)
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
        try? session.setActive(true)
        isSpeaking = true
        if let mp3 = try? await jarvis(line), isSpeaking, let p = try? AVAudioPlayer(data: mp3) {
            p.delegate = self
            player = p
            await withCheckedContinuation { c in
                spoken = c
                if !p.play() { finishSpeaking() }
            }
        } else if isSpeaking {
            let utterance = AVSpeechUtterance(string: line)
            utterance.voice = AVSpeechSynthesisVoice(language: "en-GB") ?? AVSpeechSynthesisVoice(language: "en-US")
            await withCheckedContinuation { c in
                spoken = c
                synthesizer.speak(utterance)
            }
        }
        let finished = isSpeaking
        isSpeaking = false
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        return finished
    }

    func stopSpeaking() {
        player?.stop()
        player = nil
        synthesizer.stopSpeaking(at: .immediate)
        isSpeaking = false
        finishSpeaking()
    }

    private func finishSpeaking() {
        spoken?.resume()
        spoken = nil
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in self.finishSpeaking() }
    }

    nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        Task { @MainActor in self.finishSpeaking() }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in self.finishSpeaking() }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        Task { @MainActor in self.finishSpeaking() }
    }

    /// Background noise often comes back as a lone "uh" or "you": only real words count as a question.
    nonisolated static func isQuestion(_ text: String) -> Bool {
        let filler: Set<String> = ["uh", "um", "uhm", "hmm", "mm", "mhm", "ah", "oh", "eh", "huh", "you", "okay", "ok", "so", "the"]
        return text.lowercased().split(whereSeparator: { !$0.isLetter && !$0.isNumber && $0 != "'" })
            .contains { !filler.contains(String($0)) }
    }

    /// Markdown and links are dropped so the voice reads words, not symbols.
    nonisolated static func speakable(_ text: String) -> String {
        var t = text.replacingOccurrences(of: #"\[([^\]]+)\]\([^)]+\)"#, with: "$1", options: .regularExpression)
        t = t.replacingOccurrences(of: #"https?://\S+"#, with: "", options: .regularExpression)
        t = t.replacingOccurrences(of: #"\s*[(\[][^)\]]*[)\]]"#, with: "", options: .regularExpression)
        t = t.replacingOccurrences(of: #"[*_`#>|]+"#, with: "", options: .regularExpression)
        t = t.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
        return t.count > 600 ? String(t.prefix(600)) + "... the rest is on screen." : t
    }

    private func begin(noSpeechSeconds: TimeInterval) throws {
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
        armSilenceTimer(seconds: noSpeechSeconds) // nothing said yet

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
