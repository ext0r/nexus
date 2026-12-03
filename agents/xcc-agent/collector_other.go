//go:build !linux

package main

import (
	"os"
	"runtime"
	"strings"
	"time"
)

type HostCollector struct{}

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
	return HeartbeatPayload{
		Name:         displayName,
		Hostname:     hostname,
		Location:     locPtr,
		OsInfo:       runtime.GOOS,
		InstanceType: "amazon_k2_ubuntu",
		CpuCores:     runtime.NumCPU(),
		RamTotalMb:   4096,
		DiskTotalGb:  50,
	}
}

func (hc *HostCollector) CollectSample() (MetricPoint, error) {
	return MetricPoint{
		RecordedAt:  time.Now().UTC().Format(time.RFC3339Nano),
		CpuPct:      0,
		RamUsedMb:   0,
		RamTotalMb:  4096,
		SwapUsedMb:  0,
		SwapTotalMb: 0,
		DiskUsedGb:  0,
		DiskTotalGb: 50,
	}, nil
}

func (hc *HostCollector) CollectSystemdServices(units []string) []ServiceStatusItem {
	return nil
}
