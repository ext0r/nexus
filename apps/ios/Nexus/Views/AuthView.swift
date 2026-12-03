import SwiftUI

struct AuthView: View {
    @EnvironmentObject private var session: AppSessionStore

    enum AuthTab: String, CaseIterable {
        case signIn = "Sign In"
        case setup = "First-Time Setup"
    }

    @State private var tab: AuthTab = .signIn
    @State private var serverInput = ""
    @State private var username = ""
    @State private var displayName = "XTor"
    @State private var password = ""
    @State private var totpCode = ""
    @State private var challengeToken: String?
    @State private var bootstrapTotpUri: String?
    @State private var revealTotpUri = false
    @State private var isSubmitting = false
    @State private var errorMessage: String?
    @State private var successMessage: String?

    var body: some View {
        ZStack {
            LiLiBackdropView()

            ScrollView {
                VStack(spacing: 24) {
                    VStack(spacing: 10) {
                        Text("Nexus Control Plane")
                            .font(.caption)
                            .foregroundStyle(NexusColors.textMuted)
                            .padding(.bottom, 8)

                        VStack(spacing: 4) {
                            Text("Personal command center")
                                .font(.title2.weight(.light))
                                .foregroundStyle(Color(hex: 0x9EA1AB))
                            HStack(spacing: 5) {
                                Text("Built for")
                                    .font(.title2.weight(.light))
                                    .foregroundStyle(Color(hex: 0x9EA1AB))
                                Text("XTor and XCC")
                                    .font(.title2.weight(.semibold))
                                    .foregroundStyle(NexusColors.textPrimary)
                            }
                        }
                    }
                    .padding(.top, 28)

                    VStack(alignment: .leading, spacing: 16) {
                        Picker("Mode", selection: $tab) {
                            ForEach(AuthTab.allCases, id: \.self) { item in
                                Text(item.rawValue).tag(item)
                            }
                        }
                        .pickerStyle(.segmented)
                        .onChange(of: tab) { _, _ in
                            challengeToken = nil
                            errorMessage = nil
                            successMessage = nil
                        }

                        if let errorMessage {
                            NexusErrorBanner(message: errorMessage)
                        }

                        if let successMessage {
                            Text(successMessage)
                                .font(.footnote)
                                .foregroundStyle(NexusColors.healthyText)
                                .padding(12)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(NexusColors.healthyBg)
                                .overlay(
                                    RoundedRectangle(cornerRadius: 10)
                                        .strokeBorder(NexusColors.healthyBorder, lineWidth: 1)
                                )
                                .clipShape(RoundedRectangle(cornerRadius: 10))
                        }

                        labeledField("Server URL") {
                            TextField("https://nexus.3-141-103-132.sslip.io", text: $serverInput)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .keyboardType(.URL)
                        }

                        if let _ = challengeToken {
                            labeledField("Authenticator Code") {
                                TextField("6-digit 2FA code", text: $totpCode)
                                    .keyboardType(.numberPad)
                            }

                            Button {
                                Task { await submit2FA() }
                            } label: {
                                submitLabel(isSubmitting ? "Verifying..." : "Verify and Sign In")
                            }
                            .disabled(isSubmitting)

                            Button("Back to Password") {
                                challengeToken = nil
                                totpCode = ""
                            }
                            .font(.subheadline)
                            .foregroundStyle(NexusColors.textMuted)
                            .frame(minWidth: 44, minHeight: 44)
                        } else if tab == .signIn {
                            labeledField("Username") {
                                TextField("xtor", text: $username)
                                    .textInputAutocapitalization(.never)
                                    .autocorrectionDisabled()
                            }

                            labeledField("Password") {
                                SecureField("Password", text: $password)
                            }

                            Button {
                                Task { await submitSignIn() }
                            } label: {
                                submitLabel(isSubmitting ? "Signing In..." : "Sign In")
                            }
                            .disabled(isSubmitting)
                        } else {
                            labeledField("Owner Username") {
                                TextField("xtor", text: $username)
                                    .textInputAutocapitalization(.never)
                                    .autocorrectionDisabled()
                            }

                            labeledField("Display Name") {
                                TextField("XTor", text: $displayName)
                            }

                            labeledField("Password (12+ characters)") {
                                SecureField("Strong password", text: $password)
                            }

                            Button {
                                Task { await submitBootstrap() }
                            } label: {
                                submitLabel(isSubmitting ? "Initializing..." : "Initialize Owner Account")
                            }
                            .disabled(isSubmitting)

                            if let uri = bootstrapTotpUri {
                                VStack(alignment: .leading, spacing: 8) {
                                    Toggle("Show TOTP setup URI", isOn: $revealTotpUri)
                                        .font(.footnote)
                                        .foregroundStyle(NexusColors.textSecondary)
                                    if revealTotpUri {
                                        Text(uri)
                                            .font(.caption.monospaced())
                                            .foregroundStyle(NexusColors.textPrimary)
                                            .textSelection(.enabled)
                                            .padding(10)
                                            .background(NexusColors.surfaceElevated)
                                            .clipShape(RoundedRectangle(cornerRadius: 8))
                                    }
                                }
                            }
                        }
                    }
                    .padding(18)
                    .background(NexusColors.liliLauncher)
                    .clipShape(RoundedRectangle(cornerRadius: 16))
                }
                .padding(20)
            }
        }
        .onAppear {
            serverInput = session.serverURL
        }
    }

    @ViewBuilder
    private func labeledField<Content: View>(_ label: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label)
                .font(.caption.weight(.medium))
                .foregroundStyle(NexusColors.textSecondary)
            content()
                .padding(.horizontal, 12)
                .frame(minHeight: 46)
                .background(NexusColors.liliCanvas)
                .overlay(
                    RoundedRectangle(cornerRadius: 8)
                        .strokeBorder(NexusColors.borderStrong, lineWidth: 1)
                )
                .clipShape(RoundedRectangle(cornerRadius: 8))
                .foregroundStyle(NexusColors.textPrimary)
        }
    }

    private func submitLabel(_ text: String) -> some View {
        Text(text)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(NexusColors.pillActiveFg)
            .frame(maxWidth: .infinity, minHeight: 48)
            .background(NexusColors.pillActiveBg)
            .clipShape(RoundedRectangle(cornerRadius: 10))
    }

    private func submitSignIn() async {
        errorMessage = nil
        successMessage = nil
        let cleanUser = username.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanUser.isEmpty, !password.isEmpty else {
            errorMessage = "Enter both your username and password."
            return
        }
        isSubmitting = true
        defer { isSubmitting = false }
        do {
            await session.updateServerURL(serverInput)
            let res = try await session.login(username: cleanUser, password: password)
            if res.requires2fa {
                challengeToken = res.challengeToken
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func submit2FA() async {
        guard let token = challengeToken else { return }
        errorMessage = nil
        isSubmitting = true
        defer { isSubmitting = false }
        do {
            try await session.verify2FA(challengeToken: token, code: totpCode.trimmingCharacters(in: .whitespaces))
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func submitBootstrap() async {
        errorMessage = nil
        successMessage = nil
        let cleanUser = username.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanDisplay = displayName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanUser.isEmpty, !cleanDisplay.isEmpty, password.count >= 12 else {
            errorMessage = "Provide username, display name, and password of at least 12 characters."
            return
        }
        isSubmitting = true
        defer { isSubmitting = false }
        do {
            await session.updateServerURL(serverInput)
            let created = try await session.bootstrapOwner(
                username: cleanUser,
                displayName: cleanDisplay,
                password: password
            )
            bootstrapTotpUri = created.totp.otpauthUri
            successMessage = "Owner initialized for @\(created.user.username). Switch to Sign In."
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
