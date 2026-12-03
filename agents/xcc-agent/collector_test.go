package main

import (
	"math"
	"testing"
)

func TestParseProcStatCPU(t *testing.T) {
	sample := "cpu  100 0 50 800 50 0 0 0 0 0\ncpu0 50 0 25 400 25 0 0 0 0 0\n"
	idle, total, ok := parseProcStatCPU(sample)
	if !ok {
		t.Fatal("expected parseProcStatCPU to succeed")
	}
	if idle != 850 || total != 1000 {
		t.Fatalf("unexpected CPU totals: idle=%d total=%d", idle, total)
	}
}

func TestParseProcMemInfo(t *testing.T) {
	sample := `MemTotal:       16384000 kB
MemFree:         2048000 kB
MemAvailable:    8192000 kB
SwapTotal:       2097152 kB
SwapFree:        1048576 kB
`
	ramTotal, ramAvail, swapTotal, swapFree := parseProcMemInfo(sample)
	if ramTotal != 16000 || ramAvail != 8000 || swapTotal != 2048 || swapFree != 1024 {
		t.Fatalf("unexpected memory values: %d %d %d %d", ramTotal, ramAvail, swapTotal, swapFree)
	}
}

func TestParseProcLoadAvgAndOsRelease(t *testing.T) {
	l1, l5, l15 := parseProcLoadAvg("0.75 0.90 0.91 1/312 10421\n")
	if math.Abs(l1-0.75) > 0.001 || math.Abs(l5-0.90) > 0.001 || math.Abs(l15-0.91) > 0.001 {
		t.Fatalf("unexpected load values: %v %v %v", l1, l5, l15)
	}

	osName := parseOsPrettyName("NAME=\"Ubuntu\"\nPRETTY_NAME=\"Ubuntu 24.04.2 LTS\"\n")
	if osName != "Ubuntu 24.04.2 LTS" {
		t.Fatalf("unexpected os name: %q", osName)
	}
}
