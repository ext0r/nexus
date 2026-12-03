import SwiftUI

enum NexusColors {
    static let canvas = Color(hex: 0x05060A)
    static let liliCanvas = Color(hex: 0x02040B)
    static let liliLauncher = Color(hex: 0x17181C)
    static let liliTile = Color(hex: 0x14151A)
    static let liliTileBorder = Color(hex: 0x1B1D24)
    static let rail = Color(hex: 0x060608)
    static let surface = Color(hex: 0x0E1014)
    static let surfaceElevated = Color(hex: 0x15181C)
    static let border = Color(hex: 0x1F222A)
    static let borderStrong = Color(hex: 0x2B303C)

    static let textPrimary = Color(hex: 0xF5F7FA)
    static let textSecondary = Color(hex: 0xA0A7B4)
    static let textMuted = Color(hex: 0x9CA3AF)

    static let pillActiveBg = Color(hex: 0xFFFFFF)
    static let pillActiveFg = Color(hex: 0x09090B)
    static let flowMutedBadgeBg = Color(hex: 0x262626)
    static let flowChipBorder = Color(hex: 0x3A3A3A)
    static let accent = Color(hex: 0x7C3AED)
    static let accentText = Color(hex: 0xA78BFA)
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
}

enum NexusTone {
    case healthy
    case warning
    case critical
    case neutral

    var dot: Color {
        switch self {
        case .healthy: return NexusColors.healthyDot
        case .warning: return NexusColors.warningDot
        case .critical: return NexusColors.criticalDot
        case .neutral: return NexusColors.offlineDot
        }
    }

    var text: Color {
        switch self {
        case .healthy: return NexusColors.healthyText
        case .warning: return NexusColors.warningText
        case .critical: return NexusColors.criticalText
        case .neutral: return NexusColors.offlineText
        }
    }

    var cardBg: Color {
        switch self {
        case .healthy: return Color(hex: 0x0F1612)
        case .warning: return Color(hex: 0x17130C)
        case .critical: return Color(hex: 0x180F11)
        case .neutral: return Color(hex: 0x111316)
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
        case .neutral:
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
        }
    }

    var badgeBg: Color {
        switch self {
        case .healthy: return NexusColors.healthyBg
        case .warning: return NexusColors.warningBg
        case .critical: return NexusColors.criticalBg
        case .neutral: return NexusColors.surfaceElevated
        }
    }

    static func fromNodeStatus(_ status: String) -> NexusTone {
        switch status {
        case "online", "operational", "delivered":
            return .healthy
        case "degraded", "out_for_delivery", "in_transit":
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
            }
        }
        .accessibilityHidden(true)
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
