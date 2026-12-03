import Charts
import SwiftUI

struct MonitoringView: View {
    @EnvironmentObject private var session: AppSessionStore

    enum MonitorMode: String, CaseIterable {
        case pc = "Windows PC"
        case xcc = "XCC Fleet"
    }

    @State private var mode: MonitorMode = .pc
    @State private var selectedRange = "1h"
    @State private var pcAnalytics: PcAnalyticsResponse?
    @State private var xccAnalytics: XccAnalyticsResponse?

    private let ranges = ["15m", "1h", "6h", "24h", "7d", "30d"]

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    fleetHeaderBanner

                    Picker("Target", selection: $mode) {
                        ForEach(MonitorMode.allCases, id: \.self) { m in
                            Text(m.rawValue).tag(m)
                        }
                    }
                    .pickerStyle(.segmented)

                    if let err = session.monitoringError {
                        NexusErrorBanner(message: err) {
                            Task { await reloadAll() }
                        }
                    }

                    fleetKpiStrip

                    Picker("Range", selection: $selectedRange) {
                        ForEach(ranges, id: \.self) { r in
                            Text(r).tag(r)
                        }
                    }
                    .pickerStyle(.segmented)
                    .onChange(of: selectedRange) { _, _ in
                        Task { await loadHistoryCharts() }
                    }

                    if mode == .pc {
                        pcSection
                    } else {
                        xccSection
                    }
                }
                .padding(16)
            }
            .background(Color(hex: 0x0D0E10))
            .navigationTitle("Monitoring")
            .navigationBarTitleDisplayMode(.inline)
            .refreshable {
                await reloadAll()
            }
            .task {
                await loadHistoryCharts()
            }
        }
    }

    private var fleetHeaderBanner: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(mode == .pc ? "WORKSTATION TELEMETRY" : "FLEET DASHBOARD")
                .font(.system(size: 10, weight: .regular))
                .tracking(2.0)
                .foregroundStyle(NexusColors.textMuted)
            Text(mode == .pc ? "Quick health view for your PC" : "Quick health view for every server")
                .font(.title2.weight(.semibold))
                .foregroundStyle(NexusColors.textPrimary)
            Text("Review CPU, memory, disk, load, uptime, and throughput at a glance. Live cards refresh automatically.")
                .font(.caption)
                .foregroundStyle(NexusColors.textSecondary)
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(hex: 0x111214))
        .overlay(
            RoundedRectangle(cornerRadius: 22)
                .strokeBorder(Color(hex: 0x1F2227), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 22))
    }

    private var fleetKpiStrip: some View {
        let total = mode == .pc ? session.pcHosts.count : session.xccNodes.count
        let healthy = mode == .pc
            ? session.pcHosts.filter { $0.status == "online" }.count
            : session.xccNodes.filter { $0.status == "online" }.count
        let attention = mode == .pc
            ? 0
            : session.xccNodes.filter { $0.status == "degraded" || $0.status == "critical" }.count
        let offline = mode == .pc
            ? session.pcHosts.filter { $0.status == "offline" }.count
            : session.xccNodes.filter { $0.status == "offline" }.count

        return LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
            fleetKpiCard(title: mode == .pc ? "HOSTS" : "SERVERS", value: "\(total)", caption: "Paired nodes", tone: .neutral)
            fleetKpiCard(title: "HEALTHY", value: "\(healthy)", caption: "Live healthy telemetry", tone: .healthy)
            fleetKpiCard(title: "ATTENTION", value: "\(attention)", caption: "Warning or critical", tone: .warning)
            fleetKpiCard(title: "OFFLINE", value: "\(offline)", caption: "Disconnected nodes", tone: .neutral)
        }
    }

    private func fleetKpiCard(title: String, value: String, caption: String, tone: NexusTone) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title)
                .font(.system(size: 10, weight: .regular))
                .tracking(1.8)
                .foregroundStyle(tone == .neutral ? NexusColors.textMuted : tone.text)
            Text(value)
                .font(.title2.weight(.medium))
                .monospacedDigit()
                .foregroundStyle(NexusColors.textPrimary)
            Text(caption)
                .font(.caption2)
                .foregroundStyle(NexusColors.textMuted)
                .lineLimit(1)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(tone.cardGradient)
        .overlay(
            RoundedRectangle(cornerRadius: 18)
                .strokeBorder(tone.cardBorder, lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 18))
    }

    @ViewBuilder
    private var pcSection: some View {
        if session.pcHosts.isEmpty {
            NexusEmptyCard(
                title: "No Windows PC Paired",
                message: "Generate a windows_agent pairing code in the Console tab and pair Nexus.Agent on your PC.",
                systemImage: "desktopcomputer"
            )
        } else {
            ForEach(session.pcHosts) { host in
                pcHostCard(host)
            }

            if let pcAnalytics, !pcAnalytics.points.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    Text("CPU HISTORY (\(pcAnalytics.range.uppercased()))")
                        .font(.system(size: 10, weight: .regular))
                        .tracking(1.6)
                        .foregroundStyle(NexusColors.textMuted)

                    Chart {
                        ForEach(pcAnalytics.points) { pt in
                            if let d = NexusDateFormat.parse(pt.bucketAt), let cpu = pt.cpuPctAvg, !pt.isOfflineGap {
                                LineMark(
                                    x: .value("Time", d),
                                    y: .value("CPU %", cpu)
                                )
                                .foregroundStyle(NexusColors.healthyText)
                            }
                        }
                    }
                    .chartYScale(domain: 0...100)
                    .frame(height: 180)
                }
                .padding(16)
                .background(Color(hex: 0x111316))
                .overlay(
                    RoundedRectangle(cornerRadius: 20)
                        .strokeBorder(NexusColors.border, lineWidth: 1)
                )
                .clipShape(RoundedRectangle(cornerRadius: 20))
            }
        }
    }

    private func pcHostCard(_ host: PcHostSummary) -> some View {
        let tone = NexusTone.fromNodeStatus(host.status)
        let m = host.latestMetric
        let cpuRatio = (m?.cpuPct ?? 0) / 100.0
        let gpuRatio = (m?.gpuPct ?? 0) / 100.0
        let ramRatio = m.map { Double($0.ramUsedMb) / Double(max(1, $0.ramTotalMb)) } ?? 0
        let diskRatio = (m?.diskUsedPct ?? 0) / 100.0

        return VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                Image(systemName: "desktopcomputer")
                    .font(.system(size: 18, weight: .medium))
                    .foregroundStyle(tone.text)
                    .frame(width: 42, height: 42)
                    .background(tone.badgeBg)
                    .overlay(
                        RoundedRectangle(cornerRadius: 12)
                            .strokeBorder(tone.cardBorder, lineWidth: 1)
                    )
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                    .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 8) {
                        Text(host.hostname)
                            .font(.headline)
                            .foregroundStyle(NexusColors.textPrimary)
                        StatusPill(label: host.status.uppercased(), tone: tone)
                    }
                    Text("\(host.cpuModel) | \(host.gpuModel)")
                        .font(.caption.monospaced())
                        .foregroundStyle(NexusColors.textMuted)
                        .lineLimit(1)
                }
                Spacer()
            }

            LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
                FleetMicroTile(
                    label: "CPU",
                    value: m.map { "\(Int($0.cpuPct))%" } ?? "N/A",
                    progress: cpuRatio,
                    caption: m?.cpuTempC.map { "\(Int($0)) C package" } ?? "Live telemetry",
                    tone: tone,
                    iconName: "cpu"
                )
                FleetMicroTile(
                    label: "GPU",
                    value: m?.gpuPct.map { "\(Int($0))%" } ?? "N/A",
                    progress: gpuRatio,
                    caption: m?.gpuTempC.map { "\(Int($0)) C | \(m?.gpuVramUsedMb ?? 0) MB" } ?? "NVML telemetry",
                    tone: tone,
                    iconName: "display"
                )
                FleetMicroTile(
                    label: "RAM",
                    value: "\(Int(ramRatio * 100))%",
                    progress: ramRatio,
                    caption: m.map { String(format: "%.1f / %.1f GB", Double($0.ramUsedMb) / 1024.0, Double($0.ramTotalMb) / 1024.0) } ?? "No sample",
                    tone: tone,
                    iconName: "memorychip"
                )
                FleetMicroTile(
                    label: "DISK",
                    value: m.map { "\(Int($0.diskUsedPct))%" } ?? "N/A",
                    progress: diskRatio,
                    caption: m.map { String(format: "R %.0f / W %.0f KB/s", $0.diskReadKbps, $0.diskWriteKbps) } ?? "No sample",
                    tone: tone,
                    iconName: "internaldrive"
                )
                FleetMicroTile(
                    label: "UPTIME",
                    value: m.map { NexusDateFormat.duration($0.uptimeSec) } ?? "N/A",
                    progress: host.status == "online" ? 1.0 : 0.0,
                    caption: "Since Windows boot",
                    tone: tone,
                    iconName: "clock"
                )
                FleetMicroTile(
                    label: "NETWORK",
                    value: m.map { String(format: "%.0f KB/s", $0.netDownKbps) } ?? "N/A",
                    progress: nil,
                    caption: m.map { String(format: "Up %.0f KB/s", $0.netUpKbps) } ?? "No sample",
                    tone: .neutral,
                    iconName: "arrow.up.arrow.down"
                )
            }
        }
        .padding(18)
        .background(tone.cardGradient)
        .overlay(
            RoundedRectangle(cornerRadius: 24)
                .strokeBorder(tone.cardBorder, lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 24))
    }

    @ViewBuilder
    private var xccSection: some View {
        if session.xccNodes.isEmpty {
            NexusEmptyCard(
                title: "No XCC Nodes Paired",
                message: "Generate an xcc_agent pairing code in the Console tab and pair nexus-xcc-agent on your Amazon K2 VPS.",
                systemImage: "server.rack"
            )
        } else {
            ForEach(session.xccNodes) { node in
                xccNodeCard(node)
            }

            if let xccAnalytics, !xccAnalytics.points.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    Text("NODE CPU HISTORY (\(xccAnalytics.range.uppercased()))")
                        .font(.system(size: 10, weight: .regular))
                        .tracking(1.6)
                        .foregroundStyle(NexusColors.textMuted)

                    Chart {
                        ForEach(xccAnalytics.points) { pt in
                            if let d = NexusDateFormat.parse(pt.bucketAt), let cpu = pt.cpuPctAvg, !pt.isOfflineGap {
                                LineMark(
                                    x: .value("Time", d),
                                    y: .value("CPU %", cpu)
                                )
                                .foregroundStyle(NexusColors.healthyText)
                            }
                        }
                    }
                    .chartYScale(domain: 0...100)
                    .frame(height: 180)
                }
                .padding(16)
                .background(Color(hex: 0x111316))
                .overlay(
                    RoundedRectangle(cornerRadius: 20)
                        .strokeBorder(NexusColors.border, lineWidth: 1)
                )
                .clipShape(RoundedRectangle(cornerRadius: 20))
            }
        }
    }

    private func xccNodeCard(_ node: XccNodeSummary) -> some View {
        let tone = NexusTone.fromNodeStatus(node.status)
        let m = node.latestMetric
        let cpuRatio = (m?.cpuPct ?? 0) / 100.0
        let ramRatio = m.map { Double($0.ramUsedMb) / Double(max(1, $0.ramTotalMb)) } ?? 0
        let diskRatio = m.map { $0.diskUsedGb / max(0.1, $0.diskTotalGb) } ?? 0
        let swapRatio = m.flatMap { $0.swapTotalMb > 0 ? Double($0.swapUsedMb) / Double($0.swapTotalMb) : nil }

        return VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                Image(systemName: "server.rack")
                    .font(.system(size: 18, weight: .medium))
                    .foregroundStyle(tone.text)
                    .frame(width: 42, height: 42)
                    .background(tone.badgeBg)
                    .overlay(
                        RoundedRectangle(cornerRadius: 12)
                            .strokeBorder(tone.cardBorder, lineWidth: 1)
                    )
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                    .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 8) {
                        Text(node.name)
                            .font(.headline)
                            .foregroundStyle(NexusColors.textPrimary)
                        StatusPill(label: node.status.uppercased(), tone: tone)
                    }
                    Text("\(node.hostname) | \(node.osInfo)")
                        .font(.caption.monospaced())
                        .foregroundStyle(NexusColors.textMuted)
                        .lineLimit(1)
                }
                Spacer()
            }

            LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
                FleetMicroTile(
                    label: "CPU",
                    value: m.map { "\(Int($0.cpuPct))%" } ?? "N/A",
                    progress: cpuRatio,
                    caption: "\(node.cpuCores) cores",
                    tone: tone,
                    iconName: "cpu"
                )
                FleetMicroTile(
                    label: "RAM",
                    value: "\(Int(ramRatio * 100))%",
                    progress: ramRatio,
                    caption: m.map { String(format: "%.1f / %.1f GB", Double($0.ramUsedMb) / 1024.0, Double($0.ramTotalMb) / 1024.0) } ?? "No sample",
                    tone: tone,
                    iconName: "memorychip"
                )
                FleetMicroTile(
                    label: "DISK",
                    value: "\(Int(diskRatio * 100))%",
                    progress: diskRatio,
                    caption: m.map { String(format: "%.1f / %.0f GB", $0.diskUsedGb, $0.diskTotalGb) } ?? "No sample",
                    tone: tone,
                    iconName: "internaldrive"
                )
                FleetMicroTile(
                    label: "LOAD",
                    value: m.map { String(format: "%.2f", $0.load1m) } ?? "N/A",
                    progress: m.map { min(1.0, $0.load1m / Double(max(1, node.cpuCores))) },
                    caption: m.map { String(format: "5m %.2f | 15m %.2f", $0.load5m, $0.load15m) } ?? "No sample",
                    tone: tone,
                    iconName: "waveform.path.ecg"
                )
                FleetMicroTile(
                    label: "UPTIME",
                    value: m.map { NexusDateFormat.duration($0.uptimeSec) } ?? "N/A",
                    progress: node.status == "offline" ? 0.0 : 1.0,
                    caption: "Since reboot",
                    tone: tone,
                    iconName: "clock"
                )
                FleetMicroTile(
                    label: "SWAP",
                    value: swapRatio.map { "\(Int($0 * 100))%" } ?? "Off",
                    progress: swapRatio,
                    caption: m.flatMap { $0.swapTotalMb > 0 ? "\($0.swapUsedMb) / \($0.swapTotalMb) MB" : nil } ?? "Swap disabled",
                    tone: .neutral,
                    iconName: "arrow.up.arrow.down"
                )
            }
        }
        .padding(18)
        .background(tone.cardGradient)
        .overlay(
            RoundedRectangle(cornerRadius: 24)
                .strokeBorder(tone.cardBorder, lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 24))
    }

    private func reloadAll() async {
        await session.refreshMonitoring()
        await loadHistoryCharts()
    }

    private func loadHistoryCharts() async {
        if let pcId = session.pcHosts.first?.id {
            pcAnalytics = try? await session.api.fetchPcAnalytics(hostId: pcId, range: selectedRange)
        }
        if let xccId = session.xccNodes.first?.id {
            xccAnalytics = try? await session.api.fetchXccAnalytics(nodeId: xccId, range: selectedRange)
        }
    }
}
