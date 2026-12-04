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
    @State private var appeared = false
    @State private var ringDrawn = false
    @State private var shakes: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            LiLiBackdropView()

            ScrollView {
                VStack(spacing: 24) {
                    VStack(spacing: 14) {
                        NexusMark(size: 44, drawProgress: appeared ? 1 : 0)

                        HStack(spacing: 0) {
                            Text("Welcome ")
                            Text("back")
                                .overlay(
                                    HandDrawnRing()
                                        .trim(from: 0, to: ringDrawn ? 1 : 0)
                                        .stroke(NexusColors.accentText, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                                        .padding(.horizontal, -10)
                                        .padding(.vertical, -6)
                                )
                            Text(".")
                        }
                        .font(NexusFont.serif(46))
                        .foregroundStyle(NexusColors.textPrimary)
                        .accessibilityElement(children: .combine)
                        .accessibilityLabel("Welcome back")

                        Text("Private console. Argon2 passwords, authenticator codes that work once, and accounts that lock after repeated failures.")
                            .font(.subheadline)
                            .foregroundStyle(NexusColors.textSecondary)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: 340)
                    }
                    .padding(.top, 28)
                    .opacity(appeared ? 1 : 0)
                    .offset(y: appeared ? 0 : 14)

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
                            Group {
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
                                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.28)) {
                                    challengeToken = nil
                                }
                                totpCode = ""
                            }
                            .font(.subheadline)
                            .foregroundStyle(NexusColors.textMuted)
                            .frame(minWidth: 44, minHeight: 44)
                            }
                            .transition(reduceMotion ? .opacity : .asymmetric(
                                insertion: .move(edge: .trailing).combined(with: .opacity),
                                removal: .opacity))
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
                    .background(Color(hex: 0x0F1115))
                    .overlay(
                        RoundedRectangle(cornerRadius: 14)
                            .strokeBorder(Color(hex: 0x1E212A), lineWidth: 1)
                    )
                    .clipShape(RoundedRectangle(cornerRadius: 14))
                    .modifier(ShakeEffect(animatableData: shakes))
                    .opacity(appeared ? 1 : 0)
                    .offset(y: appeared ? 0 : 48)
                }
                .padding(20)
            }
        }
        .onAppear {
            serverInput = session.serverURL
            if reduceMotion {
                appeared = true
                ringDrawn = true
            } else {
                withAnimation(.easeOut(duration: 0.8).delay(0.1)) { appeared = true }
                withAnimation(.easeInOut(duration: 0.9).delay(0.7)) { ringDrawn = true }
            }
        }
        .onChange(of: errorMessage) { _, message in
            guard message != nil, !reduceMotion else { return }
            withAnimation(.linear(duration: 0.34)) { shakes += 1 }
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
        HStack(spacing: 8) {
            if isSubmitting {
                ProgressView().tint(NexusColors.pillActiveFg)
            }
            Text(text)
                .font(.subheadline.weight(.semibold))
        }
        .foregroundStyle(NexusColors.pillActiveFg)
        .frame(maxWidth: .infinity, minHeight: 48)
        .background(NexusColors.pillActiveBg)
        .clipShape(Capsule())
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
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.28)) {
                    challengeToken = res.challengeToken
                }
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
