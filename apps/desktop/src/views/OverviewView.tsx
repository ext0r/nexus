import type {
  DesktopView,
  NotificationItem,
  PackageSummary,
  PcHostSummary,
  SessionSummary,
  XccNodeSummary
} from "../types";

interface OverviewViewProps {
  pcHosts: PcHostSummary[];
  xccNodes: XccNodeSummary[];
  packages: PackageSummary[];
  notifications: NotificationItem[];
  sessions: SessionSummary[];
  onNavigate: (view: DesktopView) => void;
  onMarkRead: (id: string) => void;
}

export function OverviewView({
  pcHosts,
  xccNodes,
  packages,
  notifications,
  sessions,
  onNavigate,
  onMarkRead
}: OverviewViewProps) {
  const activeSessions = sessions.filter((s) => !s.revokedAt).length;
  const activePackages = packages.filter((p) => !p.isArchived).length;
  const unreadAlerts = notifications.filter((n) => !n.readAt).length;

  return (
    <>
      <section className="kpi-grid-4">
        <article className="kpi-card">
          <span className="kpi-circle kc-violet">N</span>
          <div>
            <div className="subtle">Monitored Nodes</div>
            <div className="kpi-value tabular">{pcHosts.length + xccNodes.length}</div>
          </div>
        </article>
        <article className="kpi-card">
          <span className="kpi-circle kc-blue">P</span>
          <div>
            <div className="subtle">Active Packages</div>
            <div className="kpi-value tabular">{activePackages}</div>
          </div>
        </article>
        <article className="kpi-card">
          <span className="kpi-circle kc-amber">!</span>
          <div>
            <div className="subtle">Unread Alerts</div>
            <div className="kpi-value tabular">{unreadAlerts}</div>
          </div>
        </article>
        <article className="kpi-card">
          <span className="kpi-circle kc-green">S</span>
          <div>
            <div className="subtle">Active Sessions</div>
            <div className="kpi-value tabular">{activeSessions}</div>
          </div>
        </article>
      </section>

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">Windows PC &amp; XCC Fleet</h2>
          <div className="action-row">
            <button type="button" className="btn" onClick={() => onNavigate("pc")}>
              PC Monitor
            </button>
            <button type="button" className="btn" onClick={() => onNavigate("xcc")}>
              XCC Fleet
            </button>
          </div>
        </div>
        {pcHosts.length === 0 && xccNodes.length === 0 ? (
          <div style={{ padding: "18px" }} className="subtle">
            No Windows PC or XCC nodes paired yet. Open PC Monitor or XCC Fleet to generate a pairing code.
          </div>
        ) : (
          <div style={{ padding: "18px" }} className="fleet-grid">
            {pcHosts.map((host) => {
              const m = host.latestMetric;
              const ramPct = m && m.ramTotalMb > 0 ? Math.round((m.ramUsedMb / m.ramTotalMb) * 100) : 0;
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
                    </div>
                    <div className="micro-tile">
                      <span className="micro-label">RAM</span>
                      <span className="micro-val tabular">{m ? `${ramPct}%` : "N/A"}</span>
                      <div className="track">
                        <div className="track-fill" style={{ width: `${ramPct}%` }} />
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
            {xccNodes.map((node) => {
              const m = node.latestMetric;
              const ramPct = m && m.ramTotalMb > 0 ? Math.round((m.ramUsedMb / m.ramTotalMb) * 100) : 0;
              return (
                <article key={node.id} className={`fleet-card state-${node.status}`}>
                  <div className="view-header">
                    <div>
                      <h3 className="panel-title">{node.name}</h3>
                      <p className="subtle">
                        {node.hostname} | {node.osInfo}
                      </p>
                    </div>
                    <span className="chip">{node.status.toUpperCase()}</span>
                  </div>
                  <div className="fleet-tiles">
                    <div className="micro-tile">
                      <span className="micro-label">CPU</span>
                      <span className="micro-val tabular">{m ? `${m.cpuPct.toFixed(0)}%` : "N/A"}</span>
                      <div className="track">
                        <div className="track-fill" style={{ width: `${m ? m.cpuPct : 0}%` }} />
                      </div>
                    </div>
                    <div className="micro-tile">
                      <span className="micro-label">RAM</span>
                      <span className="micro-val tabular">{m ? `${ramPct}%` : "N/A"}</span>
                      <div className="track">
                        <div className="track-fill" style={{ width: `${ramPct}%` }} />
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="panel-card">
        <div className="panel-head">
          <h2 className="panel-title">Recent Alerts</h2>
          <button type="button" className="btn" onClick={() => onNavigate("notifications")}>
            View all notifications
          </button>
        </div>
        <div className="table-scroll">
          <table className="flow-table">
            <thead>
              <tr>
                <th>Alert</th>
                <th>Category</th>
                <th>Time</th>
                <th>State</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {notifications.length === 0 ? (
                <tr>
                  <td colSpan={5} className="subtle">
                    No alerts recorded yet.
                  </td>
                </tr>
              ) : (
                notifications.slice(0, 8).map((n) => (
                  <tr key={n.id}>
                    <td>
                      <div>{n.title}</div>
                      <div className="subtle">{n.body}</div>
                    </td>
                    <td>
                      <span className="chip">{n.category.replace(/_/g, " ")}</span>
                    </td>
                    <td className="tabular">{new Date(n.createdAt).toLocaleString()}</td>
                    <td>
                      <span className={n.readAt ? "pill-muted" : "pill-active"}>
                        {n.readAt ? "Read" : "Unread"}
                      </span>
                    </td>
                    <td>
                      {!n.readAt ? (
                        <button type="button" className="btn" onClick={() => onMarkRead(n.id)}>
                          Mark read
                        </button>
                      ) : (
                        <span className="subtle">Done</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
