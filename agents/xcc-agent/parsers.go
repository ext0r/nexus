package main

import (
	"bufio"
	"math"
	"strconv"
	"strings"
)

func parseProcStatCPU(content string) (uint64, uint64, bool) {
	scanner := bufio.NewScanner(strings.NewReader(content))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "cpu ") {
			continue
		}
		fields := strings.Fields(line)[1:]
		if len(fields) < 4 {
			return 0, 0, false
		}
		var total uint64
		var idle uint64
		for i, f := range fields {
			v, err := strconv.ParseUint(f, 10, 64)
			if err != nil {
				continue
			}
			total += v
			if i == 3 || i == 4 {
				idle += v
			}
		}
		return idle, total, true
	}
	return 0, 0, false
}

func parseProcMemInfo(content string) (ramTotalMb, ramAvailMb, swapTotalMb, swapFreeMb int) {
	var memTotalKb, memFreeKb, memAvailKb, swapTotalKb, swapFreeKb int64
	hasAvail := false
	scanner := bufio.NewScanner(strings.NewReader(content))
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) < 2 {
			continue
		}
		val, err := strconv.ParseInt(fields[1], 10, 64)
		if err != nil {
			continue
		}
		switch fields[0] {
		case "MemTotal:":
			memTotalKb = val
		case "MemFree:":
			memFreeKb = val
		case "MemAvailable:":
			memAvailKb = val
			hasAvail = true
		case "SwapTotal:":
			swapTotalKb = val
		case "SwapFree:":
			swapFreeKb = val
		}
	}
	if !hasAvail {
		memAvailKb = memFreeKb
	}
	return int(memTotalKb / 1024), int(memAvailKb / 1024), int(swapTotalKb / 1024), int(swapFreeKb / 1024)
}

func parseProcLoadAvg(content string) (float64, float64, float64) {
	fields := strings.Fields(content)
	if len(fields) < 3 {
		return 0, 0, 0
	}
	l1, _ := strconv.ParseFloat(fields[0], 64)
	l5, _ := strconv.ParseFloat(fields[1], 64)
	l15, _ := strconv.ParseFloat(fields[2], 64)
	return l1, l5, l15
}

func parseOsPrettyName(content string) string {
	scanner := bufio.NewScanner(strings.NewReader(content))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if strings.HasPrefix(line, "PRETTY_NAME=") {
			val := strings.TrimPrefix(line, "PRETTY_NAME=")
			return strings.Trim(val, `"'`)
		}
	}
	return "Linux"
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func maxFloat(a, b float64) float64 {
	if a > b {
		return a
	}
	return b
}
