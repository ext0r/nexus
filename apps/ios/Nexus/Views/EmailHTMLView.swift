import SwiftUI
import WebKit

/// One email's sanitized HTML, laid out the way the sender designed it (white paper, their styles and https images).
/// Email JavaScript never runs: it is switched off for the page and blocked again by the page's own CSP.
/// Tapped links open in Safari; the view grows to the email's full height inside the thread's scroll view.
struct EmailHTMLView: UIViewRepresentable {
    let html: String
    @Binding var height: CGFloat

    func makeCoordinator() -> Coordinator { Coordinator(height: $height) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        config.websiteDataStore = .nonPersistent()
        config.dataDetectorTypes = [.link, .phoneNumber]
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        view.scrollView.isScrollEnabled = false
        view.isOpaque = false
        view.backgroundColor = .white
        view.loadHTMLString(Self.document(html), baseURL: nil)
        context.coordinator.loaded = html
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        guard context.coordinator.loaded != html else { return }
        context.coordinator.loaded = html
        view.loadHTMLString(Self.document(html), baseURL: nil)
    }

    static func document(_ body: String) -> String {
        """
        <!doctype html><html><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline' https:; img-src https: data:; font-src https: data:; form-action 'none'">
        <style>html,body{margin:0;background:#fff;color:#1f1d20;font:15px/1.5 -apple-system,sans-serif;}
        body{padding:14px;overflow-wrap:anywhere;}img{max-width:100%;height:auto;}table{max-width:100%;}</style>
        </head><body>\(body)</body></html>
        """
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate {
        var height: Binding<CGFloat>
        var loaded = ""

        init(height: Binding<CGFloat>) { self.height = height }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            // app-injected script still runs when page JavaScript is off; it only measures the page
            webView.evaluateJavaScript("document.documentElement.scrollHeight") { [weak self] value, _ in
                guard let self, let h = value as? CGFloat, h > 0 else { return }
                Task { @MainActor in self.height.wrappedValue = h }
            }
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard action.navigationType == .linkActivated, let url = action.request.url else { return .allow }
            if ["https", "http", "mailto", "tel"].contains(url.scheme?.lowercased() ?? "") {
                await UIApplication.shared.open(url)
            }
            return .cancel
        }
    }
}

/// A message body: the HTML version when the sender sent one, otherwise the plain text.
/// Long bodies collapse to about 220 pt with a See more button.
struct EmailBodyView: View {
    let message: EmailMessageItem
    @State private var height: CGFloat = 160
    @State private var expanded = false

    private static let collapsedHeight: CGFloat = 220

    var body: some View {
        if let html = message.bodyHtmlSanitized, !html.isEmpty {
            let collapsible = height > Self.collapsedHeight + 40
            VStack(alignment: .leading, spacing: 8) {
                EmailHTMLView(html: html, height: $height)
                    .frame(height: collapsible && !expanded ? Self.collapsedHeight : height, alignment: .top)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                if collapsible { toggle }
            }
        } else {
            let text = message.bodyText.isEmpty ? "(No content)" : message.bodyText
            let collapsible = text.count > 600 || text.filter(\.isNewline).count > 10
            VStack(alignment: .leading, spacing: 8) {
                Text(text)
                    .font(.subheadline)
                    .foregroundStyle(.white)
                    .lineLimit(collapsible && !expanded ? 10 : nil)
                    .textSelection(.enabled)
                if collapsible { toggle }
            }
        }
    }

    private var toggle: some View {
        Button(expanded ? "See less" : "See more") { expanded.toggle() }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(NexusColors.violet)
            .frame(minHeight: 44)
    }
}
