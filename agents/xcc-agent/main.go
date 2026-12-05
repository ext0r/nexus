package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

type AgentConfig struct {
	ServerURL   string   `json:"serverUrl"`
	DeviceToken string   `json:"deviceToken"`
	NodeName    string   `json:"nodeName"`
	Location    string   `json:"location,omitempty"`
	Services    []string `json:"services,omitempty"`
	Actions     []string `json:"actions,omitempty"`
}

func main() {
	pairCode := flag.String("pair", "", "One-time Nexus device pairing code")
	serverURL := flag.String("server", "https://api.n3xusapp.dev", "Nexus backend base URL")
	nodeName := flag.String("name", "", "Human-readable node label (defaults to hostname)")
	location := flag.String("location", "", "Region or datacenter label")
	servicesCsv := flag.String("services", "", "Comma-separated systemd unit names to monitor")
	configPath := flag.String("config", "/etc/nexus-xcc-agent/config.json", "Path to agent config JSON")
	bufferPath := flag.String("buffer", "/var/lib/nexus-xcc-agent/buffer.json", "Offline metric buffer path")
	probe := flag.Bool("probe", false, "Collect and print one sample then exit")
	flag.Parse()

	collector := NewHostCollector()
	if *probe {
		_, _ = collector.CollectSample()
		time.Sleep(150 * time.Millisecond)
		sample, err := collector.CollectSample()
		if err != nil {
			log.Fatalf("probe failed: %v", err)
		}
		meta := collector.HostMeta(*nodeName, *location)
		out, _ := json.MarshalIndent(map[string]any{
			"host":   meta,
			"sample": sample,
		}, "", "  ")
		fmt.Println(string(out))
		return
	}

	if *pairCode != "" {
		base := strings.TrimRight(*serverURL, "/")
		client := NewApiClient(base, "")
		meta := collector.HostMeta(*nodeName, *location)
		res, err := client.CompletePairing(*pairCode, meta.Name, meta.Hostname)
		if err != nil {
			log.Fatalf("pairing failed: %v", err)
		}
		cfg := AgentConfig{
			ServerURL:   base,
			DeviceToken: res.DeviceToken,
			NodeName:    meta.Name,
			Location:    strings.TrimSpace(*location),
			Services:    splitCsv(*servicesCsv),
			Actions:     DefaultActions,
		}
		if err := writeConfig(*configPath, cfg); err != nil {
			log.Fatalf("failed to write config: %v", err)
		}
		fmt.Printf("Paired XCC node %q (device %s) and saved config to %s\n", cfg.NodeName, res.Device.ID, *configPath)
		return
	}

	cfg, err := readConfig(*configPath)
	if err != nil {
		log.Fatalf("failed to load config (%s): %v", *configPath, err)
	}

	client := NewApiClient(strings.TrimRight(cfg.ServerURL, "/"), cfg.DeviceToken)
	ring := loadBuffer(*bufferPath)

	// Warm CPU/network baselines
	_, _ = collector.CollectSample()
	time.Sleep(250 * time.Millisecond)

	sendHeartbeat := func() {
		meta := collector.HostMeta(cfg.NodeName, cfg.Location)
		if err := client.SendHeartbeat(meta); err != nil {
			log.Printf("heartbeat warning: %v", err)
		}
	}
	sendHeartbeat()

	sampleTicker := time.NewTicker(10 * time.Second)
	heartbeatTicker := time.NewTicker(15 * time.Second)
	serviceTicker := time.NewTicker(30 * time.Second)
	commandTicker := time.NewTicker(5 * time.Second)
	defer commandTicker.Stop()
	defer sampleTicker.Stop()
	defer heartbeatTicker.Stop()
	defer serviceTicker.Stop()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

	for {
		select {
		case <-sigCh:
			saveBuffer(*bufferPath, ring)
			log.Println("nexus-xcc-agent shutting down cleanly.")
			return
		case <-heartbeatTicker.C:
			sendHeartbeat()
		case <-sampleTicker.C:
			sample, err := collector.CollectSample()
			if err != nil {
				log.Printf("collect warning: %v", err)
				continue
			}
			ring = append(ring, sample)
			if len(ring) > 3600 {
				ring = ring[len(ring)-3600:]
			}
			chunkSize := minInt(len(ring), 200)
			if err := client.SendMetricsBatch(ring[:chunkSize]); err != nil {
				log.Printf("metrics upload deferred (%d buffered): %v", len(ring), err)
				saveBuffer(*bufferPath, ring)
			} else {
				ring = ring[chunkSize:]
				saveBuffer(*bufferPath, ring)
			}
		case <-commandTicker.C:
			commands, err := client.PollCommands()
			if err != nil {
				continue // older API without the command channel, or offline
			}
			for _, cmd := range commands {
				result := RunAction(cfg, cmd)
				log.Printf("action %s %s: ok=%v", cmd.Kind, cmd.Unit, result.Ok)
				if err := client.SendCommandResult(cmd.ID, result); err != nil {
					log.Printf("action result upload warning: %v", err)
				}
			}
		case <-serviceTicker.C:
			if len(cfg.Services) > 0 {
				svcs := collector.CollectSystemdServices(cfg.Services)
				if err := client.SendServices(svcs); err != nil {
					log.Printf("service status upload warning: %v", err)
				}
			}
		}
	}
}

func splitCsv(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		trimmed := strings.TrimSpace(p)
		if trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func writeConfig(path string, cfg AgentConfig) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, raw, 0o600)
}

func readConfig(path string) (AgentConfig, error) {
	var cfg AgentConfig
	raw, err := os.ReadFile(path)
	if err != nil {
		return cfg, err
	}
	err = json.Unmarshal(raw, &cfg)
	return cfg, err
}

func loadBuffer(path string) []MetricPoint {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var points []MetricPoint
	if err := json.Unmarshal(raw, &points); err != nil {
		return nil
	}
	return points
}

func saveBuffer(path string, points []MetricPoint) {
	_ = os.MkdirAll(filepath.Dir(path), 0o700)
	raw, err := json.Marshal(points)
	if err == nil {
		_ = os.WriteFile(path, raw, 0o600)
	}
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
