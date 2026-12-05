package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"
)

type ApiClient struct {
	baseURL string
	token   string
	http    *http.Client
}

type PairCompleteRequest struct {
	PairingCode       string `json:"pairingCode"`
	DeviceName        string `json:"deviceName,omitempty"`
	DeviceFingerprint string `json:"deviceFingerprint,omitempty"`
}

type PairCompleteResponse struct {
	Device struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"device"`
	DeviceToken string `json:"deviceToken"`
}

type HeartbeatPayload struct {
	Name         string  `json:"name"`
	Hostname     string  `json:"hostname"`
	Location     *string `json:"location"`
	OsInfo       string  `json:"osInfo"`
	InstanceType string  `json:"instanceType"`
	CpuCores     int     `json:"cpuCores"`
	RamTotalMb   int     `json:"ramTotalMb"`
	DiskTotalGb  float64 `json:"diskTotalGb"`
}

type MetricPoint struct {
	RecordedAt  string  `json:"recordedAt"`
	CpuPct      float64 `json:"cpuPct"`
	RamUsedMb   int     `json:"ramUsedMb"`
	RamTotalMb  int     `json:"ramTotalMb"`
	SwapUsedMb  int     `json:"swapUsedMb"`
	SwapTotalMb int     `json:"swapTotalMb"`
	DiskUsedGb  float64 `json:"diskUsedGb"`
	DiskTotalGb float64 `json:"diskTotalGb"`
	Load1m      float64 `json:"load1m"`
	Load5m      float64 `json:"load5m"`
	Load15m     float64 `json:"load15m"`
	NetUpKbps   float64 `json:"netUpKbps"`
	NetDownKbps float64 `json:"netDownKbps"`
	UptimeSec   int64   `json:"uptimeSec"`
}

type ServiceStatusItem struct {
	UnitName    string `json:"unitName"`
	ActiveState string `json:"activeState"`
	SubState    string `json:"subState"`
}

func NewApiClient(baseURL, token string) *ApiClient {
	return &ApiClient{
		baseURL: baseURL,
		token:   token,
		http: &http.Client{
			Timeout: 12 * time.Second,
		},
	}
}

func (c *ApiClient) CompletePairing(code, name, fingerprint string) (*PairCompleteResponse, error) {
	var out PairCompleteResponse
	err := c.postJSON("/api/v1/devices/pair/complete", PairCompleteRequest{
		PairingCode:       code,
		DeviceName:        name,
		DeviceFingerprint: fingerprint,
	}, false, &out)
	if err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *ApiClient) SendHeartbeat(payload HeartbeatPayload) error {
	return c.postJSON("/api/v1/ingest/xcc/heartbeat", payload, true, nil)
}

func (c *ApiClient) SendMetricsBatch(samples []MetricPoint) error {
	return c.postJSON("/api/v1/ingest/xcc/metrics/batch", struct {
		Samples []MetricPoint `json:"samples"`
	}{Samples: samples}, true, nil)
}

func (c *ApiClient) SendServices(services []ServiceStatusItem) error {
	return c.postJSON("/api/v1/ingest/xcc/services", struct {
		Services []ServiceStatusItem `json:"services"`
	}{Services: services}, true, nil)
}

func (c *ApiClient) PollCommands() ([]ActionCommand, error) {
	var out struct {
		Commands []ActionCommand `json:"commands"`
	}
	err := c.postJSON("/api/v1/ingest/xcc/commands/poll", struct{}{}, true, &out)
	return out.Commands, err
}

func (c *ApiClient) SendCommandResult(id string, result ActionResult) error {
	return c.postJSON("/api/v1/ingest/xcc/commands/"+id+"/result", result, true, nil)
}

func (c *ApiClient) postJSON(path string, body any, auth bool, out any) error {
	encoded, err := json.Marshal(body)
	if err != nil {
		return err
	}

	req, err := http.NewRequest(http.MethodPost, c.baseURL+path, bytes.NewReader(encoded))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if auth {
		if c.token == "" {
			return errors.New("missing device token")
		}
		req.Header.Set("Authorization", "Bearer "+c.token)
	}

	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	respBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 16*1024))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("HTTP %d from %s: %s", resp.StatusCode, path, string(respBytes))
	}
	if out != nil && len(respBytes) > 0 {
		if err := json.Unmarshal(respBytes, out); err != nil {
			return err
		}
	}
	return nil
}
