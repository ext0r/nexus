import Foundation
import UserNotifications

@MainActor
final class RealtimeClient: ObservableObject {
    @Published private(set) var isConnected = false

    private var socketTask: URLSessionWebSocketTask?
    private var listenTask: Task<Void, Never>?
    private var shouldRun = false

    func requestLocalNotificationPermission() async {
        _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
    }

    func connect(api: NexusAPIClient, onEvent: @escaping @MainActor (String) -> Void) {
        disconnect()
        shouldRun = true

        listenTask = Task { [weak self] in
            var backoffNs: UInt64 = 1_000_000_000
            while let self, self.shouldRun && !Task.isCancelled {
                do {
                    let wsURL = try await api.issueWebSocketURL()
                    let task = URLSession.shared.webSocketTask(with: wsURL)
                    self.socketTask = task
                    task.resume()
                    self.isConnected = true
                    backoffNs = 1_000_000_000

                    while self.shouldRun && !Task.isCancelled {
                        let msg = try await task.receive()
                        switch msg {
                        case .string(let text):
                            if let data = text.data(using: .utf8),
                               let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                               let type = json["type"] as? String {
                                if type == "notification.new",
                                   let payload = json["payload"] as? [String: Any] {
                                    let title = (payload["title"] as? String) ?? "Nexus Alert"
                                    let body = (payload["body"] as? String) ?? ""
                                    await self.postLocalNotification(title: title, body: body)
                                }
                                onEvent(type)
                            }
                        case .data:
                            break
                        @unknown default:
                            break
                        }
                    }
                } catch {
                    self.isConnected = false
                    self.socketTask?.cancel(with: .goingAway, reason: nil)
                    self.socketTask = nil
                    if !self.shouldRun || Task.isCancelled { break }
                    try? await Task.sleep(nanoseconds: backoffNs)
                    backoffNs = min(backoffNs * 2, 30_000_000_000)
                }
            }
        }
    }

    func disconnect() {
        shouldRun = false
        isConnected = false
        listenTask?.cancel()
        listenTask = nil
        socketTask?.cancel(with: .normalClosure, reason: nil)
        socketTask = nil
    }

    private func postLocalNotification(title: String, body: String) async {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        let req = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
        try? await UNUserNotificationCenter.current().add(req)
    }
}
