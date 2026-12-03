import { useState } from "react";
import { TelemetryChart } from "../components/TelemetryChart";
import type {
  PairingInitResponse,
  PcAnalyticsRange,
  PcAnalyticsResponse,
  PcHostSummary,
  PcLiveSnapshotResponse
} from "../types";

interface PcMonitorViewProps {
  serverUrl: string;
  hosts: PcHostSummary[];
  range: PcAnalyticsRange;
  analytics: PcAnalyticsResponse | null;
  snapshot: PcLiveSnapshotResponse | null;
  onChangeRange: (range: PcAnalyticsRange) => void;
}

const RANGES: PcAnalyticsRange[] = ["15m", "1h", "6h", "24h", "7d", "30d"];

function formatUptime(sec: number): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  return d > 0 ? `${d}d ${h}h` : `${h}h ${Math.floor((sec % 3600) / 60)}m`;
}

export function PcMonitorView({
  serverUrl,
  hosts,
  range,
  analytics,
  snapshot,
  onChangeRange
}: PcMonitorViewProps) {
  const [pairing, setPairing] = useState<PairingInitResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function generatePairCode() {
    setError(null);
    try {
      const res = await window.nexusDesktop.request<PairingInitResponse>({
        path: "/api/v1/devices/pair/init",
        method: "POST",
        body: { name: "Windows 11 Workstation", platform: "windows_agent" }
      });
      setPairing(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to generate pairing code.");
    }
  }

  return (
    <>
      <section className="panel-card">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">Windows PC Telemetry Agent</h2>
            <p className="subtle">
              Streams CPU, GPU (RTX 4070 NVML), RAM, disk health, and processes via agents/windows-agent.
            </p>
          </div>
          <button type="button" className="btn btn-white" onClick={generatePairCode}>
            Generate Windows Agent Pairing Code
          </button>
        </div>
        {error && (
          <div style={{ padding: "14px 18px" }}>
            <div className="banner-error">{error}</div>
          </div>
        )}
        {pairing && (
          <div className="pairing-box">
            <div className="subtle">
              Run in PowerShell inside agents/windows-agent (expires {new Date(pairing.expiresAt).toLocaleTimeString()}):
            </div>
            <div className="pairing-code">{pairing.pairingCode}</div>
            <pre className="cli-pre">
              {`dotnet run --project src/Nexus.Agent -- --pair ${pairing.pairingCode} --server ${serverUrl}`}
            </pre>
          </div>
        )}
      </section>

      {hosts.length === 0 ? (
        <section className="panel-card">
          <div style={{ padding: "18px" }} className="subtle">
            No Windows PC agent connected yet. Generate a pairing code above to stream live sensors.
          </div>
        </section>
      ) : (
        <section className="fleet-grid">
          {hosts.map((host) => {
            const m = host.latestMetric;
            const ramPct = m && m.ramTotalMb > 0 ? Math.round((m.ramUsedMb / m.ramTotalMb) * 100) : 0;
            const gpuPct = m && m.gpuPct !== null ? Math.round(m.gpuPct) : 0;
            return (
              <article key={host.id} className={`fleet-card state-${host.status}`}>
                <div className="view-header">
                  <div>
                    <h3 className="panel-title">{host.hostname}</h3>
                    <p className="subtle">
                      {host.cpuModel} | {host.gpuModel}
                    </p>
                  </div>
                  <span className="chip">{host.status.toUpperCase()}</span>
                </div>
                <div className="fleet-tiles">
                  <div className="micro-tile">
                    <span className="micro-label">CPU</span>
                    <span className="micro-val tabular">{m ? `${m.cpuPct.toFixed(0)}%` : "N/A"}</span>
                    <div className="track">
                      <div className="track-fill" style={{ width: `${m ? m.cpuPct : 0}%` }} />
                    </div>
                    <span className="subtle tabular">
                      {m && m.cpuTempC !== null ? `${m.cpuTempC.toFixed(0)} C` : host.osVersion}
                    </span>
                  </div>
                  <div className="micro-tile">
                    <span className="micro-label">GPU</span>
                    <span className="micro-val tabular">{m && m.gpuPct !== null ? `${gpuPct}%` : "N/A"}</span>
                    <div className="track">
                      <div className="track-fill" style={{ width: `${gpuPct}%` }} />
                    </div>
                    <span className="subtle tabular">
                      {m && m.gpuTempC !== null ? `${m.gpuTempC.toFixed(0)} C` : "No GPU sample"}
                    </span>
                  </div>
                  <div className="micro-tile">
                    <span className="micro-label">RAM</span>
                    <span className="micro-val tabular">{m ? `${ramPct}%` : "N/A"}</span>
                    <div className="track">
                      <div className="track-fill" style={{ width: `${ramPct}%` }} />
                    </div>
                    <span className="subtle tabular">
                      {m
                        ? `${(m.ramUsedMb / 1024).toFixed(1)} / ${(m.ramTotalMb / 1024).toFixed(1)} GB`
                        : `${(host.ramTotalMb / 1024).toFixed(0)} GB total`}
                    </span>
                  </div>
                  <div className="micro-tile">
                    <span className="micro-label">DISK &amp; UPTIME</span>
                    <span className="micro-val tabular">{m ? `${m.diskUsedPct.toFixed(0)}%` : "N/A"}</span>
                    <div className="track">
                      <div className="track-fill" style={{ width: `${m ? m.diskUsedPct : 0}%` }} />
                    </div>
                    <span className="subtle tabular">{m ? formatUptime(m.uptimeSec) : "Offline"}</span>
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      )}

      {analytics && (
        <section className="panel-card">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Historical Telemetry (TimescaleDB)</h2>
              <p className="subtle tabular">
                {analytics.summary.uptimePctInRange !== null
                  ? `Uptime ${analytics.summary.uptimePctInRange.toFixed(1)}%`
                  : "No samples yet"}{" "}
                | Max CPU {analytics.summary.maxCpuPct !== null ? `${analytics.summary.maxCpuPct.toFixed(0)}%` : "-"}
              </p>
            </div>
            <div className="action-row">
              {RANGES.map((r) => (
                <button
                  key={r}
                  type="button"
                  className={`chip-btn ${range === r ? "is-active" : ""}`}
                  onClick={() => onChangeRange(r)}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>
          <div style={{ padding: "16px 18px" }}>
            <TelemetryChart
              points={analytics.points}
              series={[
                { label: "CPU", color: "#22C55E", extract: (p) => p.cpuPctAvg },
                { label: "GPU", color: "#8B5CF6", extract: (p) => p.gpuPctAvg },
                {
                  label: "RAM",
                  color: "#60A5FA",
                  extract: (p) => (p.ramUsedMbAvg && p.ramTotalMbAvg ? (p.ramUsedMbAvg / p.ramTotalMbAvg) * 100 : null)
                }
              ]}
            />
          </div>
        </section>
      )}

      {snapshot && (
        <div className="split-grid">
          <section className="panel-card">
            <div className="panel-head">
              <h2 className="panel-title">Live Processes</h2>
              <span className="subtle tabular">
                {snapshot.updatedAt ? new Date(snapshot.updatedAt).toLocaleTimeString() : ""}
              </span>
            </div>
            <div className="table-scroll">
              <table className="flow-table">
                <thead>
                  <tr>
                    <th>Process</th>
                    <th>PID</th>
                    <th>CPU</th>
                    <th>RAM</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshot.processes.slice(0, 12).map((p) => (
                    <tr key={`${p.pid}-${p.processName}`}>
                      <td>{p.processName}</td>
                      <td className="tabular">{p.pid}</td>
                      <td className="tabular">{p.cpuPct.toFixed(1)}%</td>
                      <td className="tabular">{Math.round(p.ramMb)} MB</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="panel-card">
            <div className="panel-head">
              <h2 className="panel-title">Disk Health</h2>
            </div>
            <div style={{ padding: "16px 18px" }} className="field-group">
              {snapshot.disksHealth.length === 0 ? (
                <span className="subtle">No disk health snapshot yet.</span>
              ) : (
                snapshot.disksHealth.map((d) => (
                  <div key={d.mount} className="micro-tile">
                    <div className="view-header">
                      <strong>
                        {d.mount} ({d.name})
                      </strong>
                      <span className="chip">{d.healthStatus}</span>
                    </div>
                    <span className="subtle tabular">
                      {d.usedGb.toFixed(1)} / {d.totalGb.toFixed(1)} GB
                      {d.temperatureC !== null ? ` | ${d.temperatureC} C` : ""}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}
    </>
  );
}
