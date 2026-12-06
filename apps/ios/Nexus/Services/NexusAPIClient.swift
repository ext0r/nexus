import Foundation

enum NexusAPIError: LocalizedError {
    case invalidURL
    case unauthorized
    case serverError(status: Int, message: String)
    case decodingError(String)
    case missingSession
    /// 503 AI_NOT_CONFIGURED: the server has no model key, so AI surfaces hide themselves.
    case aiNotConfigured

    var errorDescription: String? {
        switch self {
        case .invalidURL:
            return "Invalid Nexus server URL."
        case .unauthorized:
            return "Session expired. Please sign in again."
        case .serverError(_, let message):
            return message
        case .decodingError(let msg):
            return "Unexpected server response (\(msg))."
        case .missingSession:
            return "Not signed in."
        case .aiNotConfigured:
            return "AI is not configured on the server."
        }
    }
}

actor NexusAPIClient {
    private var baseURL: String
    private var accessToken: String?
    private var refreshToken: String?
    private var activeRefreshTask: Task<String, Error>?

    private let session: URLSession
    private let decoder = JSONDecoder()

    init(
        baseURL: String = KeychainStore.loadString(account: KeychainKeys.serverURL) ?? KeychainKeys.defaultServerURL,
        accessToken: String? = KeychainStore.loadString(account: KeychainKeys.accessToken),
        refreshToken: String? = KeychainStore.loadString(account: KeychainKeys.refreshToken)
    ) {
        self.baseURL = Self.normalizeBaseURL(baseURL)
        self.accessToken = accessToken
        self.refreshToken = refreshToken
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 15
        config.timeoutIntervalForResource = 150 // the assistant can think for a while; other calls keep a 15 s request timeout
        self.session = URLSession(configuration: config)
    }

    static func normalizeBaseURL(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.hasSuffix("/") ? String(trimmed.dropLast()) : trimmed
    }

    func updateServerURL(_ raw: String) {
        let clean = Self.normalizeBaseURL(raw)
        self.baseURL = clean
        KeychainStore.saveString(clean, account: KeychainKeys.serverURL)
    }

    func updateTokens(accessToken: String, refreshToken: String, user: UserProfile) {
        self.accessToken = accessToken
        self.refreshToken = refreshToken
        KeychainStore.saveString(accessToken, account: KeychainKeys.accessToken)
        KeychainStore.saveString(refreshToken, account: KeychainKeys.refreshToken)
        if let encoded = try? JSONEncoder().encode(user),
           let str = String(data: encoded, encoding: .utf8) {
            KeychainStore.saveString(str, account: KeychainKeys.userProfile)
        }
    }

    func clearTokens() {
        self.accessToken = nil
        self.refreshToken = nil
        self.activeRefreshTask = nil
        KeychainStore.clearAuthTokens()
    }

    // MARK: - Unauthenticated Endpoints

    func fetchPublicStatus() async throws -> PublicStatusResponse {
        return try await request(path: "/api/v1/status/public", method: "GET", body: nil as String?, authenticated: false)
    }

    func bootstrapOwner(username: String, displayName: String, password: String) async throws -> OwnerBootstrapResponse {
        struct Body: Encodable {
            let username: String
            let displayName: String
            let password: String
        }
        return try await request(
            path: "/api/v1/auth/bootstrap",
            method: "POST",
            body: Body(username: username, displayName: displayName, password: password),
            authenticated: false
        )
    }

    func login(username: String, password: String, deviceName: String) async throws -> LoginResponse {
        struct Body: Encodable {
            let username: String
            let password: String
            let deviceName: String
            let platform: String
        }
        return try await request(
            path: "/api/v1/auth/login",
            method: "POST",
            body: Body(username: username, password: password, deviceName: deviceName, platform: "ios"),
            authenticated: false
        )
    }

    func verify2FA(challengeToken: String, code: String, deviceName: String) async throws -> AuthTokensResponse {
        struct Body: Encodable {
            let challengeToken: String
            let code: String
            let deviceName: String
            let platform: String
        }
        return try await request(
            path: "/api/v1/auth/2fa/verify",
            method: "POST",
            body: Body(challengeToken: challengeToken, code: code, deviceName: deviceName, platform: "ios"),
            authenticated: false
        )
    }

    // MARK: - Authenticated Endpoints

    func logout() async {
        struct EmptyResp: Decodable { let revoked: Bool }
        _ = try? await request(path: "/api/v1/auth/logout", method: "POST", body: nil as String?, authenticated: true) as EmptyResp
        clearTokens()
    }

    func listEmailAccounts() async throws -> [EmailAccountSummary] {
        let res: EmailAccountsResponse = try await request(path: "/api/v1/mail/accounts", method: "GET", body: nil as String?, authenticated: true)
        return res.accounts
    }

    /// Gmail or Outlook: the server returns the provider's sign-in page; after consent it lands on the web console.
    /// The Nexus assistant: it can read mail, packages, PC and servers and take small actions (see the server's tool list).
    /// byVoice: spoken questions go to Jarvis' model, which answers in one or two plain sentences.
    func chat(_ turns: [ChatTurn], byVoice: Bool = false) async throws -> AssistantReply {
        struct Body: Encodable { let messages: [ChatTurn]; let timeZone: String; let channel: String }
        // the server turns "remind me at 9" into 9 in this zone
        return try await request(path: "/api/v1/ai/chat", method: "POST",
                                 body: Body(messages: turns, timeZone: TimeZone.current.identifier, channel: byVoice ? "voice" : "text"),
                                 authenticated: true, timeout: 120)
    }

    /// Jarvis' ElevenLabs voice for a short answer: MP3 bytes (the API key stays on the server).
    func speak(_ text: String, isRetry: Bool = false) async throws -> Data {
        guard let url = URL(string: "\(baseURL)/api/v1/voice/speak") else { throw NexusAPIError.invalidURL }
        guard let token = accessToken else { throw NexusAPIError.missingSession }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 30
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONEncoder().encode(["text": text])
        let (data, response) = try await session.data(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 401 && !isRetry {
            _ = try await refreshAccessTokenSingleFlight()
            return try await speak(text, isRetry: true)
        }
        guard status == 200 else { throw NexusAPIError.serverError(status: status, message: "Jarvis' voice isn't available.") }
        return data
    }

    /// Read-only AI briefing: the server runs the assistant with write tools removed.
    func briefing() async throws -> BriefingResponse {
        struct Empty: Encodable {}
        return try await request(path: "/api/v1/ai/briefing", method: "POST", body: Empty(), authenticated: true, timeout: 120)
    }

    /// Confirm or cancel a PC command the assistant prepared.
    func decideControl(id: String, confirm: Bool) async throws -> ControlCommandInfo {
        struct Empty: Encodable {}
        let safe = id.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-"))) ?? id
        return try await request(
            path: "/api/v1/control/commands/\(safe)/\(confirm ? "confirm" : "cancel")", method: "POST", body: Empty(), authenticated: true)
    }

    /// A screenshot's JPEG bytes (needs the bearer token, so it cannot be a plain AsyncImage URL).
    func controlImage(id: String, isRetry: Bool = false) async throws -> Data {
        let safe = id.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-"))) ?? id
        guard let url = URL(string: "\(baseURL)/api/v1/control/commands/\(safe)/image") else { throw NexusAPIError.invalidURL }
        guard let token = accessToken else { throw NexusAPIError.missingSession }
        var req = URLRequest(url: url)
        req.timeoutInterval = 30
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await session.data(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 401 && !isRetry {
            _ = try await refreshAccessTokenSingleFlight()
            return try await controlImage(id: id, isRetry: true)
        }
        guard status == 200 else { throw NexusAPIError.serverError(status: status, message: "The screenshot is no longer available.") }
        return data
    }

    func startMailOAuth(provider: String) async throws -> URL {
        struct Empty: Encodable {}
        struct Resp: Decodable { let authorizationUrl: String }
        let res: Resp = try await request(
            path: "/api/v1/mail/accounts/oauth/\(provider)/start", method: "POST", body: Empty(), authenticated: true)
        guard let url = URL(string: res.authorizationUrl), url.scheme == "https" else { throw NexusAPIError.invalidURL }
        return url
    }

    func connectImapAccount(
        emailAddress: String,
        displayName: String,
        host: String,
        port: Int,
        secure: Bool,
        username: String,
        password: String
    ) async throws -> EmailAccountSummary {
        struct Body: Encodable {
            let emailAddress: String
            let displayName: String
            let host: String
            let port: Int
            let secure: Bool
            let username: String
            let password: String
        }
        struct Resp: Decodable { let account: EmailAccountSummary }
        let res: Resp = try await request(
            path: "/api/v1/mail/accounts/imap",
            method: "POST",
            body: Body(
                emailAddress: emailAddress,
                displayName: displayName,
                host: host,
                port: port,
                secure: secure,
                username: username,
                password: password
            ),
            authenticated: true
        )
        return res.account
    }

    func listThreads(
        category: String? = nil,
        query: String? = nil,
        accountId: String? = nil,
        unreadOnly: Bool = false,
        starredOnly: Bool = false,
        needsReply: Bool = false,
        archived: Bool = false,
        limit: Int = 50
    ) async throws -> [EmailThreadSummary] {
        var components = URLComponents(string: "\(baseURL)/api/v1/mail/threads")
        var items: [URLQueryItem] = [
            URLQueryItem(name: "limit", value: String(limit)),
            URLQueryItem(name: "archived", value: archived ? "true" : "false")
        ]
        if let category, category != "all" {
            items.append(URLQueryItem(name: "category", value: category))
        }
        if let accountId { items.append(URLQueryItem(name: "accountId", value: accountId)) }
        if unreadOnly { items.append(URLQueryItem(name: "unreadOnly", value: "true")) }
        if starredOnly { items.append(URLQueryItem(name: "starredOnly", value: "true")) }
        if needsReply { items.append(URLQueryItem(name: "needsReply", value: "true")) }
        if let query, !query.trimmingCharacters(in: .whitespaces).isEmpty {
            items.append(URLQueryItem(name: "q", value: query))
        }
        components?.queryItems = items
        guard let url = components?.url else { throw NexusAPIError.invalidURL }
        let res: EmailThreadsResponse = try await executeURLRequest(url: url, method: "GET", bodyData: nil, authenticated: true)
        return res.threads
    }

    func fetchThreadDetail(threadId: String) async throws -> EmailThreadDetailResponse {
        return try await request(path: "/api/v1/mail/threads/\(threadId)", method: "GET", body: nil as String?, authenticated: true)
    }

    /// AI summary of one conversation (no tools on the server side); cached there per newest message.
    func threadSummary(threadId: String) async throws -> BriefingResponse {
        return try await request(path: "/api/v1/mail/threads/\(threadId)/summary", method: "POST", body: nil as String?, authenticated: true, timeout: 60)
    }

    func updateThreadFlags(threadId: String, isRead: Bool? = nil, isStarred: Bool? = nil, isArchived: Bool? = nil) async throws -> EmailThreadSummary {
        struct Body: Encodable {
            let isRead: Bool?
            let isStarred: Bool?
            let isArchived: Bool?
        }
        struct Resp: Decodable { let thread: EmailThreadSummary }
        let res: Resp = try await request(
            path: "/api/v1/mail/threads/\(threadId)",
            method: "PATCH",
            body: Body(isRead: isRead, isStarred: isStarred, isArchived: isArchived),
            authenticated: true
        )
        return res.thread
    }

    /// Moves the thread to the Gmail/Outlook trash. Callers confirm with the user first.
    func deleteThread(threadId: String) async throws {
        struct OkResp: Decodable { let ok: Bool }
        _ = try await request(path: "/api/v1/mail/threads/\(threadId)", method: "DELETE", body: nil as String?, authenticated: true) as OkResp
    }

    /// Only the user's Send button calls this; the assistant has no send tool.
    /// Reply: pass replyToThreadId (the server picks the account). New mail: pass accountId.
    /// sendAt set: the server holds it and sends it then (nil fields are left out of the JSON).
    func sendMail(accountId: String?, replyToThreadId: String?, to: [String], cc: [String], subject: String, body: String, sendAt: Date? = nil) async throws {
        struct Body: Encodable {
            let accountId: String?
            let replyToThreadId: String?
            let to: [String]
            let cc: [String]?
            let subject: String
            let body: String
            let sendAt: String?
        }
        struct OkResp: Decodable { let ok: Bool }
        _ = try await request(
            path: "/api/v1/mail/send",
            method: "POST",
            body: Body(accountId: accountId, replyToThreadId: replyToThreadId, to: to, cc: cc.isEmpty ? nil : cc, subject: subject, body: body,
                       sendAt: sendAt.map { ISO8601DateFormatter().string(from: $0) }),
            authenticated: true,
            timeout: 30
        ) as OkResp
    }

    // MARK: Tasks

    func listReminders() async throws -> [ReminderItem] {
        let res: RemindersResponse = try await request(path: "/api/v1/reminders", method: "GET", body: nil as String?, authenticated: true)
        return res.reminders
    }

    func createReminder(title: String, dueAt: Date, repeats: String?) async throws -> ReminderItem {
        struct Body: Encodable {
            let title: String
            let dueAt: String
            let repeats: String?
            let timeZone: String?
            enum CodingKeys: String, CodingKey { case title, dueAt, timeZone, repeats = "repeat" }
        }
        let res: ReminderEnvelope = try await request(
            path: "/api/v1/reminders", method: "POST",
            body: Body(title: title, dueAt: ISO8601DateFormatter().string(from: dueAt), repeats: repeats, timeZone: repeats == nil ? nil : TimeZone.current.identifier),
            authenticated: true)
        return res.reminder
    }

    /// For a repeating reminder this moves it to its next time instead of closing it.
    func completeReminder(id: String) async throws {
        struct Body: Encodable { let done = true }
        _ = try await request(path: "/api/v1/reminders/\(id)", method: "PATCH", body: Body(), authenticated: true) as ReminderEnvelope
    }

    func stopRepeating(id: String) async throws {
        // repeat must be sent as an explicit null, which synthesized Encodable would leave out
        struct Body: Encodable {
            func encode(to encoder: Encoder) throws {
                var c = encoder.container(keyedBy: Key.self)
                try c.encodeNil(forKey: .repeats)
            }
            enum Key: String, CodingKey { case repeats = "repeat" }
        }
        _ = try await request(path: "/api/v1/reminders/\(id)", method: "PATCH", body: Body(), authenticated: true) as ReminderEnvelope
    }

    func deleteReminder(id: String) async throws {
        struct OkResp: Decodable { let ok: Bool }
        _ = try await request(path: "/api/v1/reminders/\(id)", method: "DELETE", body: nil as String?, authenticated: true) as OkResp
    }

    func listScheduledSends() async throws -> [ScheduledSendItem] {
        let res: ScheduledSendsResponse = try await request(path: "/api/v1/mail/scheduled", method: "GET", body: nil as String?, authenticated: true)
        return res.scheduled
    }

    func cancelScheduledSend(id: String) async throws {
        struct OkResp: Decodable { let ok: Bool }
        _ = try await request(path: "/api/v1/mail/scheduled/\(id)", method: "DELETE", body: nil as String?, authenticated: true) as OkResp
    }

    func fetchProfile() async throws -> ProfileInfo {
        try await request(path: "/api/v1/profile", method: "GET", body: nil as String?, authenticated: true)
    }

    func fetchAvatar() async throws -> AvatarPicture {
        try await request(path: "/api/v1/profile/avatar", method: "GET", body: nil as String?, authenticated: true)
    }

    func listPackages() async throws -> [PackageSummary] {
        let res: PackagesListResponse = try await request(path: "/api/v1/packages", method: "GET", body: nil as String?, authenticated: true)
        return res.packages
    }

    func addPackage(trackingNumber: String, customLabel: String?) async throws -> PackageSummary {
        struct Body: Encodable {
            let trackingNumber: String
            let customLabel: String?
        }
        let res: PackageWrapperResponse = try await request(
            path: "/api/v1/packages",
            method: "POST",
            body: Body(trackingNumber: trackingNumber, customLabel: customLabel),
            authenticated: true
        )
        return res.package
    }

    func fetchPackageDetail(id: String) async throws -> PackageDetailResponse {
        return try await request(path: "/api/v1/packages/\(id)", method: "GET", body: nil as String?, authenticated: true)
    }

    func refreshPackage(id: String) async throws -> PackageSummary {
        let res: PackageWrapperResponse = try await request(path: "/api/v1/packages/\(id)/refresh", method: "POST", body: nil as String?, authenticated: true)
        return res.package
    }

    func listPcHosts() async throws -> [PcHostSummary] {
        let res: PcStatusListResponse = try await request(path: "/api/v1/pc/status", method: "GET", body: nil as String?, authenticated: true)
        return res.hosts
    }

    func fetchPcAnalytics(hostId: String, range: String) async throws -> PcAnalyticsResponse {
        return try await request(path: "/api/v1/pc/analytics?hostId=\(hostId)&range=\(range)", method: "GET", body: nil as String?, authenticated: true)
    }

    func listXccNodes() async throws -> [XccNodeSummary] {
        let res: XccNodesListResponse = try await request(path: "/api/v1/xcc/nodes", method: "GET", body: nil as String?, authenticated: true)
        return res.nodes
    }

    func fetchXccAnalytics(nodeId: String, range: String) async throws -> XccAnalyticsResponse {
        return try await request(path: "/api/v1/xcc/nodes/\(nodeId)/metrics?range=\(range)", method: "GET", body: nil as String?, authenticated: true)
    }

    func listNotifications() async throws -> [NotificationItem] {
        let res: NotificationsListResponse = try await request(path: "/api/v1/notifications?limit=50", method: "GET", body: nil as String?, authenticated: true)
        return res.notifications
    }

    /// The latest AI morning briefing, if one has been sent yet.
    func latestBriefing() async throws -> NotificationItem? {
        let res: NotificationsListResponse = try await request(path: "/api/v1/notifications?category=ai_summary&limit=1", method: "GET", body: nil as String?, authenticated: true)
        return res.notifications.first
    }

    func listSecurityAudit(limit: Int) async throws -> [SecurityAuditEvent] {
        let res: SecurityAuditResponse = try await request(path: "/api/v1/security/audit?limit=\(limit)", method: "GET", body: nil as String?, authenticated: true)
        return res.events
    }

    func markAllNotificationsRead() async throws {
        struct EmptyResp: Decodable { let markedCount: Int }
        _ = try await request(path: "/api/v1/notifications/read-all", method: "POST", body: nil as String?, authenticated: true) as EmptyResp
    }

    func listDevices() async throws -> [DeviceSummary] {
        let res: DevicesListResponse = try await request(path: "/api/v1/security/devices", method: "GET", body: nil as String?, authenticated: true)
        return res.devices
    }

    func revokeDevice(id: String) async throws {
        struct EmptyResp: Decodable { let revoked: Bool }
        _ = try await request(path: "/api/v1/security/devices/\(id)", method: "DELETE", body: nil as String?, authenticated: true) as EmptyResp
    }

    func listSessions() async throws -> [SessionSummary] {
        let res: SessionsListResponse = try await request(path: "/api/v1/security/sessions", method: "GET", body: nil as String?, authenticated: true)
        return res.sessions
    }

    func initPairing(name: String, platform: String) async throws -> PairingInitResponse {
        struct Body: Encodable {
            let name: String
            let platform: String
        }
        return try await request(
            path: "/api/v1/devices/pair/init",
            method: "POST",
            body: Body(name: name, platform: platform),
            authenticated: true
        )
    }

    func issueWebSocketURL() async throws -> URL {
        let res: WsTicketResponse = try await request(path: "/api/v1/ws/ticket", method: "POST", body: nil as String?, authenticated: true)
        let wsBase = baseURL
            .replacingOccurrences(of: "https://", with: "wss://")
            .replacingOccurrences(of: "http://", with: "ws://")
        guard let url = URL(string: "\(wsBase)/api/v1/ws?ticket=\(res.ticket)") else {
            throw NexusAPIError.invalidURL
        }
        return url
    }

    // MARK: - Core HTTP + Single-Flight Refresh

    private func request<Body: Encodable, Resp: Decodable>(
        path: String,
        method: String,
        body: Body?,
        authenticated: Bool,
        timeout: TimeInterval = 15
    ) async throws -> Resp {
        guard let url = URL(string: "\(baseURL)\(path)") else {
            throw NexusAPIError.invalidURL
        }
        let bodyData = try body.map { try JSONEncoder().encode($0) }
        return try await executeURLRequest(url: url, method: method, bodyData: bodyData, authenticated: authenticated, timeout: timeout)
    }

    private func executeURLRequest<Resp: Decodable>(
        url: URL,
        method: String,
        bodyData: Data?,
        authenticated: Bool,
        timeout: TimeInterval = 15,
        isRetry: Bool = false
    ) async throws -> Resp {
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = timeout
        if let bodyData {
            req.httpBody = bodyData
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        if authenticated {
            guard let token = accessToken else {
                throw NexusAPIError.missingSession
            }
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }

        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw NexusAPIError.serverError(status: 0, message: "No HTTP response.")
        }

        if http.statusCode == 401 && authenticated && !isRetry {
            _ = try await refreshAccessTokenSingleFlight()
            return try await executeURLRequest(url: url, method: method, bodyData: bodyData, authenticated: true, timeout: timeout, isRetry: true)
        }

        if http.statusCode < 200 || http.statusCode >= 300 {
            if let apiErr = try? decoder.decode(ApiErrorEnvelope.self, from: data) {
                if apiErr.error.code == "AI_NOT_CONFIGURED" { throw NexusAPIError.aiNotConfigured }
                throw NexusAPIError.serverError(status: http.statusCode, message: apiErr.error.message)
            }
            throw NexusAPIError.serverError(status: http.statusCode, message: "Server returned HTTP \(http.statusCode).")
        }

        do {
            return try decoder.decode(Resp.self, from: data)
        } catch {
            throw NexusAPIError.decodingError(error.localizedDescription)
        }
    }

    private func refreshAccessTokenSingleFlight() async throws -> String {
        if let ongoing = activeRefreshTask {
            return try await ongoing.value
        }

        guard let currentRefresh = refreshToken else {
            clearTokens()
            throw NexusAPIError.unauthorized
        }

        let task = Task<String, Error> {
            guard let url = URL(string: "\(baseURL)/api/v1/auth/refresh") else {
                throw NexusAPIError.invalidURL
            }
            struct RefreshBody: Encodable { let refreshToken: String }
            var req = URLRequest(url: url)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONEncoder().encode(RefreshBody(refreshToken: currentRefresh))

            let (data, response) = try await session.data(for: req)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                clearTokens()
                throw NexusAPIError.unauthorized
            }
            let refreshed = try decoder.decode(AuthTokensResponse.self, from: data)
            updateTokens(accessToken: refreshed.accessToken, refreshToken: refreshed.refreshToken, user: refreshed.user)
            return refreshed.accessToken
        }

        activeRefreshTask = task
        defer { activeRefreshTask = nil }
        return try await task.value
    }
}
