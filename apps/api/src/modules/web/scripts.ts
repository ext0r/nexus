export const LANDING_JS = `function mapOverallClass(overall) {
  if (overall === "operational") return "state-operational";
  if (overall === "degraded_performance" || overall === "partial_outage") return "state-degraded";
  if (overall === "major_outage") return "state-outage";
  return "state-not_monitored";
}

async function loadLandingStatus() {
  const badge = document.getElementById("landing-status-badge");
  const text = document.getElementById("landing-status-text");
  const meta = document.getElementById("landing-status-meta");
  if (!badge || !text || !meta) return;

  try {
    const res = await fetch("/api/v1/status/public", { cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();

    badge.className = "launcher-status-text " + mapOverallClass(data.overallStatus);
    text.textContent = "Service status: " + data.overallLabel;
    meta.textContent = "Verified at " + new Date(data.generatedAt).toLocaleTimeString();
  } catch {
    badge.className = "launcher-status-text state-degraded";
    text.textContent = "Unable to verify status right now";
    meta.textContent = "Open /status for details";
  }
}

void loadLandingStatus();
`;

export const STATUS_JS = `const STATE_LABELS = {
  operational: "Operational",
  degraded: "Degraded",
  outage: "Outage",
  not_monitored: "Not Monitored"
};

function createSvgIcon(pathD) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", pathD);
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.4");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.appendChild(path);
  return svg;
}

function buildMicroTile(label, valueText, pct, caption, colored, iconPath) {
  const tile = document.createElement("div");
  tile.className = "micro-tile";

  const top = document.createElement("div");
  top.className = "micro-tile-top";

  const lbl = document.createElement("span");
  lbl.className = "micro-tile-label";
  const dot = document.createElement("span");
  dot.className = "status-dot";
  dot.setAttribute("aria-hidden", "true");
  const lblText = document.createElement("span");
  lblText.textContent = label;
  lbl.append(dot, lblText);

  const badge = document.createElement("span");
  badge.className = "micro-tile-badge";
  badge.setAttribute("aria-hidden", "true");
  badge.appendChild(createSvgIcon(iconPath));

  top.append(lbl, badge);

  const val = document.createElement("div");
  val.className = "micro-tile-value tabular" + (colored ? " is-colored" : "");
  val.textContent = valueText;

  const track = document.createElement("div");
  track.className = "progress-track";
  const fill = document.createElement("div");
  fill.className = "progress-fill";
  const clamped = pct === null ? 0 : Math.max(0, Math.min(100, pct));
  fill.setAttribute("data-pct", String(clamped));
  fill.style.width = clamped + "%";
  track.appendChild(fill);

  const cap = document.createElement("div");
  cap.className = "micro-tile-cap tabular";
  cap.textContent = caption;

  tile.append(top, val, track, cap);
  return tile;
}

function formatPct(pct, count, status) {
  if (status === "not_monitored" && count === 0) return "Off";
  if (count === 0 || pct === null) return "Pending";
  return pct.toFixed(pct === 100 ? 0 : 1) + "%";
}

function renderFleetCards(components) {
  const grid = document.getElementById("component-grid");
  if (!grid) return;
  grid.replaceChildren();

  for (const comp of components) {
    const card = document.createElement("article");
    card.className = "fleet-node-card state-" + comp.status;

    const head = document.createElement("div");
    head.className = "fleet-card-head";

    const iconBox = document.createElement("div");
    iconBox.className = "fleet-icon-box";
    iconBox.setAttribute("aria-hidden", "true");
    iconBox.appendChild(createSvgIcon("M2.5 4.5H13.5V11.5H2.5V4.5ZM5 7.5H11"));

    const titleWrap = document.createElement("div");
    const titleRow = document.createElement("div");
    titleRow.className = "fleet-card-title-row";

    const title = document.createElement("h2");
    title.className = "fleet-card-title";
    title.textContent = comp.name;

    const statePill = document.createElement("span");
    statePill.className = "fleet-state-badge";
    statePill.textContent = STATE_LABELS[comp.status] || comp.status;

    titleRow.append(title, statePill);

    const sub = document.createElement("p");
    sub.className = "fleet-card-sub";
    sub.textContent = comp.note || comp.description;

    titleWrap.append(titleRow, sub);
    head.append(iconBox, titleWrap);

    const microGrid = document.createElement("div");
    microGrid.className = "micro-tiles-grid";

    const val24 = formatPct(comp.uptime24hPct, comp.sampleCount24h, comp.status);
    const val7 = formatPct(comp.uptime7dPct, comp.sampleCount7d, comp.status);
    const val30 = formatPct(comp.uptime30dPct, comp.sampleCount30d, comp.status);
    const checkedText = comp.lastCheckedAt
      ? new Date(comp.lastCheckedAt).toLocaleTimeString()
      : "Unverified";

    microGrid.append(
      buildMicroTile(
        "24H UPTIME",
        val24,
        comp.uptime24hPct,
        comp.sampleCount24h > 0 ? comp.sampleCount24h + " recorded checks" : "No active checks",
        comp.status !== "not_monitored",
        "M2 8.5H5L7 4.5L9 11.5L11 8.5H14"
      ),
      buildMicroTile(
        "7D UPTIME",
        val7,
        comp.uptime7dPct,
        comp.sampleCount7d > 0 ? comp.sampleCount7d + " checks in 7d" : "7-day baseline pending",
        comp.status !== "not_monitored",
        "M3 12V7M8 12V4M13 12V8"
      ),
      buildMicroTile(
        "30D UPTIME",
        val30,
        comp.uptime30dPct,
        comp.sampleCount30d > 0 ? comp.sampleCount30d + " checks in 30d" : "30-day retention empty",
        comp.status !== "not_monitored",
        "M3 4H13V12H3V4ZM3 7H13"
      ),
      buildMicroTile(
        "COVERAGE 24H",
        comp.status === "not_monitored" && comp.sampleCount24h === 0 ? "Off" : Math.min(100, Math.round((comp.sampleCount24h / 1440) * 100)) + "%",
        Math.min(100, (comp.sampleCount24h / 1440) * 100),
        comp.sampleCount24h + " of 1440 expected probes",
        comp.status !== "not_monitored",
        "M3 12V4M3 12H13M5.5 9L8 6.5L10 8.5L13 5"
      ),
      buildMicroTile(
        "CHECKS 30D",
        comp.sampleCount30d > 0 ? String(comp.sampleCount30d) : "Off",
        null,
        comp.sampleCount30d > 0 ? "Stored in status_check_samples" : "No samples stored",
        false,
        "M3 5H13M3 8H13M3 11H9"
      ),
      buildMicroTile(
        "LAST PROBE",
        checkedText,
        comp.status === "operational" ? 100 : comp.status === "degraded" ? 50 : 0,
        comp.description,
        false,
        "M8 4V8L10.5 9.5M13.5 8A5.5 5.5 0 1 1 2.5 8A5.5 5.5 0 0 1 13.5 8Z"
      )
    );

    card.append(head, microGrid);
    grid.appendChild(card);
  }
}

function renderIncidentsList(containerId, items, emptyMessage) {
  const container = document.getElementById(containerId);
  if (!container) return;
  container.replaceChildren();

  if (!items || items.length === 0) {
    container.className = "empty-state";
    container.textContent = emptyMessage;
    return;
  }

  container.className = "";
  const tableWrap = document.createElement("div");
  tableWrap.className = "table-scroll";
  const table = document.createElement("table");
  table.className = "flow-table";
  const tbody = document.createElement("tbody");

  for (const item of items) {
    const tr = document.createElement("tr");
    const tdMain = document.createElement("td");
    const title = document.createElement("div");
    title.className = "flow-row-primary";
    title.textContent = item.title;
    const msg = document.createElement("div");
    msg.className = "flow-row-sub";
    msg.textContent = item.message;
    tdMain.append(title, msg);

    const tdTime = document.createElement("td");
    tdTime.className = "tabular";
    tdTime.textContent = item.resolvedAt
      ? "Resolved " + new Date(item.resolvedAt).toLocaleString()
      : "Started " + new Date(item.startedAt).toLocaleString();

    const tdStatus = document.createElement("td");
    const pill = document.createElement("span");
    pill.className = "flow-chip";
    pill.textContent = item.status;
    tdStatus.appendChild(pill);

    tr.append(tdMain, tdTime, tdStatus);
    tbody.appendChild(tr);
  }

  table.appendChild(tbody);
  tableWrap.appendChild(table);
  container.appendChild(tableWrap);
}

async function fetchStatus() {
  const errorBox = document.getElementById("status-error");
  const errorText = document.getElementById("status-error-text");
  const label = document.getElementById("overall-label");
  const pill = document.getElementById("overall-pill");
  const timestamp = document.getElementById("overall-timestamp");
  const refreshBtn = document.getElementById("status-refresh-btn");

  if (refreshBtn) refreshBtn.setAttribute("disabled", "true");

  try {
    const res = await fetch("/api/v1/status/public", { cache: "no-store" });
    if (!res.ok) throw new Error("Status request failed with HTTP " + res.status);
    const data = await res.json();

    if (errorBox) errorBox.classList.add("hidden");
    const comps = data.components || [];
    const operationalCount = comps.filter((c) => c.status === "operational").length;
    const attentionCount = comps.filter((c) => c.status === "degraded" || c.status === "outage").length;
    const unmonitoredCount = comps.filter((c) => c.status === "not_monitored").length;

    const kpiTotal = document.getElementById("kpi-total");
    const kpiHealthy = document.getElementById("kpi-healthy");
    const kpiAttention = document.getElementById("kpi-attention");
    const kpiUnmonitored = document.getElementById("kpi-unmonitored");
    if (kpiTotal) kpiTotal.textContent = String(comps.length);
    if (kpiHealthy) kpiHealthy.textContent = String(operationalCount);
    if (kpiAttention) kpiAttention.textContent = String(attentionCount);
    if (kpiUnmonitored) kpiUnmonitored.textContent = String(unmonitoredCount);

    if (label) label.textContent = data.overallLabel;
    if (pill) {
      pill.textContent = data.overallLabel;
      pill.className =
        "fleet-state-badge " +
        (data.overallStatus === "operational"
          ? "state-operational"
          : data.overallStatus === "major_outage"
            ? "state-outage"
            : "state-degraded");
    }
    if (timestamp) {
      timestamp.textContent =
        "Verified " + new Date(data.generatedAt).toLocaleString() + " | Refreshes automatically every 30s";
    }

    renderFleetCards(comps);
    const activeAll = [].concat(data.activeIncidents || [], data.scheduledMaintenance || []);
    renderIncidentsList(
      "active-incidents-container",
      activeAll,
      "No active incidents or scheduled maintenance."
    );
    renderIncidentsList(
      "incident-history-container",
      data.recentIncidents || [],
      "No past incidents recorded."
    );
  } catch (err) {
    if (errorBox && errorText) {
      errorText.textContent = err instanceof Error ? err.message : "Unable to load live status data.";
      errorBox.classList.remove("hidden");
    }
  } finally {
    if (refreshBtn) refreshBtn.removeAttribute("disabled");
  }
}

document.getElementById("status-refresh-btn")?.addEventListener("click", () => {
  void fetchStatus();
});
document.getElementById("status-retry-btn")?.addEventListener("click", () => {
  void fetchStatus();
});

void fetchStatus();
setInterval(() => {
  void fetchStatus();
}, 30000);
`;

export const LOGIN_JS = `const SESSION_STORAGE_KEY = "nexus_web_session";

let pendingChallengeToken = null;
let lastSigninMeta = { deviceName: "Nexus Web Console" };

const authCard = document.getElementById("auth-card");
const sessionPanel = document.getElementById("session-panel");
const errorBox = document.getElementById("auth-error");
const errorText = document.getElementById("auth-error-text");
const successBox = document.getElementById("auth-success");
const successText = document.getElementById("auth-success-text");

const tabSignin = document.getElementById("tab-signin");
const tabBootstrap = document.getElementById("tab-bootstrap");
const formSignin = document.getElementById("form-signin");
const formTotp = document.getElementById("form-totp");
const formBootstrap = document.getElementById("form-bootstrap");

async function loadTopbarStatus() {
  const pill = document.getElementById("topbar-status");
  const text = document.getElementById("topbar-status-text");
  const railSub = document.getElementById("rail-status-sub");
  if (!pill || !text) return;

  try {
    const res = await fetch("/api/v1/status/public", { cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    const cls =
      data.overallStatus === "operational"
        ? "state-operational"
        : data.overallStatus === "major_outage"
          ? "state-outage"
          : "state-degraded";
    pill.className = "topbar-status-pill " + cls;
    text.textContent = "System: " + data.overallLabel;
    if (railSub) {
      const okCount = (data.components || []).filter((c) => c.status === "operational").length;
      railSub.textContent = okCount + " components verified healthy";
    }
  } catch {
    pill.className = "topbar-status-pill state-degraded";
    text.textContent = "Status check unavailable";
  }
}

function showError(msg) {
  if (successBox) successBox.classList.add("hidden");
  if (errorText) errorText.textContent = msg;
  if (errorBox) errorBox.classList.remove("hidden");
}

function showSuccess(msg) {
  if (errorBox) errorBox.classList.add("hidden");
  if (successText) successText.textContent = msg;
  if (successBox) successBox.classList.remove("hidden");
}

function clearAlerts() {
  if (errorBox) errorBox.classList.add("hidden");
  if (successBox) successBox.classList.add("hidden");
}

function switchTab(mode) {
  clearAlerts();
  pendingChallengeToken = null;
  formTotp?.classList.add("hidden");
  if (mode === "signin") {
    tabSignin?.setAttribute("aria-selected", "true");
    tabBootstrap?.setAttribute("aria-selected", "false");
    formSignin?.classList.remove("hidden");
    formBootstrap?.classList.add("hidden");
  } else {
    tabSignin?.setAttribute("aria-selected", "false");
    tabBootstrap?.setAttribute("aria-selected", "true");
    formSignin?.classList.add("hidden");
    formBootstrap?.classList.remove("hidden");
  }
}

function getStoredSession() {
  try {
    const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveSession(data) {
  sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(data));
}

function clearSession() {
  sessionStorage.removeItem(SESSION_STORAGE_KEY);
}

async function fetchJson(url, options) {
  const res = await fetch(url, options);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const errMsg =
      data && data.error && data.error.message ? data.error.message : "Request failed (" + res.status + ")";
    const error = new Error(errMsg);
    error.status = res.status;
    throw error;
  }
  return data;
}

function createSvgIcon(pathD) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", pathD);
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.4");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.appendChild(path);
  return svg;
}

function renderDevicesTable(devices) {
  const tbody = document.getElementById("devices-tbody");
  const countLabel = document.getElementById("devices-count-label");
  if (!tbody) return;
  tbody.replaceChildren();
  if (countLabel) countLabel.textContent = devices.length + " total";

  if (!devices || devices.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 5;
    td.textContent = "No registered devices yet.";
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  for (const dev of devices) {
    const tr = document.createElement("tr");

    tr.setAttribute("data-search", (dev.name + " " + dev.platform + " " + (dev.scopes || []).join(" ")).toLowerCase());
    const tdName = document.createElement("td");
    const cell = document.createElement("div");
    cell.className = "flow-icon-cell";
    const avatar = document.createElement("span");
    const tone = dev.platform === "ios" ? "blue" : dev.platform === "windows_agent" ? "green" : dev.platform === "xcc_agent" ? "teal" : "violet";
    avatar.className = "flow-avatar-circle flow-avatar-" + tone;
    avatar.setAttribute("aria-hidden", "true");
    avatar.appendChild(createSvgIcon(dev.platform === "xcc_agent" ? "M3 4H13V7H3V4ZM3 9H13V12H3V9Z" : dev.platform === "ios" ? "M5 2.5H11V13.5H5V2.5ZM7.5 11.5H8.5" : "M2.5 3.5H13.5V10.5H2.5V3.5ZM6 13H10"));
    const nameWrap = document.createElement("div");
    const primary = document.createElement("div");
    primary.className = "flow-row-primary";
    primary.textContent = dev.name;
    const sub = document.createElement("div");
    sub.className = "flow-row-sub tabular";
    sub.textContent = "ID: " + dev.id.slice(0, 8);
    nameWrap.append(primary, sub);
    cell.append(avatar, nameWrap);
    tdName.appendChild(cell);

    const tdPlat = document.createElement("td");
    const platChip = document.createElement("span");
    platChip.className = "flow-chip";
    platChip.textContent = dev.platform;
    tdPlat.appendChild(platChip);

    const tdScopes = document.createElement("td");
    tdScopes.textContent = (dev.scopes || []).join(", ");

    const tdSeen = document.createElement("td");
    tdSeen.className = "tabular";
    tdSeen.textContent = dev.lastSeenAt ? new Date(dev.lastSeenAt).toLocaleString() : "Never";

    const tdStatus = document.createElement("td");
    const pill = document.createElement("span");
    pill.className = dev.revokedAt ? "flow-status-muted" : "flow-status-active";
    pill.textContent = dev.revokedAt ? "Revoked" : "Active";
    tdStatus.appendChild(pill);

    tr.append(tdName, tdPlat, tdScopes, tdSeen, tdStatus);
    tbody.appendChild(tr);
  }
}

function renderNotificationsTable(items) {
  const tbody = document.getElementById("notifications-tbody");
  const countLabel = document.getElementById("notifications-count-label");
  const bell = document.getElementById("bell-badge");
  if (!tbody) return;
  tbody.replaceChildren();
  const unread = items.filter((n) => !n.readAt).length;
  if (countLabel) countLabel.textContent = items.length + " recent, " + unread + " unread";
  if (bell) {
    bell.textContent = String(unread);
    bell.classList.toggle("hidden", unread === 0);
  }

  if (items.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 5;
    td.textContent = "No notifications recorded yet.";
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  for (const n of items) {
    const tr = document.createElement("tr");
    tr.setAttribute("data-search", (n.title + " " + n.body + " " + n.category).toLowerCase());

    const tdMain = document.createElement("td");
    const title = document.createElement("div");
    title.className = "flow-row-primary";
    title.textContent = n.title;
    const body = document.createElement("div");
    body.className = "flow-row-sub";
    body.textContent = n.body;
    tdMain.append(title, body);

    const tdCat = document.createElement("td");
    const chip = document.createElement("span");
    chip.className = "flow-chip";
    chip.textContent = n.category.replace(/_/g, " ");
    tdCat.appendChild(chip);

    const tdPri = document.createElement("td");
    tdPri.textContent = n.priority;

    const tdTime = document.createElement("td");
    tdTime.className = "tabular";
    tdTime.textContent = new Date(n.createdAt).toLocaleString();

    const tdState = document.createElement("td");
    const pill = document.createElement("span");
    pill.className = n.readAt ? "flow-status-muted" : "flow-status-active";
    pill.textContent = n.readAt ? "Read" : "Unread";
    tdState.appendChild(pill);

    tr.append(tdMain, tdCat, tdPri, tdTime, tdState);
    tbody.appendChild(tr);
  }
  applyRowFilter();
}

function applyRowFilter() {
  const input = document.getElementById("row-filter");
  const q = input ? input.value.trim().toLowerCase() : "";
  for (const id of ["devices-tbody", "notifications-tbody"]) {
    const body = document.getElementById(id);
    if (!body) continue;
    for (const row of body.querySelectorAll("tr[data-search]")) {
      row.classList.toggle("hidden", q !== "" && !row.getAttribute("data-search").includes(q));
    }
  }
}

document.getElementById("row-filter")?.addEventListener("input", applyRowFilter);

function formatDuration(sec) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  return d + "d " + h + "h";
}

function buildXccTile(label, valText, pct, capText) {
  const tile = document.createElement("div");
  tile.className = "micro-tile";

  const top = document.createElement("div");
  top.className = "micro-tile-top";
  const lbl = document.createElement("span");
  lbl.className = "micro-tile-label";
  const dot = document.createElement("span");
  dot.className = "status-dot";
  dot.setAttribute("aria-hidden", "true");
  const txt = document.createElement("span");
  txt.textContent = label;
  lbl.append(dot, txt);
  top.appendChild(lbl);

  const val = document.createElement("div");
  val.className = "micro-tile-value tabular is-colored";
  val.textContent = valText;

  const track = document.createElement("div");
  track.className = "progress-track";
  const fill = document.createElement("div");
  fill.className = "progress-fill";
  fill.style.width = Math.max(0, Math.min(100, pct)) + "%";
  track.appendChild(fill);

  const cap = document.createElement("div");
  cap.className = "micro-tile-cap tabular";
  cap.textContent = capText;

  tile.append(top, val, track, cap);
  return tile;
}

function renderXccNodes(nodes) {
  const container = document.getElementById("xcc-nodes-container");
  const countLabel = document.getElementById("xcc-count-label");
  if (!container) return;
  container.replaceChildren();
  if (countLabel) countLabel.textContent = nodes.length + " nodes";

  if (!nodes || nodes.length === 0) {
    container.className = "empty-state";
    container.textContent =
      "No XCC server nodes paired yet. Pair agents/xcc-agent on an Amazon K2 Linux node to stream CPU, RAM, disk, load, swap, and systemd health here.";
    return;
  }

  container.className = "fleet-content";
  const grid = document.createElement("div");
  grid.className = "fleet-cards-grid";

  for (const node of nodes) {
    const card = document.createElement("article");
    card.className = "fleet-node-card state-" + node.status;

    const head = document.createElement("div");
    head.className = "fleet-card-head";
    const info = document.createElement("div");
    const row = document.createElement("div");
    row.className = "fleet-card-title-row";
    const name = document.createElement("h3");
    name.className = "fleet-card-title";
    name.textContent = node.name;
    const badge = document.createElement("span");
    badge.className = "fleet-state-badge";
    badge.textContent = node.status.toUpperCase();
    row.append(name, badge);
    const sub = document.createElement("p");
    sub.className = "fleet-card-sub";
    sub.textContent = node.hostname + " | " + node.osInfo;
    info.append(row, sub);
    head.appendChild(info);

    const m = node.latestMetric;
    const micro = document.createElement("div");
    micro.className = "micro-tiles-grid";
    const cpuPct = m ? m.cpuPct : 0;
    const ramPct = m && m.ramTotalMb > 0 ? Math.round((m.ramUsedMb / m.ramTotalMb) * 100) : 0;
    const diskPct = m && m.diskTotalGb > 0 ? Math.round((m.diskUsedGb / m.diskTotalGb) * 100) : 0;
    const swapPct = m && m.swapTotalMb > 0 ? Math.round((m.swapUsedMb / m.swapTotalMb) * 100) : 0;

    micro.append(
      buildXccTile("CPU", m ? cpuPct.toFixed(0) + "%" : "N/A", cpuPct, node.cpuCores + " cores"),
      buildXccTile(
        "RAM",
        m ? ramPct + "%" : "N/A",
        ramPct,
        m ? (m.ramUsedMb / 1024).toFixed(1) + " / " + (m.ramTotalMb / 1024).toFixed(1) + " GB" : "No sample"
      ),
      buildXccTile(
        "DISK",
        m ? diskPct + "%" : "N/A",
        diskPct,
        m ? m.diskUsedGb.toFixed(1) + " / " + m.diskTotalGb.toFixed(0) + " GB" : "No sample"
      ),
      buildXccTile(
        "LOAD",
        m ? m.load1m.toFixed(2) : "N/A",
        m ? Math.min(100, m.load1m * 25) : 0,
        m ? "5m " + m.load5m.toFixed(2) + " | 15m " + m.load15m.toFixed(2) : "No sample"
      ),
      buildXccTile(
        "UPTIME",
        m ? formatDuration(m.uptimeSec) : "N/A",
        m ? 100 : 0,
        "Since reboot"
      ),
      buildXccTile(
        "SWAP",
        m && m.swapTotalMb > 0 ? swapPct + "%" : "Off",
        swapPct,
        m && m.swapTotalMb > 0 ? m.swapUsedMb + " / " + m.swapTotalMb + " MB" : "Swap disabled"
      )
    );

    card.append(head, micro);
    grid.appendChild(card);
  }
  container.appendChild(grid);
}

async function renderAuthenticatedSession(session) {
  authCard?.classList.add("hidden");
  sessionPanel?.classList.remove("hidden");

  const avatar = document.getElementById("user-avatar");
  if (avatar && session && session.user) {
    avatar.textContent = (session.user.displayName || session.user.username || "XT").slice(0, 2).toUpperCase();
  }

  const userLine = document.getElementById("session-user-line");
  if (userLine && session && session.user) {
    userLine.textContent =
      session.user.displayName +
      " (@" +
      session.user.username +
      ") | 2FA " +
      (session.user.totpEnabled ? "enabled" : "disabled");
  }

  const headers = { Authorization: "Bearer " + session.accessToken };
  try {
    document.getElementById("topbar-search-wrap")?.classList.remove("hidden");
    document.getElementById("bell-link")?.classList.remove("hidden");
    const [sessionsData, devicesData, pcData, xccData, notifData] = await Promise.all([
      fetchJson("/api/v1/security/sessions", { headers }),
      fetchJson("/api/v1/security/devices", { headers }),
      fetchJson("/api/v1/pc/status", { headers }),
      fetchJson("/api/v1/xcc/nodes", { headers }),
      fetchJson("/api/v1/notifications?limit=25", { headers })
    ]);

    const statSessions = document.getElementById("stat-sessions");
    const statDevices = document.getElementById("stat-devices");
    const statNodes = document.getElementById("stat-nodes");
    if (statSessions) statSessions.textContent = String((sessionsData.sessions || []).length);
    if (statDevices) statDevices.textContent = String((devicesData.devices || []).length);
    if (statNodes) {
      statNodes.textContent = String(
        (pcData.hosts || []).length + (xccData.nodes || []).length
      );
    }

    renderDevicesTable(devicesData.devices || []);
    renderNotificationsTable(notifData.notifications || []);
    renderXccNodes(xccData.nodes || []);
    applyRowFilter();
  } catch (err) {
    if (err && err.status === 401) {
      clearSession();
      sessionPanel?.classList.add("hidden");
      authCard?.classList.remove("hidden");
      showError("Session expired. Please sign in again.");
    }
  }
}

tabSignin?.addEventListener("click", () => switchTab("signin"));
tabBootstrap?.addEventListener("click", () => switchTab("bootstrap"));

formSignin?.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlerts();
  const submitBtn = document.getElementById("signin-submit");
  const username = document.getElementById("signin-username")?.value?.trim() || "";
  const password = document.getElementById("signin-password")?.value || "";
  const deviceName = document.getElementById("signin-device")?.value?.trim() || "Nexus Web Console";

  if (!username || !password) {
    showError("Enter both your username and password.");
    return;
  }

  lastSigninMeta = { deviceName };
  submitBtn?.setAttribute("disabled", "true");
  try {
    const result = await fetchJson("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username,
        password,
        deviceName,
        platform: "windows_desktop"
      })
    });

    if (result.requires2fa) {
      pendingChallengeToken = result.challengeToken;
      formSignin.classList.add("hidden");
      formTotp?.classList.remove("hidden");
      document.getElementById("totp-code")?.focus();
      return;
    }

    saveSession(result);
    await renderAuthenticatedSession(result);
  } catch (err) {
    showError(err instanceof Error ? err.message : "Sign in failed.");
  } finally {
    submitBtn?.removeAttribute("disabled");
  }
});

formTotp?.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlerts();
  const code = document.getElementById("totp-code")?.value?.trim() || "";
  if (!pendingChallengeToken || !code) {
    showError("Enter the 6-digit code from your authenticator app.");
    return;
  }

  const submitBtn = document.getElementById("totp-submit");
  submitBtn?.setAttribute("disabled", "true");
  try {
    const result = await fetchJson("/api/v1/auth/2fa/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challengeToken: pendingChallengeToken,
        code,
        deviceName: lastSigninMeta.deviceName,
        platform: "windows_desktop"
      })
    });
    pendingChallengeToken = null;
    saveSession(result);
    await renderAuthenticatedSession(result);
  } catch (err) {
    showError(err instanceof Error ? err.message : "2FA verification failed.");
  } finally {
    submitBtn?.removeAttribute("disabled");
  }
});

document.getElementById("totp-cancel")?.addEventListener("click", () => {
  switchTab("signin");
});

formBootstrap?.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlerts();
  const username = document.getElementById("boot-username")?.value?.trim() || "";
  const displayName = document.getElementById("boot-display")?.value?.trim() || "";
  const password = document.getElementById("boot-password")?.value || "";

  if (!username || !displayName || password.length < 12) {
    showError("Provide a username, display name, and password with at least 12 characters.");
    return;
  }

  const submitBtn = document.getElementById("boot-submit");
  submitBtn?.setAttribute("disabled", "true");
  try {
    const created = await fetchJson("/api/v1/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, displayName, password })
    });
    const uriBox = document.getElementById("boot-totp-uri");
    const container = document.getElementById("boot-totp-container");
    if (uriBox && created.totp && created.totp.otpauthUri) {
      uriBox.textContent = created.totp.otpauthUri;
      uriBox.classList.add("hidden");
    }
    container?.classList.remove("hidden");
    showSuccess("Owner account initialized for @" + created.user.username + ".");
  } catch (err) {
    showError(err instanceof Error ? err.message : "Unable to initialize owner account.");
  } finally {
    submitBtn?.removeAttribute("disabled");
  }
});

document.getElementById("boot-totp-toggle")?.addEventListener("click", () => {
  const uriBox = document.getElementById("boot-totp-uri");
  const toggleBtn = document.getElementById("boot-totp-toggle");
  if (!uriBox || !toggleBtn) return;
  const hidden = uriBox.classList.toggle("hidden");
  toggleBtn.textContent = hidden ? "Show TOTP setup URI" : "Hide TOTP setup URI";
});

document.getElementById("boot-goto-signin")?.addEventListener("click", () => {
  switchTab("signin");
});

document.getElementById("console-refresh-btn")?.addEventListener("click", () => {
  const session = getStoredSession();
  if (session && session.accessToken) {
    void renderAuthenticatedSession(session);
  }
});

document.getElementById("signout-btn")?.addEventListener("click", async () => {
  const session = getStoredSession();
  if (session && session.accessToken) {
    try {
      await fetch("/api/v1/auth/logout", {
        method: "POST",
        headers: { Authorization: "Bearer " + session.accessToken }
      });
    } catch {
      // Clear local session cleanly
    }
  }
  clearSession();
  const avatar = document.getElementById("user-avatar");
  if (avatar) avatar.textContent = "NX";
  document.getElementById("topbar-search-wrap")?.classList.add("hidden");
  document.getElementById("bell-link")?.classList.add("hidden");
  sessionPanel?.classList.add("hidden");
  authCard?.classList.remove("hidden");
  switchTab("signin");
  showSuccess("Signed out.");
});

void loadTopbarStatus();
const existingSession = getStoredSession();
if (existingSession && existingSession.accessToken) {
  void renderAuthenticatedSession(existingSession);
}
`;
