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
            .background(NexusColors.canvas)
            .navigationTitle("Monitoring")
            .refreshable {
                await reloadAll()
            }
            .task {
                await loadHistoryCharts()
            }
        }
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
                        .font(.caption.weight(.semibold))
                        .tracking(0.8)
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
                .background(NexusColors.surface)
                .overlay(
                    RoundedRectangle(cornerRadius: 14)
                        .strokeBorder(NexusColors.border, lineWidth: 1)
                )
                .clipShape(RoundedRectangle(cornerRadius: 14))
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
            HStack {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 8) {
                        Text(host.hostname)
                            .font(.headline)
                            .foregroundStyle(NexusColors.textPrimary)
                        StatusPill(label: host.status.uppercased(), tone: tone)
                    }
                    Text("\(host.cpuModel) | \(host.gpuModel)")
                        .font(.caption)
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
                    tone: tone
                )
                FleetMicroTile(
                    label: "GPU",
                    value: m?.gpuPct.map { "\(Int($0))%" } ?? "N/A",
                    progress: gpuRatio,
                    caption: m?.gpuTempC.map { "\(Int($0)) C | \(m?.gpuVramUsedMb ?? 0) MB VRAM" } ?? "NVML telemetry",
                    tone: tone
                )
                FleetMicroTile(
                    label: "RAM",
                    value: "\(Int(ramRatio * 100))%",
                    progress: ramRatio,
                    caption: m.map { String(format: "%.1f / %.1f GB", Double($0.ramUsedMb) / 1024.0, Double($0.ramTotalMb) / 1024.0) } ?? "No sample",
                    tone: tone
                )
                FleetMicroTile(
                    label: "DISK",
                    value: m.map { "\(Int($0.diskUsedPct))%" } ?? "N/A",
                    progress: diskRatio,
                    caption: m.map { String(format: "R %.0f / W %.0f KB/s", $0.diskReadKbps, $0.diskWriteKbps) } ?? "No sample",
                    tone: tone
                )
                FleetMicroTile(
                    label: "UPTIME",
                    value: m.map { NexusDateFormat.duration($0.uptimeSec) } ?? "N/A",
                    progress: host.status == "online" ? 1.0 : 0.0,
                    caption: "Since Windows boot",
                    tone: tone
                )
                FleetMicroTile(
                    label: "NETWORK",
                    value: m.map { String(format: "%.0f KB/s", $0.netDownKbps) } ?? "N/A",
                    progress: nil,
                    caption: m.map { String(format: "Up %.0f KB/s", $0.netUpKbps) } ?? "No sample",
                    tone: .neutral
                )
            }
        }
        .padding(16)
        .background(tone.cardBg)
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(tone.cardBorder, lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 14))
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
                        .font(.caption.weight(.semibold))
                        .tracking(0.8)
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
                .background(NexusColors.surface)
                .overlay(
                    RoundedRectangle(cornerRadius: 14)
                        .strokeBorder(NexusColors.border, lineWidth: 1)
                )
                .clipShape(RoundedRectangle(cornerRadius: 14))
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
            HStack {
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
                    tone: tone
                )
                FleetMicroTile(
                    label: "RAM",
                    value: "\(Int(ramRatio * 100))%",
                    progress: ramRatio,
                    caption: m.map { String(format: "%.1f / %.1f GB", Double($0.ramUsedMb) / 1024.0, Double($0.ramTotalMb) / 1024.0) } ?? "No sample",
                    tone: tone
                )
                FleetMicroTile(
                    label: "DISK",
                    value: "\(Int(diskRatio * 100))%",
                    progress: diskRatio,
                    caption: m.map { String(format: "%.1f / %.0f GB", $0.diskUsedGb, $0.diskTotalGb) } ?? "No sample",
                    tone: tone
                )
                FleetMicroTile(
                    label: "LOAD",
                    value: m.map { String(format: "%.2f", $0.load1m) } ?? "N/A",
                    progress: m.map { min(1.0, $0.load1m / Double(max(1, node.cpuCores))) },
                    caption: m.map { String(format: "5m %.2f | 15m %.2f", $0.load5m, $0.load15m) } ?? "No sample",
                    tone: tone
                )
                FleetMicroTile(
                    label: "UPTIME",
                    value: m.map { NexusDateFormat.duration($0.uptimeSec) } ?? "N/A",
                    progress: node.status == "offline" ? 0.0 : 1.0,
                    caption: "Since reboot",
                    tone: tone
                )
                FleetMicroTile(
                    label: "SWAP",
                    value: swapRatio.map { "\(Int($0 * 100))%" } ?? "Off",
                    progress: swapRatio,
                    caption: m.flatMap { $0.swapTotalMb > 0 ? "\($0.swapUsedMb) / \($0.swapTotalMb) MB" : nil } ?? "Swap disabled",
                    tone: .neutral
                )
            }
        }
        .padding(16)
        .background(tone.cardBg)
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(tone.cardBorder, lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 14))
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
