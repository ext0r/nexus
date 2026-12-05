import SwiftUI

enum NexusColors {
    static let canvas = Color(hex: 0x080708)
    static let liliCanvas = Color(hex: 0x070509)
    static let liliLauncher = Color(hex: 0x19161A)
    static let liliTile = Color(hex: 0x161317)
    static let liliTileBorder = Color(hex: 0x221E24)
    static let rail = Color(hex: 0x080608)
    static let surface = Color(hex: 0x120F13)
    static let surfaceElevated = Color(hex: 0x1A161B)
    static let border = Color(hex: 0x262128)
    static let borderStrong = Color(hex: 0x362E39)

    static let textPrimary = Color(hex: 0xF4EFF3)
    static let textSecondary = Color(hex: 0xADA4B0)
    static let textMuted = Color(hex: 0xA99FAC)

    static let pillActiveBg = Color(hex: 0xF4EFF3)
    static let pillActiveFg = Color(hex: 0x121014)
    static let flowMutedBadgeBg = Color(hex: 0x262626)
    static let flowChipBorder = Color(hex: 0x3A3A3A)
    static let accent = Color(hex: 0x8F7BFE)
    static let pink = Color(hex: 0xE8A9C4)
    static let accentText = Color(hex: 0xA99BFF)
    static let infoText = Color(hex: 0x60A5FA)

    static let healthyDot = Color(hex: 0x22C55E)
    static let healthyText = Color(hex: 0x34D399)
    static let healthyBg = Color(hex: 0x0E1A14)
    static let healthyBorder = Color(hex: 0x1B3529)

    static let warningDot = Color(hex: 0xEAB308)
    static let warningText = Color(hex: 0xFBBF24)
    static let warningBg = Color(hex: 0x1B160D)
    static let warningBorder = Color(hex: 0x3A2D15)

    static let criticalDot = Color(hex: 0xEF4444)
    static let criticalText = Color(hex: 0xF87171)
    static let criticalBg = Color(hex: 0x1D1113)
    static let criticalBorder = Color(hex: 0x421E23)

    static let offlineDot = Color(hex: 0x6B7280)
    static let offlineText = Color(hex: 0x9CA3AF)

    // Home and Inbox dashboard (owner's reference, 2026-12-04)
    static let stage = Color(hex: 0x0E0E10)
    static let card = Color(hex: 0x17171A)
    static let hairline = Color(hex: 0x26262B)
    static let secondary = Color(hex: 0xA1A1AA)
    /// Chart marks and swatches; violet also passes as text on cards (5.9:1), magenta and pink do not.
    static let violet = Color(hex: 0xA87BFA)
    static let magenta = Color(hex: 0xD63E8A)
    static let pinkMark = Color(hex: 0xE86BD8)
    static let lilac = Color(hex: 0xC9B6F5)
    static let chartGray = Color(hex: 0x3A3A42)
    static let chartGrayLight = Color(hex: 0x5A5A64)
    static let summaryBlue = Color(hex: 0x6E8BFF)
}

/// The dashboard card: #17171A, radius 20, hairline border.
struct NexusCard: ViewModifier {
    var radius: CGFloat = 20
    var padding: CGFloat = 16
    func body(content: Content) -> some View {
        content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(NexusColors.card, in: RoundedRectangle(cornerRadius: radius))
            .overlay(RoundedRectangle(cornerRadius: radius).strokeBorder(NexusColors.hairline, lineWidth: 1))
    }
}

extension View {
    func nexusCard(radius: CGFloat = 20, padding: CGFloat = 16) -> some View {
        modifier(NexusCard(radius: radius, padding: padding))
    }
}

enum NexusTone {
    case healthy
    case warning
    case critical
    case neutral
    /// In progress (in transit, out for delivery): periwinkle, as on the web and the Windows tray.
    case active

    var dot: Color {
        switch self {
        case .healthy: return NexusColors.healthyDot
        case .warning: return NexusColors.warningDot
        case .critical: return NexusColors.criticalDot
        case .neutral: return NexusColors.offlineDot
        case .active: return NexusColors.accentText
        }
    }

    var text: Color {
        switch self {
        case .healthy: return NexusColors.healthyText
        case .warning: return NexusColors.warningText
        case .critical: return NexusColors.criticalText
        case .neutral: return NexusColors.offlineText
        case .active: return NexusColors.accentText
        }
    }

    var cardBg: Color {
        switch self {
        case .healthy: return Color(hex: 0x0F1612)
        case .warning: return Color(hex: 0x17130C)
        case .critical: return Color(hex: 0x180F11)
        case .neutral, .active: return Color(hex: 0x111316)
        }
    }

    var cardGradient: LinearGradient {
        switch self {
        case .healthy:
            return LinearGradient(
                colors: [Color(hex: 0x112418), Color(hex: 0x0E1210)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
        case .warning:
            return LinearGradient(
                colors: [Color(hex: 0x221B0E), Color(hex: 0x13110D)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
        case .critical:
            return LinearGradient(
                colors: [Color(hex: 0x241114), Color(hex: 0x130F10)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
        case .neutral, .active:
            return LinearGradient(
                colors: [Color(hex: 0x121418), Color(hex: 0x101114)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
        }
    }

    var cardBorder: Color {
        switch self {
        case .healthy: return NexusColors.healthyBorder
        case .warning: return NexusColors.warningBorder
        case .critical: return NexusColors.criticalBorder
        case .neutral: return NexusColors.border
        case .active: return Color(hex: 0x2E2652)
        }
    }

    var badgeBg: Color {
        switch self {
        case .healthy: return NexusColors.healthyBg
        case .warning: return NexusColors.warningBg
        case .critical: return NexusColors.criticalBg
        case .neutral: return NexusColors.surfaceElevated
        case .active: return Color(hex: 0x19152B)
        }
    }

    static func fromNodeStatus(_ status: String) -> NexusTone {
        switch status {
        case "online", "operational", "delivered":
            return .healthy
        case "out_for_delivery", "in_transit":
            return .active
        case "degraded":
            return .warning
        case "critical", "outage", "exception", "offline":
            return .critical
        default:
            return .neutral
        }
    }
}

extension Color {
    init(hex: UInt32, alpha: Double = 1.0) {
        let r = Double((hex >> 16) & 0xFF) / 255.0
        let g = Double((hex >> 8) & 0xFF) / 255.0
        let b = Double(hex & 0xFF) / 255.0
        self.init(.sRGB, red: r, green: g, blue: b, opacity: alpha)
    }
}

struct LiLiBackdropView: View {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var beamLit = false

    var body: some View {
        ZStack(alignment: .top) {
            NexusColors.liliCanvas.ignoresSafeArea()

            if !reduceTransparency {
                RadialGradient(
                    colors: [Color.white.opacity(0.095), Color.clear],
                    center: UnitPoint(x: 0.56, y: 0.0),
                    startRadius: 10,
                    endRadius: 420
                )
                .ignoresSafeArea()

                HStack(spacing: 34) {
                    ForEach(0..<4, id: \.self) { idx in
                        Rectangle()
                            .fill(
                                LinearGradient(
                                    colors: [Color.white.opacity(idx % 2 == 0 ? 0.04 : 0.025), Color.clear],
                                    startPoint: .top,
                                    endPoint: .bottom
                                )
                            )
                            .frame(width: 24, height: 340)
                            .rotationEffect(.degrees(-12), anchor: .top)
                    }
                }
                .offset(x: 30, y: -20)
                .ignoresSafeArea()

                // the overhead beam and periwinkle foot of the web stage; the beam lights once on appear
                NexusBeam()
                    .fill(LinearGradient(
                        colors: [Color.white.opacity(0.16), NexusColors.accentText.opacity(0.07), Color.clear],
                        startPoint: .top, endPoint: .bottom))
                    .frame(maxWidth: 520)
                    .frame(height: 430)
                    .scaleEffect(x: 1, y: beamLit ? 1 : 0.15, anchor: .top)
                    .opacity(beamLit ? 1 : 0)
                    .ignoresSafeArea()

                RadialGradient(
                    colors: [NexusColors.accent.opacity(0.22), Color.clear],
                    center: .bottom, startRadius: 10, endRadius: 420
                )
                .ignoresSafeArea()
            }
        }
        .accessibilityHidden(true)
        .onAppear {
            if reduceMotion { beamLit = true } else {
                withAnimation(.easeOut(duration: 1.3).delay(0.15)) { beamLit = true }
            }
        }
    }
}

struct NexusBeam: Shape {
    func path(in rect: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: rect.minX + rect.width * 0.44, y: rect.minY))
        p.addLine(to: CGPoint(x: rect.minX + rect.width * 0.56, y: rect.minY))
        p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
        p.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
        p.closeSubpath()
        return p
    }
}

/// Libre Caslon Display, bundled: the same serif as the web and the Windows tray.
enum NexusFont {
    static func serif(_ size: CGFloat, relativeTo style: Font.TextStyle = .largeTitle) -> Font {
        .custom("LibreCaslonDisplay-Regular", size: size, relativeTo: style)
    }

    /// Outfit (SIL OFL) for display moments; the files' PostScript names carry "OutfitThin" from the variable source.
    static func display(_ size: CGFloat, weight: Font.Weight = .semibold, relativeTo style: Font.TextStyle = .title) -> Font {
        let name: String
        switch weight {
        case .regular, .light, .thin, .ultraLight: name = "OutfitThin-Regular"
        case .medium: name = "OutfitThin-Medium"
        default: name = "OutfitThin-SemiBold"
        }
        return .custom(name, size: size, relativeTo: style)
    }
}

/// The Nexus mark (packages/design-tokens/logo): two paper stems, a periwinkle-to-pink diagonal and a pink dot,
/// drawn on the masters' 2048 grid (viewBox 171 382 1706 1284), so it matches the web favicon exactly.
struct NexusMark: View {
    /// Width; the height follows the mark's 1706:1284 proportion.
    var size: CGFloat = 40
    /// 0 to 1: the stems rise and the diagonal draws, matching the web loader's entrance.
    var drawProgress: CGFloat = 1

    var body: some View {
        let u = size / 1706
        ZStack(alignment: .topLeading) {
            stem(u, x: 171)
            stem(u, x: 1087)
            Path { p in
                p.move(to: CGPoint(x: (354 - 171) * u, y: (565 - 382) * u))
                p.addLine(to: CGPoint(x: (1270 - 171) * u, y: (1483 - 382) * u))
            }
            .trim(from: 0, to: drawProgress)
            .stroke(
                LinearGradient(colors: [NexusColors.accent, NexusColors.pink],
                               startPoint: .topLeading, endPoint: .bottomTrailing),
                style: StrokeStyle(lineWidth: 366 * u, lineCap: .round)
            )
            Circle()
                .fill(NexusColors.pink)
                .frame(width: 310 * u, height: 310 * u)
                .offset(x: (1663 - 155 - 171) * u, y: (1509 - 155 - 382) * u)
                .opacity(drawProgress >= 1 ? 1 : 0)
        }
        .frame(width: size, height: 1284 * u, alignment: .topLeading)
        .accessibilityHidden(true)
    }

    private func stem(_ u: CGFloat, x: CGFloat) -> some View {
        Capsule()
            .fill(NexusColors.pillActiveBg)
            .frame(width: 366 * u, height: 1284 * u * max(drawProgress, 0.001))
            .offset(x: (x - 171) * u)
    }
}

/// Liquid glass for buttons. iOS 26 gets the system material (it refracts and reacts to touch);
/// earlier versions get a translucent capsule with a lit top edge, the same look as the web and desktop.
struct NexusGlass: ViewModifier {
    var prominent = false

    @ViewBuilder
    func body(content: Content) -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            content.glassEffect(
                prominent ? .regular.tint(NexusColors.accent.opacity(0.55)).interactive() : .regular.interactive(),
                in: Capsule())
        } else {
            fallback(content)
        }
        #else
        fallback(content)
        #endif
    }

    private func fallback(_ content: Content) -> some View {
        content
            .background(
                ZStack {
                    Capsule().fill(.ultraThinMaterial)
                    if prominent {
                        // solid tint: gradients are kept for the logo and the summary card (white text 6.3:1)
                        Capsule().fill(Color(hex: 0x5B47D6))
                    }
                }
            )
            .overlay(
                Capsule().strokeBorder(Color.white.opacity(0.2), lineWidth: 1)
            )
            .clipShape(Capsule())
    }
}

extension View {
    func nexusGlass(prominent: Bool = false) -> some View { modifier(NexusGlass(prominent: prominent)) }
}

/// The hand-drawn ring the web draws around one word (same path, on a 200x110 box).
struct HandDrawnRing: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 200, sy = rect.height / 110
        func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: rect.minX + x * sx, y: rect.minY + y * sy) }
        var p = Path()
        p.move(to: pt(170, 22))
        p.addCurve(to: pt(34, 20), control1: pt(140, 6), control2: pt(70, 4))
        p.addCurve(to: pt(26, 84), control1: pt(6, 33), control2: pt(2, 64))
        p.addCurve(to: pt(176, 86), control1: pt(56, 108), control2: pt(138, 110))
        p.addCurve(to: pt(170, 20), control1: pt(202, 69), control2: pt(198, 34))
        p.addCurve(to: pt(100, 9), control1: pt(150, 10), control2: pt(122, 8))
        return p
    }
}

/// Side-to-side shake for a rejected form, like the web and the tray.
struct ShakeEffect: GeometryEffect {
    var animatableData: CGFloat
    func effectValue(size: CGSize) -> ProjectionTransform {
        ProjectionTransform(CGAffineTransform(translationX: 6 * sin(animatableData * .pi * 4), y: 0))
    }
}

/// Package status wording and tone, identical on web, Windows tray and iOS. Green only for delivered.
enum PackageStatusText {
    static func label(_ status: String) -> String {
        switch status {
        case "delivered": return "Delivered"
        case "out_for_delivery": return "Out for delivery"
        case "in_transit": return "In transit"
        case "info_received": return "Label created"
        case "pending": return "Pending"
        case "exception": return "Exception"
        case "expired": return "Expired"
        default: return status.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }

    static func tone(_ status: String) -> NexusTone {
        switch status {
        case "delivered": return .healthy
        case "out_for_delivery", "in_transit": return .active
        case "exception": return .critical
        case "expired": return .warning
        default: return .neutral
        }
    }
}

struct StatusPill: View {
    let label: String
    let tone: NexusTone

    var body: some View {
        HStack(spacing: 6) {
            Circle()
                .fill(tone.dot)
                .frame(width: 6, height: 6)
                .accessibilityHidden(true)
            Text(label)
                .font(.caption2.weight(.semibold))
                .foregroundStyle(tone.text)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 4)
        .background(tone.badgeBg)
        .overlay(
            Capsule()
                .strokeBorder(tone.cardBorder, lineWidth: 1)
        )
        .clipShape(Capsule())
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Status: \(label)")
    }
}

struct FleetMicroTile: View {
    let label: String
    let value: String
    let progress: Double?
    let caption: String
    let tone: NexusTone
    var iconName: String = "waveform.path.ecg"

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(alignment: .center) {
                HStack(spacing: 5) {
                    Circle()
                        .fill(tone.dot)
                        .frame(width: 6, height: 6)
                        .accessibilityHidden(true)
                    Text(label)
                        .font(.system(size: 10, weight: .regular))
                        .tracking(1.2)
                        .foregroundStyle(NexusColors.textMuted)
                }
                Spacer()
                Image(systemName: iconName)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(tone == .neutral ? NexusColors.textMuted : tone.text)
                    .frame(width: 26, height: 26)
                    .background(Color(hex: 0x1A1D23))
                    .overlay(
                        RoundedRectangle(cornerRadius: 7)
                            .strokeBorder(tone == .neutral ? NexusColors.borderStrong : tone.cardBorder, lineWidth: 1)
                    )
                    .clipShape(RoundedRectangle(cornerRadius: 7))
                    .accessibilityHidden(true)
            }

            Text(value)
                .font(.title3.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(tone == .neutral ? NexusColors.textPrimary : tone.text)
                .lineLimit(1)

            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule()
                        .fill(Color(hex: 0x232730))
                        .frame(height: 3)
                    Capsule()
                        .fill(tone.dot)
                        .frame(
                            width: max(0, min(geo.size.width, geo.size.width * (progress ?? 0))),
                            height: 3
                        )
                }
            }
            .frame(height: 3)

            Text(caption)
                .font(.system(size: 11))
                .foregroundStyle(NexusColors.textMuted)
                .lineLimit(1)
        }
        .padding(13)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(hex: 0x14161A))
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(NexusColors.border, lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(label): \(value), \(caption)")
    }
}

enum FlowFinAvatarStyle {
    case violet
    case emerald
    case blue
    case teal

    var bg: Color {
        switch self {
        case .violet: return Color(hex: 0x3B1B72)
        case .emerald: return Color(hex: 0x0F3A22)
        case .blue: return Color(hex: 0x14295A)
        case .teal: return Color(hex: 0x0E3A3A)
        }
    }

    var fg: Color {
        switch self {
        case .violet: return Color(hex: 0xC4B5FD)
        case .emerald: return Color(hex: 0x4ADE80)
        case .blue: return Color(hex: 0x93C5FD)
        case .teal: return Color(hex: 0x5EEAD4)
        }
    }
}

struct FlowFinRowAvatar: View {
    let systemImage: String
    let style: FlowFinAvatarStyle

    var body: some View {
        Image(systemName: systemImage)
            .font(.system(size: 14, weight: .semibold))
            .foregroundStyle(style.fg)
            .frame(width: 36, height: 36)
            .background(style.bg)
            .clipShape(Circle())
            .accessibilityHidden(true)
    }
}

struct FlowFinCategoryChip: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.system(size: 11, weight: .medium))
            .foregroundStyle(NexusColors.textPrimary)
            .padding(.horizontal, 9)
            .padding(.vertical, 3)
            .overlay(
                RoundedRectangle(cornerRadius: 6)
                    .strokeBorder(NexusColors.flowChipBorder, lineWidth: 1)
            )
    }
}

struct FlowFinStatusBadge: View {
    let label: String
    let isPrimary: Bool

    var body: some View {
        Text(label)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(isPrimary ? NexusColors.pillActiveFg : NexusColors.textPrimary)
            .padding(.horizontal, 12)
            .padding(.vertical, 5)
            .background(isPrimary ? NexusColors.pillActiveBg : NexusColors.flowMutedBadgeBg)
            .clipShape(RoundedRectangle(cornerRadius: 6))
    }
}

struct NexusEmptyCard: View {
    let title: String
    let message: String
    let systemImage: String

    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: systemImage)
                .font(.title2)
                .foregroundStyle(NexusColors.textMuted)
                .accessibilityHidden(true)
            Text(title)
                .font(.headline)
                .foregroundStyle(NexusColors.textPrimary)
            Text(message)
                .font(.subheadline)
                .foregroundStyle(NexusColors.textSecondary)
                .multilineTextAlignment(.center)
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(NexusColors.surface)
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(NexusColors.border, lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 14))
    }
}

struct NexusErrorBanner: View {
    let message: String
    var onRetry: (() -> Void)?

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(NexusColors.criticalText)
                .accessibilityHidden(true)
            Text(message)
                .font(.footnote)
                .foregroundStyle(NexusColors.criticalText)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let onRetry {
                Button("Retry", action: onRetry)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(NexusColors.textPrimary)
                    .frame(minWidth: 44, minHeight: 44)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(NexusColors.criticalBg)
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .strokeBorder(NexusColors.criticalBorder, lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 10))
    }
}

enum NexusDateFormat {
    static func parse(_ iso: String?) -> Date? {
        guard let iso, !iso.isEmpty else { return nil }
        let withFrac = ISO8601DateFormatter()
        withFrac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = withFrac.date(from: iso) { return d }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        return plain.date(from: iso)
    }

    static func shortTime(_ iso: String?) -> String {
        guard let d = parse(iso) else { return "Never" }
        return d.formatted(date: .abbreviated, time: .shortened)
    }

    static func duration(_ sec: Int) -> String {
        let days = sec / 86400
        let hours = (sec % 86400) / 3600
        if days > 0 { return "\(days)d \(hours)h" }
        let mins = (sec % 3600) / 60
        return "\(hours)h \(mins)m"
    }
}
