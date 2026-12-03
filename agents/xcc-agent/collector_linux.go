//go:build linux

package main

import (
	"bufio"
	"bytes"
	"context"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type HostCollector struct {
	prevIdle  uint64
	prevTotal uint64
	hasPrev   bool
	prevNetRx uint64
	prevNetTx uint64
	hasNet    bool
	prevNetAt time.Time
}

func NewHostCollector() *HostCollector {
	return &HostCollector{}
}

func (hc *HostCollector) HostMeta(name, location string) HeartbeatPayload {
	hostname, _ := os.Hostname()
	if hostname == "" {
		hostname = "xcc-node"
	}
	displayName := name
	if displayName == "" {
		displayName = hostname
	}
	var locPtr *string
	if strings.TrimSpace(location) != "" {
		l := strings.TrimSpace(location)
		locPtr = &l
	}

	osInfo := readOsPrettyName("/etc/os-release")
	memTotalMb, _ := readMemInfoMb("/proc/meminfo")
	_, diskTotalGb := readRootDiskGb("/")

	return HeartbeatPayload{
		Name:         displayName,
		Hostname:     hostname,
		Location:     locPtr,
		OsInfo:       osInfo,
		InstanceType: "amazon_k2_ubuntu",
		CpuCores:     runtime.NumCPU(),
		RamTotalMb:   memTotalMb,
		DiskTotalGb:  diskTotalGb,
	}
}

func (hc *HostCollector) CollectSample() (MetricPoint, error) {
	now := time.Now().UTC()
	cpuPct := hc.sampleCPUPercent()
	ramTotalMb, ramAvailMb, swapTotalMb, swapFreeMb := readMemStats("/proc/meminfo")
	ramUsedMb := ramTotalMb - ramAvailMb
	if ramUsedMb < 0 {
		ramUsedMb = 0
	}
	swapUsedMb := swapTotalMb - swapFreeMb
	if swapUsedMb < 0 {
		swapUsedMb = 0
	}

	diskUsedGb, diskTotalGb := readRootDiskGb("/")
	load1, load5, load15 := readLoadAvg("/proc/loadavg")
	uptimeSec := readUptimeSec("/proc/uptime")
	netDownKbps, netUpKbps := hc.sampleNetKbps(now)

	return MetricPoint{
		RecordedAt:  now.Format(time.RFC3339Nano),
		CpuPct:      round2(cpuPct),
		RamUsedMb:   ramUsedMb,
		RamTotalMb:  maxInt(ramTotalMb, 1),
		SwapUsedMb:  swapUsedMb,
		SwapTotalMb: swapTotalMb,
		DiskUsedGb:  round2(diskUsedGb),
		DiskTotalGb: round2(maxFloat(diskTotalGb, 0.1)),
		Load1m:      round2(load1),
		Load5m:      round2(load5),
		Load15m:     round2(load15),
		NetUpKbps:   round2(netUpKbps),
		NetDownKbps: round2(netDownKbps),
		UptimeSec:   uptimeSec,
	}, nil
}

func (hc *HostCollector) CollectSystemdServices(units []string) []ServiceStatusItem {
	out := make([]ServiceStatusItem, 0, len(units))
	for _, rawUnit := range units {
		unit := strings.TrimSpace(rawUnit)
		if unit == "" {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		cmd := exec.CommandContext(ctx, "systemctl", "show", unit, "--property=ActiveState,SubState")
		var buf bytes.Buffer
		cmd.Stdout = &buf
		err := cmd.Run()
		cancel()

		activeState := "unknown"
		subState := "unknown"
		if err == nil {
			for _, line := range strings.Split(buf.String(), "\n") {
				if strings.HasPrefix(line, "ActiveState=") {
					activeState = strings.TrimSpace(strings.TrimPrefix(line, "ActiveState="))
				} else if strings.HasPrefix(line, "SubState=") {
					subState = strings.TrimSpace(strings.TrimPrefix(line, "SubState="))
				}
			}
		}
		out = append(out, ServiceStatusItem{
			UnitName:    unit,
			ActiveState: activeState,
			SubState:    subState,
		})
	}
	return out
}

func (hc *HostCollector) sampleCPUPercent() float64 {
	raw, err := os.ReadFile("/proc/stat")
	if err != nil {
		return 0
	}
	idle, total, ok := parseProcStatCPU(string(raw))
	if !ok {
		return 0
	}
	if !hc.hasPrev || total <= hc.prevTotal {
		hc.prevIdle = idle
		hc.prevTotal = total
		hc.hasPrev = true
		return 0
	}
	deltaTotal := float64(total - hc.prevTotal)
	deltaIdle := float64(idle - hc.prevIdle)
	hc.prevIdle = idle
	hc.prevTotal = total
	if deltaTotal <= 0 {
		return 0
	}
	usage := ((deltaTotal - deltaIdle) / deltaTotal) * 100.0
	if usage < 0 {
		return 0
	}
	if usage > 100 {
		return 100
	}
	return usage
}

func (hc *HostCollector) sampleNetKbps(now time.Time) (float64, float64) {
	raw, err := os.ReadFile("/proc/net/dev")
	if err != nil {
		return 0, 0
	}
	rxBytes, txBytes := parseProcNetDev(string(raw))
	if !hc.hasNet {
		hc.prevNetRx = rxBytes
		hc.prevNetTx = txBytes
		hc.prevNetAt = now
		hc.hasNet = true
		return 0, 0
	}
	elapsed := now.Sub(hc.prevNetAt).Seconds()
	if elapsed <= 0 || rxBytes < hc.prevNetRx || txBytes < hc.prevNetTx {
		hc.prevNetRx = rxBytes
		hc.prevNetTx = txBytes
		hc.prevNetAt = now
		return 0, 0
	}
	rxKbps := float64(rxBytes-hc.prevNetRx) * 8.0 / 1000.0 / elapsed
	txKbps := float64(txBytes-hc.prevNetTx) * 8.0 / 1000.0 / elapsed
	hc.prevNetRx = rxBytes
	hc.prevNetTx = txBytes
	hc.prevNetAt = now
	return rxKbps, txKbps
}

func readRootDiskGb(path string) (float64, float64) {
	var stat syscall.Statfs_t
	if err := syscall.Statfs(path, &stat); err != nil {
		return 0, 0
	}
	totalBytes := float64(stat.Blocks) * float64(stat.Bsize)
	availBytes := float64(stat.Bavail) * float64(stat.Bsize)
	usedBytes := totalBytes - availBytes
	if usedBytes < 0 {
		usedBytes = 0
	}
	const gb = 1024.0 * 1024.0 * 1024.0
	return round2(usedBytes / gb), round2(totalBytes / gb)
}

func readOsPrettyName(path string) string {
	raw, err := os.ReadFile(path)
	if err != nil {
		return "Linux"
	}
	return parseOsPrettyName(string(raw))
}

func readMemInfoMb(path string) (int, int) {
	total, avail, _, _ := readMemStats(path)
	return total, avail
}

func readMemStats(path string) (int, int, int, int) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return 1024, 512, 0, 0
	}
	return parseProcMemInfo(string(raw))
}

func readLoadAvg(path string) (float64, float64, float64) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return 0, 0, 0
	}
	return parseProcLoadAvg(string(raw))
}

func readUptimeSec(path string) int64 {
	raw, err := os.ReadFile(path)
	if err != nil {
		return 0
	}
	fields := strings.Fields(string(raw))
	if len(fields) == 0 {
		return 0
	}
	val, err := strconv.ParseFloat(fields[0], 64)
	if err != nil || val < 0 {
		return 0
	}
	return int64(val)
}

func parseProcNetDev(content string) (uint64, uint64) {
	var totalRx, totalTx uint64
	scanner := bufio.NewScanner(strings.NewReader(content))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		colon := strings.IndexByte(line, ':')
		if colon <= 0 {
			continue
		}
		iface := strings.TrimSpace(line[:colon])
		if iface == "lo" {
			continue
		}
		fields := strings.Fields(line[colon+1:])
		if len(fields) < 9 {
			continue
		}
		rx, _ := strconv.ParseUint(fields[0], 10, 64)
		tx, _ := strconv.ParseUint(fields[8], 10, 64)
		totalRx += rx
		totalTx += tx
	}
	return totalRx, totalTx
}
