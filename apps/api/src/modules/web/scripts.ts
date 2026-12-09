export const LANDING_JS = `var body = document.body;
var main = document.getElementById("main");
var loader = document.querySelector(".lx-loader");
var reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

// Loader: holds for 3s (owner preference) while fonts load, never longer than 4s, reduced motion included
// (that setting swaps movement for fades in the CSS; it does not skip the hold).
// The page entrance starts only after the loader has faded, so nothing plays behind it.
var markPageStarted;
var pageStarted = new Promise(function (resolve) { markPageStarted = resolve; });

function startPage() {
  markPageStarted();
  body.classList.remove("lx-loading", "lx-lifting");
  body.classList.add("go");
  if (main) main.removeAttribute("aria-busy");
  if (loader) loader.remove();
  observeMoments();
}

Promise.race([Promise.all([document.fonts.ready, sleep(3000)]), sleep(4000)]).then(function () {
  if (!loader) { startPage(); return; }
  var started = false;
  function finish() { if (!started) { started = true; startPage(); } }
  loader.addEventListener("transitionend", finish, { once: true });
  setTimeout(finish, 420);
  body.classList.add("lx-lifting");
});

// Header picks up the Nexus top-bar edge once the page scrolls.
var bar = document.querySelector(".lx-top");
function onScroll() { if (bar) bar.classList.toggle("is-scrolled", window.scrollY > 8); }
window.addEventListener("scroll", onScroll, { passive: true });
onScroll();

// Scroll moments, each plays once: the module line, then the closing ring.
function once(el, cls, options) {
  if (!el) return;
  new IntersectionObserver(function (entries, io) {
    if (entries[0].isIntersecting) { el.classList.add(cls); io.disconnect(); }
  }, options).observe(el);
}
function observeMoments() {
  once(document.getElementById("steps"), "seen", { threshold: 0.3 });
  once(document.querySelector(".lx-close .lx-ringed"), "seen", { threshold: 0.6, rootMargin: "0px 0px -35% 0px" });
}

// Live service summary from the public status API.
var STATES = {
  operational: ["Operational", "is-ok"],
  degraded: ["Degraded", "is-warn"],
  outage: ["Outage", "is-bad"],
  not_monitored: ["Not monitored", "is-off"]
};
var CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

function overallClass(overall) {
  if (overall === "operational") return "is-ok";
  if (overall === "degraded_performance" || overall === "partial_outage") return "is-warn";
  if (overall === "major_outage") return "is-bad";
  return "is-off";
}

function row(name, stateKey, uptime) {
  var state = STATES[stateKey] || STATES.not_monitored;
  var li = document.createElement("li");
  li.className = "lx-row " + state[1];
  var dot = document.createElement("span");
  dot.className = "lx-state";
  dot.setAttribute("aria-hidden", "true");
  if (state[1] === "is-ok") dot.innerHTML = CHECK;
  var label = document.createElement("span");
  label.className = "lx-name";
  label.textContent = name;
  var value = typeof uptime === "number" ? state[0] + ", " + uptime.toFixed(2) + "% 24h" : state[0];
  var meta = document.createElement("span");
  meta.className = "lx-meta tabular";
  var spoken = document.createElement("span");
  spoken.className = "sr-only";
  spoken.textContent = value;
  var shown = document.createElement("span");
  shown.className = "lx-cipher";
  shown.setAttribute("aria-hidden", "true");
  shown.textContent = value;
  meta.append(spoken, shown);
  li.append(dot, label, meta);
  return li;
}

// Values resolve out of cipher glyphs, left to right, the first time real data lands.
var GLYPHS = "ABCDEFGHJKLMNPQRSTUVWXYZ0123456789%";
function decode(el, delay) {
  var target = el.textContent;
  var duration = 520;
  var start = performance.now() + delay;
  function frame(now) {
    var t = Math.min(1, Math.max(0, (now - start) / duration));
    var settled = Math.floor(t * target.length);
    var out = target.slice(0, settled);
    for (var i = settled; i < target.length; i++) {
      out += target[i] === " " || target[i] === "," ? target[i] : GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
    }
    el.textContent = out;
    if (t < 1) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

function scan(panel) {
  if (!panel || reduced) return;
  panel.classList.remove("is-scanning");
  void panel.offsetWidth;
  panel.classList.add("is-scanning");
}

var firstLoad = true;
async function loadStatus() {
  var panel = document.getElementById("now");
  var list = document.getElementById("now-list");
  var chip = document.getElementById("now-chip");
  var note = document.getElementById("now-note");
  if (!list || !chip || !note) return;
  try {
    var res = await fetch("/api/v1/status/public", { cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    var data = await res.json();
    var items = (data.components || []).map(function (c) { return row(c.name, c.status, c.uptime24hPct); });
    if (firstLoad) {
      // first data waits for the page entrance, then decodes as the panel settles into view
      await pageStarted;
      items.forEach(function (li, i) {
        li.classList.add("lx-in");
        if (!reduced) decode(li.querySelector(".lx-cipher"), 1100 + i * 45);
      });
    }
    list.replaceChildren.apply(list, items);
    chip.className = "lx-chip " + overallClass(data.overallStatus);
    chip.textContent = data.overallLabel;
    note.textContent = "Live from the status API, checked " + new Date(data.generatedAt).toLocaleTimeString();
  } catch (err) {
    list.replaceChildren(row("Status API unreachable", "outage", null));
    chip.className = "lx-chip is-warn";
    chip.textContent = "Unavailable";
    note.textContent = "Could not reach /api/v1/status/public. The status page has details.";
  }
  firstLoad = false;
  scan(panel);
}

void loadStatus();
// Refresh every minute while the tab is visible; each refresh runs one scan along the panel.
setInterval(function () { if (!document.hidden) void loadStatus(); }, 60000);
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
let activeView = "overview";
let refreshPromise = null;
let wsSocket = null;
let wsReconnectTimer = null;
let wsBackoffMs = 2000;

let state = {
  accounts: [],
  threads: [],
  selectedThreadId: null,
  inboxCategory: "",
  inboxUnreadOnly: false,
  packages: [],
  selectedPackageId: null,
  pkgShowArchived: false,
  pcHosts: [],
  selectedPcHostId: null,
  pcRange: "1h",
  pcAnalytics: null,
  pcSnapshot: null,
  xccNodes: [],
  selectedXccNodeId: null,
  xccRange: "1h",
  xccAnalytics: null,
  notifications: [],
  notifUnreadOnly: false,
  devices: [],
  sessions: [],
  auditEvents: []
};

const VIEW_TITLES = {
  overview: "Command Console",
  inbox: "Unified Inbox",
  packages: "Package Tracking",
  pc: "Windows PC Monitor",
  xcc: "XCC Infrastructure Fleet",
  notifications: "Notifications",
  security: "Security & Devices"
};

const authCard = document.getElementById("auth-card");
const sessionPanel = document.getElementById("session-panel");
const errorBox = document.getElementById("auth-error");
const errorText = document.getElementById("auth-error-text");
const successBox = document.getElementById("auth-success");
const successText = document.getElementById("auth-success-text");
const consoleErrorBox = document.getElementById("console-error");
const consoleErrorText = document.getElementById("console-error-text");
const consoleSuccessBox = document.getElementById("console-success");
const consoleSuccessText = document.getElementById("console-success-text");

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
  if (sessionPanel && !sessionPanel.classList.contains("hidden")) {
    if (consoleSuccessBox) consoleSuccessBox.classList.add("hidden");
    if (consoleErrorText) consoleErrorText.textContent = msg;
    if (consoleErrorBox) consoleErrorBox.classList.remove("hidden");
    return;
  }
  if (successBox) successBox.classList.add("hidden");
  if (errorText) errorText.textContent = msg;
  if (errorBox) errorBox.classList.remove("hidden");
  if (authCard) {
    authCard.classList.remove("is-shaking");
    void authCard.offsetWidth;
    authCard.classList.add("is-shaking");
  }
}

function showSuccess(msg) {
  if (sessionPanel && !sessionPanel.classList.contains("hidden")) {
    if (consoleErrorBox) consoleErrorBox.classList.add("hidden");
    if (consoleSuccessText) consoleSuccessText.textContent = msg;
    if (consoleSuccessBox) consoleSuccessBox.classList.remove("hidden");
    return;
  }
  if (errorBox) errorBox.classList.add("hidden");
  if (successText) successText.textContent = msg;
  if (successBox) successBox.classList.remove("hidden");
}

function clearAlerts() {
  if (errorBox) errorBox.classList.add("hidden");
  if (successBox) successBox.classList.add("hidden");
  if (consoleErrorBox) consoleErrorBox.classList.add("hidden");
  if (consoleSuccessBox) consoleSuccessBox.classList.add("hidden");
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
    const raw = localStorage.getItem(SESSION_STORAGE_KEY) || sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function saveSession(data) {
  const serialized = JSON.stringify(data);
  localStorage.setItem(SESSION_STORAGE_KEY, serialized);
  sessionStorage.removeItem(SESSION_STORAGE_KEY);
}

function clearSession() {
  localStorage.removeItem(SESSION_STORAGE_KEY);
  sessionStorage.removeItem(SESSION_STORAGE_KEY);
}

async function rawFetchJson(url, options) {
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

async function refreshStoredSession() {
  if (refreshPromise) return refreshPromise;
  const session = getStoredSession();
  if (!session || !session.refreshToken) {
    throw new Error("No refresh token available.");
  }
  refreshPromise = (async () => {
    const renewed = await rawFetchJson("/api/v1/auth/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: session.refreshToken })
    });
    saveSession(renewed);
    return renewed;
  })();
  try {
    return await refreshPromise;
  } finally {
    refreshPromise = null;
  }
}

async function apiJson(url, options) {
  const session = getStoredSession();
  const buildOpts = (token) => {
    const headers = Object.assign({}, (options && options.headers) || {});
    if (token) headers.Authorization = "Bearer " + token;
    return Object.assign({}, options || {}, { headers });
  };

  try {
    return await rawFetchJson(url, buildOpts(session ? session.accessToken : null));
  } catch (err) {
    if (err && err.status === 401 && session && session.refreshToken) {
      try {
        const renewed = await refreshStoredSession();
        return await rawFetchJson(url, buildOpts(renewed.accessToken));
      } catch {
        handleSessionExpired();
        throw err;
      }
    }
    throw err;
  }
}

function handleSessionExpired() {
  disconnectWebSocket();
  clearSession();
  const avatar = document.getElementById("user-avatar");
  if (avatar) avatar.textContent = "NX";
  document.getElementById("rail-app-nav")?.classList.add("hidden");
  document.getElementById("rail-public-nav")?.classList.remove("hidden");
  document.getElementById("topbar-search-wrap")?.classList.add("hidden");
  document.getElementById("ws-status-pill")?.classList.add("hidden");
  document.getElementById("bell-link")?.classList.add("hidden");
  sessionPanel?.classList.add("hidden");
  authCard?.classList.remove("hidden");
  document.body.classList.add("is-signed-out");
  showError("Session expired. Please sign in again.");
}

function setWsStatus(stateName, label) {
  const pill = document.getElementById("ws-status-pill");
  const text = document.getElementById("ws-status-text");
  if (!pill || !text) return;
  pill.classList.remove("hidden");
  pill.className = "ws-live-pill " + stateName;
  text.textContent = label;
}

function disconnectWebSocket() {
  if (wsReconnectTimer) {
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }
  if (wsSocket) {
    try {
      wsSocket.close();
    } catch {
      // Ignore close error
    }
    wsSocket = null;
  }
}

async function connectWebSocket() {
  disconnectWebSocket();
  const session = getStoredSession();
  if (!session || !session.accessToken) return;

  try {
    setWsStatus("state-not_monitored", "Connecting...");
    const ticketRes = await apiJson("/api/v1/ws/ticket", { method: "POST" });
    const proto = location.protocol === "https:" ? "wss://" : "ws://";
    const url = proto + location.host + "/api/v1/ws?ticket=" + encodeURIComponent(ticketRes.ticket);
    const sock = new WebSocket(url);
    wsSocket = sock;

    sock.addEventListener("open", () => {
      wsBackoffMs = 2000;
      setWsStatus("state-operational", "Live");
    });

    sock.addEventListener("message", (evt) => {
      let msg = null;
      try {
        msg = JSON.parse(evt.data);
      } catch {
        return;
      }
      if (!msg || !msg.type) return;
      if (msg.type === "connected") {
        setWsStatus("state-operational", "Live");
        return;
      }
      if (msg.type.startsWith("jarvis.")) {
        onJarvisEvent(msg);
        return;
      }
      if (msg.type.startsWith("pc_") || msg.type.startsWith("xcc_") || msg.type.startsWith("notification") || msg.type.startsWith("package_") || msg.type.startsWith("mail_")) {
        void refreshActiveView();
      }
    });

    sock.addEventListener("close", () => {
      if (wsSocket !== sock) return;
      wsSocket = null;
      if (!getStoredSession()) return;
      setWsStatus("state-degraded", "Reconnecting...");
      const wait = wsBackoffMs;
      wsBackoffMs = Math.min(30000, wsBackoffMs * 2);
      wsReconnectTimer = setTimeout(() => {
        void connectWebSocket();
      }, wait);
    });
  } catch {
    setWsStatus("state-degraded", "Polling mode");
  }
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

function formatDuration(sec) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  if (d > 0) return d + "d " + h + "h";
  const m = Math.floor((sec % 3600) / 60);
  return h + "h " + m + "m";
}

function buildMicroTile(label, valueText, pct, caption, iconPath) {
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

  if (iconPath) {
    const badge = document.createElement("span");
    badge.className = "micro-tile-badge";
    badge.setAttribute("aria-hidden", "true");
    badge.appendChild(createSvgIcon(iconPath));
    top.appendChild(badge);
  }

  const val = document.createElement("div");
  val.className = "micro-tile-value tabular is-colored";
  val.textContent = valueText;

  const track = document.createElement("div");
  track.className = "progress-track";
  const fill = document.createElement("div");
  fill.className = "progress-fill";
  fill.style.width = Math.max(0, Math.min(100, pct || 0)) + "%";
  track.appendChild(fill);

  const cap = document.createElement("div");
  cap.className = "micro-tile-cap tabular";
  cap.textContent = caption;

  tile.append(top, val, track, cap);
  return tile;
}

function buildPcHostCard(host) {
  const card = document.createElement("article");
  card.className = "fleet-node-card state-" + host.status;

  const head = document.createElement("div");
  head.className = "fleet-card-head";
  const iconBox = document.createElement("div");
  iconBox.className = "fleet-icon-box";
  iconBox.setAttribute("aria-hidden", "true");
  iconBox.appendChild(createSvgIcon("M2 3H14V11.5H2V3ZM5.5 13.5H10.5M8 11.5V13.5"));

  const info = document.createElement("div");
  const row = document.createElement("div");
  row.className = "fleet-card-title-row";
  const name = document.createElement("h3");
  name.className = "fleet-card-title";
  name.textContent = host.hostname;
  const badge = document.createElement("span");
  badge.className = "fleet-state-badge state-" + host.status;
  badge.textContent = host.status.toUpperCase();
  row.append(name, badge);
  const sub = document.createElement("p");
  sub.className = "fleet-card-sub";
  sub.textContent = host.cpuModel + " | " + host.gpuModel;
  info.append(row, sub);
  head.append(iconBox, info);

  const m = host.latestMetric;
  const ramPct = m && m.ramTotalMb > 0 ? Math.round((m.ramUsedMb / m.ramTotalMb) * 100) : 0;
  const gpuPct = m && m.gpuPct !== null ? Math.round(m.gpuPct) : 0;
  const micro = document.createElement("div");
  micro.className = "micro-tiles-grid";
  micro.append(
    buildMicroTile("CPU", m ? m.cpuPct.toFixed(0) + "%" : "N/A", m ? m.cpuPct : 0, m && m.cpuTempC !== null ? m.cpuTempC.toFixed(0) + " C" : host.osVersion, "M2 8.5H5L7 4.5L9 11.5L11 8.5H14"),
    buildMicroTile("GPU", m && m.gpuPct !== null ? gpuPct + "%" : "N/A", gpuPct, m && m.gpuTempC !== null ? m.gpuTempC.toFixed(0) + " C" : "No GPU sample", "M3 12V7M8 12V4M13 12V8"),
    buildMicroTile("RAM", m ? ramPct + "%" : "N/A", ramPct, m ? (m.ramUsedMb / 1024).toFixed(1) + " / " + (m.ramTotalMb / 1024).toFixed(1) + " GB" : (host.ramTotalMb / 1024).toFixed(0) + " GB total", "M3 4H13V12H3V4ZM3 7H13"),
    buildMicroTile("DISK", m ? m.diskUsedPct.toFixed(0) + "%" : "N/A", m ? m.diskUsedPct : 0, m ? Math.round(m.diskReadKbps) + "r / " + Math.round(m.diskWriteKbps) + "w KB/s" : "No disk sample", "M3 5H13M3 8H13M3 11H9"),
    buildMicroTile("NETWORK", m ? Math.round(m.netDownKbps) + " KB/s" : "N/A", m ? Math.min(100, m.netDownKbps / 200) : 0, m ? "Up " + Math.round(m.netUpKbps) + " KB/s" : "No network sample", "M3 12V4M3 12H13M5.5 9L8 6.5L10 8.5L13 5"),
    buildMicroTile("UPTIME", m ? formatDuration(m.uptimeSec) : "N/A", m ? 100 : 0, host.lastHeartbeatAt ? "Last beat " + new Date(host.lastHeartbeatAt).toLocaleTimeString() : "Offline", "M8 4V8L10.5 9.5")
  );

  card.append(head, micro);
  return card;
}

function buildXccNodeCard(node) {
  const card = document.createElement("article");
  card.className = "fleet-node-card state-" + node.status;

  const head = document.createElement("div");
  head.className = "fleet-card-head";
  const iconBox = document.createElement("div");
  iconBox.className = "fleet-icon-box";
  iconBox.setAttribute("aria-hidden", "true");
  iconBox.appendChild(createSvgIcon("M2.5 2.5H13.5V7H2.5V2.5ZM2.5 9H13.5V13.5H2.5V9Z"));

  const info = document.createElement("div");
  const row = document.createElement("div");
  row.className = "fleet-card-title-row";
  const name = document.createElement("h3");
  name.className = "fleet-card-title";
  name.textContent = node.name;
  const badge = document.createElement("span");
  badge.className = "fleet-state-badge state-" + node.status;
  badge.textContent = node.status.toUpperCase();
  row.append(name, badge);
  const sub = document.createElement("p");
  sub.className = "fleet-card-sub";
  sub.textContent = node.hostname + " | " + node.osInfo;
  info.append(row, sub);
  head.append(iconBox, info);

  const m = node.latestMetric;
  const cpuPct = m ? m.cpuPct : 0;
  const ramPct = m && m.ramTotalMb > 0 ? Math.round((m.ramUsedMb / m.ramTotalMb) * 100) : 0;
  const diskPct = m && m.diskTotalGb > 0 ? Math.round((m.diskUsedGb / m.diskTotalGb) * 100) : 0;
  const swapPct = m && m.swapTotalMb > 0 ? Math.round((m.swapUsedMb / m.swapTotalMb) * 100) : 0;

  const micro = document.createElement("div");
  micro.className = "micro-tiles-grid";
  micro.append(
    buildMicroTile("CPU", m ? cpuPct.toFixed(0) + "%" : "N/A", cpuPct, node.cpuCores + " cores", "M2 8.5H5L7 4.5L9 11.5L11 8.5H14"),
    buildMicroTile("RAM", m ? ramPct + "%" : "N/A", ramPct, m ? (m.ramUsedMb / 1024).toFixed(1) + " / " + (m.ramTotalMb / 1024).toFixed(1) + " GB" : "No sample", "M3 4H13V12H3V4ZM3 7H13"),
    buildMicroTile("DISK", m ? diskPct + "%" : "N/A", diskPct, m ? m.diskUsedGb.toFixed(1) + " / " + m.diskTotalGb.toFixed(0) + " GB" : "No sample", "M3 5H13M3 8H13M3 11H9"),
    buildMicroTile("LOAD", m ? m.load1m.toFixed(2) : "N/A", m ? Math.min(100, m.load1m * 25) : 0, m ? "5m " + m.load5m.toFixed(2) + " | 15m " + m.load15m.toFixed(2) : "No sample", "M3 12V7M8 12V4M13 12V8"),
    buildMicroTile("UPTIME", m ? formatDuration(m.uptimeSec) : "N/A", m ? 100 : 0, "Since reboot", "M8 4V8L10.5 9.5"),
    buildMicroTile("SWAP", m && m.swapTotalMb > 0 ? swapPct + "%" : "Off", swapPct, m && m.swapTotalMb > 0 ? m.swapUsedMb + " / " + m.swapTotalMb + " MB" : "Swap disabled", "M4 6H12M10 4L12 6L10 8M12 10H4M6 12L4 10L6 8")
  );

  card.append(head, micro);

  if (node.services && node.services.length > 0) {
    const units = document.createElement("div");
    units.className = "unit-pills-row";
    for (const svc of node.services) {
      const upill = document.createElement("span");
      const cls = svc.activeState === "active" ? "state-operational" : "state-outage";
      upill.className = "unit-pill " + cls;
      const dot = document.createElement("span");
      dot.className = "status-dot";
      dot.setAttribute("aria-hidden", "true");
      const utext = document.createElement("span");
      utext.textContent = svc.unitName + " (" + svc.activeState + ")";
      upill.append(dot, utext);
      units.appendChild(upill);
    }
    card.appendChild(units);
  }
  return card;
}

function drawTelemetryCanvas(canvasId, points, seriesList) {
  const canvas = document.getElementById(canvasId);
  if (!canvas || !canvas.getContext) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(300, Math.floor(rect.width || 920));
  const h = 220;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  ctx.fillStyle = "#0E0C0F";
  ctx.fillRect(0, 0, w, h);

  const padL = 40;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  ctx.strokeStyle = "#241F26";
  ctx.lineWidth = 1;
  ctx.font = "11px Inter, Segoe UI, sans-serif";
  ctx.fillStyle = "#8E8192";

  for (let pct = 0; pct <= 100; pct += 25) {
    const y = padT + plotH - (pct / 100) * plotH;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
    ctx.fillText(pct + "%", 6, y + 4);
  }

  if (!points || points.length === 0) {
    ctx.fillStyle = "#A99FAC";
    ctx.fillText("No historical telemetry buckets available for this time range yet.", padL + 12, padT + plotH / 2);
    return;
  }

  const count = points.length;
  const xFor = (idx) => padL + (count === 1 ? plotW / 2 : (idx / (count - 1)) * plotW);

  ctx.fillStyle = "rgba(107, 114, 128, 0.12)";
  for (let i = 0; i < count; i++) {
    if (points[i].isOfflineGap) {
      const gx = xFor(i);
      const stepW = count > 1 ? plotW / (count - 1) : plotW;
      ctx.fillRect(gx - stepW / 2, padT, Math.max(2, stepW), plotH);
    }
  }

  for (const s of seriesList) {
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    let drawing = false;
    for (let i = 0; i < count; i++) {
      const pt = points[i];
      const val = pt.isOfflineGap ? null : s.extract(pt);
      if (val === null || val === undefined || Number.isNaN(val)) {
        drawing = false;
        continue;
      }
      const x = xFor(i);
      const clamped = Math.max(0, Math.min(100, val));
      const y = padT + plotH - (clamped / 100) * plotH;
      if (!drawing) {
        ctx.moveTo(x, y);
        drawing = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
  }

  ctx.fillStyle = "#8E8192";
  const firstLabel = new Date(points[0].bucketAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const lastLabel = new Date(points[count - 1].bucketAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  ctx.fillText(firstLabel, padL, h - 6);
  const lastWidth = ctx.measureText(lastLabel).width;
  ctx.fillText(lastLabel, w - padR - lastWidth, h - 6);
}

function renderPairingResult(codeElId, cliElId, boxElId, pairingData, nameValue) {
  const box = document.getElementById(boxElId);
  const codeEl = document.getElementById(codeElId);
  const cliEl = document.getElementById(cliElId);
  if (!box || !codeEl || !cliEl) return;

  codeEl.textContent = pairingData.pairingCode;
  const baseUrl = location.origin;
  if (pairingData.platform === "windows_agent") {
    cliEl.textContent =
      "dotnet run --project src/Nexus.Agent -- --pair " +
      pairingData.pairingCode +
      " --server " +
      baseUrl;
  } else if (pairingData.platform === "xcc_agent") {
    cliEl.textContent =
      "./nexus-xcc-agent -pair " +
      pairingData.pairingCode +
      " -server " +
      baseUrl +
      " -name \\"" +
      (nameValue || "XCC-Node") +
      "\\"";
  } else {
    cliEl.textContent =
      "Pairing code for " +
      pairingData.platform +
      " (" +
      (pairingData.scopes || []).join(", ") +
      "), expires " +
      new Date(pairingData.expiresAt).toLocaleTimeString();
  }
  box.classList.remove("hidden");
}

function renderOverviewView() {
  const statNodes = document.getElementById("stat-nodes");
  const statPackages = document.getElementById("stat-packages");
  const statUnread = document.getElementById("stat-unread");
  const statSessions = document.getElementById("stat-sessions");

  const activeSessions = state.sessions.filter((s) => !s.revokedAt).length;
  const activePkgs = state.packages.filter((p) => !p.isArchived).length;
  const unreadAlerts = state.notifications.filter((n) => !n.readAt).length;

  if (statNodes) statNodes.textContent = String(state.pcHosts.length + state.xccNodes.length);
  if (statPackages) statPackages.textContent = String(activePkgs);
  if (statUnread) statUnread.textContent = String(unreadAlerts);
  if (statSessions) statSessions.textContent = String(activeSessions);

  const fleetBox = document.getElementById("overview-fleet-container");
  const fleetCount = document.getElementById("overview-fleet-count");
  if (fleetBox) {
    fleetBox.replaceChildren();
    const total = state.pcHosts.length + state.xccNodes.length;
    if (fleetCount) fleetCount.textContent = total + " hosts";
    if (total === 0) {
      fleetBox.className = "empty-state";
      fleetBox.textContent = "No Windows PC or XCC server agents paired yet. Open PC Monitor or XCC Fleet to generate a pairing code.";
    } else {
      fleetBox.className = "fleet-content";
      const grid = document.createElement("div");
      grid.className = "fleet-cards-grid";
      for (const host of state.pcHosts) grid.appendChild(buildPcHostCard(host));
      for (const node of state.xccNodes) grid.appendChild(buildXccNodeCard(node));
      fleetBox.appendChild(grid);
    }
  }

  const tbody = document.getElementById("overview-notif-tbody");
  if (tbody) {
    tbody.replaceChildren();
    const slice = state.notifications.slice(0, 6);
    if (slice.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 5;
      td.textContent = "No alerts recorded yet.";
      tr.appendChild(td);
      tbody.appendChild(tr);
    } else {
      for (const n of slice) {
        const tr = document.createElement("tr");
        const tdA = document.createElement("td");
        const p = document.createElement("div");
        p.className = "flow-row-primary";
        p.textContent = n.title;
        const s = document.createElement("div");
        s.className = "flow-row-sub";
        s.textContent = n.body;
        tdA.append(p, s);

        const tdCat = document.createElement("td");
        const chip = document.createElement("span");
        chip.className = "flow-chip";
        chip.textContent = n.category.replace(/_/g, " ");
        tdCat.appendChild(chip);

        const tdTime = document.createElement("td");
        tdTime.className = "tabular";
        tdTime.textContent = new Date(n.createdAt).toLocaleString();

        const tdState = document.createElement("td");
        const pill = document.createElement("span");
        pill.className = n.readAt ? "flow-status-muted" : "flow-status-active";
        pill.textContent = n.readAt ? "Read" : "Unread";
        tdState.appendChild(pill);

        const tdAct = document.createElement("td");
        if (!n.readAt) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "btn btn-sm";
          btn.textContent = "Mark read";
          btn.addEventListener("click", () => {
            void markNotificationRead(n.id);
          });
          tdAct.appendChild(btn);
        } else {
          tdAct.textContent = "Done";
        }
        tr.append(tdA, tdCat, tdTime, tdState, tdAct);
        tbody.appendChild(tr);
      }
    }
  }
}

function renderInboxView() {
  const accRow = document.getElementById("inbox-accounts-row");
  if (accRow) {
    accRow.replaceChildren();
    if (state.accounts.length === 0) {
      const span = document.createElement("span");
      span.className = "field-help";
      span.textContent = "No mailboxes connected yet.";
      accRow.appendChild(span);
    } else {
      for (const acc of state.accounts) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "chip-filter-btn";
        chip.textContent = acc.displayName + " (" + acc.provider + ") - Sync";
        chip.addEventListener("click", async () => {
          clearAlerts();
          try {
            await apiJson("/api/v1/mail/accounts/" + acc.id + "/sync", { method: "POST" });
            showSuccess("Synced " + acc.emailAddress + ".");
            await loadInboxData();
          } catch (err) {
            showError(err instanceof Error ? err.message : "Sync failed.");
          }
        });
        accRow.appendChild(chip);
      }
    }
  }

  const tbody = document.getElementById("inbox-tbody");
  const countLabel = document.getElementById("inbox-count-label");
  if (countLabel) countLabel.textContent = state.threads.length + " threads";
  if (tbody) {
    tbody.replaceChildren();
    if (state.threads.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 4;
      td.textContent = "No email threads match the current filter.";
      tr.appendChild(td);
      tbody.appendChild(tr);
    } else {
      for (const th of state.threads) {
        const tr = document.createElement("tr");
        tr.setAttribute("data-search", (th.subject + " " + th.snippet + " " + th.category).toLowerCase());
        const tdSub = document.createElement("td");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-sm";
        btn.textContent = th.subject || "(No subject)";
        btn.addEventListener("click", () => {
          void openThreadDetail(th.id);
        });
        const snip = document.createElement("div");
        snip.className = "flow-row-sub";
        snip.textContent = th.snippet;
        tdSub.append(btn, snip);

        const tdCat = document.createElement("td");
        const c = document.createElement("span");
        c.className = "flow-chip";
        c.textContent = th.category;
        tdCat.appendChild(c);

        const tdTime = document.createElement("td");
        tdTime.className = "tabular";
        tdTime.textContent = new Date(th.lastMessageAt).toLocaleString();

        const tdState = document.createElement("td");
        const pill = document.createElement("span");
        pill.className = th.unreadCount > 0 ? "flow-status-active" : "flow-status-muted";
        pill.textContent = th.unreadCount > 0 ? th.unreadCount + " unread" : "Read";
        tdState.appendChild(pill);

        tr.append(tdSub, tdCat, tdTime, tdState);
        tbody.appendChild(tr);
      }
    }
  }
  applyRowFilter();
}

async function openThreadDetail(threadId) {
  state.selectedThreadId = threadId;
  const panel = document.getElementById("inbox-detail");
  if (!panel) return;
  panel.replaceChildren();
  const loading = document.createElement("div");
  loading.className = "empty-state";
  loading.textContent = "Loading thread messages...";
  panel.appendChild(loading);

  try {
    const detail = await apiJson("/api/v1/mail/threads/" + threadId);
    panel.replaceChildren();
    const title = document.createElement("h3");
    title.className = "flow-table-title";
    title.textContent = detail.thread.subject || "(No subject)";

    const actions = document.createElement("div");
    actions.className = "action-row";

    const readBtn = document.createElement("button");
    readBtn.type = "button";
    readBtn.className = "btn btn-sm";
    readBtn.textContent = detail.thread.unreadCount > 0 ? "Mark read" : "Mark unread";
    readBtn.addEventListener("click", async () => {
      await apiJson("/api/v1/mail/threads/" + threadId, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isRead: detail.thread.unreadCount > 0 })
      });
      await loadInboxData();
      await openThreadDetail(threadId);
    });

    const starBtn = document.createElement("button");
    starBtn.type = "button";
    starBtn.className = "btn btn-sm";
    starBtn.textContent = detail.thread.isStarred ? "Unstar" : "Star";
    starBtn.addEventListener("click", async () => {
      await apiJson("/api/v1/mail/threads/" + threadId, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isStarred: !detail.thread.isStarred })
      });
      await loadInboxData();
      await openThreadDetail(threadId);
    });

    const archBtn = document.createElement("button");
    archBtn.type = "button";
    archBtn.className = "btn btn-sm";
    archBtn.textContent = detail.thread.isArchived ? "Unarchive" : "Archive";
    archBtn.addEventListener("click", async () => {
      await apiJson("/api/v1/mail/threads/" + threadId, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isArchived: !detail.thread.isArchived })
      });
      await loadInboxData();
    });

    actions.append(readBtn, starBtn, archBtn);
    panel.append(title, actions);

    for (const msg of detail.messages || []) {
      const box = document.createElement("article");
      box.className = "detail-message-item";
      const from = document.createElement("div");
      from.className = "flow-row-primary";
      from.textContent = msg.fromAddr;
      const meta = document.createElement("div");
      meta.className = "flow-row-sub tabular";
      meta.textContent = new Date(msg.receivedAt).toLocaleString();
      box.append(from, meta, msg.bodyHtmlSanitized ? renderEmailHtml(msg.bodyHtmlSanitized) : plainBody(msg.bodyText));
      panel.appendChild(box);
    }
  } catch (err) {
    panel.replaceChildren();
    const e = document.createElement("div");
    e.className = "empty-state";
    e.textContent = err instanceof Error ? err.message : "Failed to load thread.";
    panel.appendChild(e);
  }
}

function plainBody(text) {
  const body = document.createElement("pre");
  body.className = "detail-message-body";
  body.textContent = text || "";
  return body;
}

// The email renders in a sandboxed frame: no scripts (sandbox and the frame's own CSP), links open
// in a new tab, and the frame grows to the email's height. Emails are designed for white paper.
function renderEmailHtml(html) {
  const frame = document.createElement("iframe");
  frame.className = "detail-message-html";
  frame.title = "Email content";
  frame.setAttribute("sandbox", "allow-same-origin allow-popups allow-popups-to-escape-sandbox");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.src = "/mail-frame";
  frame.addEventListener("load", () => {
    const doc = frame.contentDocument;
    if (!doc || doc.body.dataset.filled) return;
    doc.open();
    doc.write(
      '<!doctype html><html><head><meta charset="utf-8"><base target="_blank">' +
      "<style>html,body{margin:0;background:#fff;color:#1f1d20;font:14px/1.5 -apple-system,'Segoe UI',sans-serif;}" +
      "body{padding:16px;overflow-wrap:anywhere;}img{max-width:100%;height:auto;}table{max-width:100%;}</style>" +
      '</head><body data-filled="1">' + html + "</body></html>"
    );
    doc.close();
    const fit = () => { frame.style.height = doc.documentElement.scrollHeight + "px"; };
    fit();
    doc.addEventListener("load", fit, true); // images arriving late
    setTimeout(fit, 400);
  }, { once: true });
  return frame;
}

// ---------- assistant ----------
const chatTurns = [];

function appendChat(role, text, extra) {
  const log = document.getElementById("chat-log");
  if (!log) return null;
  const suggest = document.getElementById("chat-suggest");
  if (suggest) suggest.classList.add("hidden");
  const el = document.createElement("div");
  el.className = "chat-msg " + (role === "user" ? "from-user" : "from-nexus") + (extra && extra.error ? " is-error" : "");
  el.textContent = text;
  if (extra && extra.actions && extra.actions.length) {
    const row = document.createElement("div");
    row.className = "chat-actions";
    for (const a of extra.actions) {
      const chip = document.createElement("span");
      chip.className = "chat-action";
      chip.textContent = a.summary;
      row.appendChild(chip);
    }
    el.appendChild(row);
  }
  if (extra && extra.pending) {
    for (const p of extra.pending) el.appendChild(controlConfirm(p));
  }
  if (extra && extra.screenshots) {
    for (const s of extra.screenshots) el.appendChild(controlScreenshot(s));
  }
  if (extra && extra.model) {
    const meta = document.createElement("div");
    meta.className = "chat-meta";
    meta.textContent = extra.model;
    el.appendChild(meta);
  }
  log.appendChild(el);
  log.scrollTop = log.scrollHeight;
  return el;
}

// a PC command waits here until the owner presses Confirm
function controlConfirm(p) {
  const box = document.createElement("div");
  box.className = "chat-confirm";
  const label = document.createElement("span");
  label.textContent = p.summary;
  const yes = document.createElement("button");
  yes.type = "button";
  yes.className = "btn btn-danger";
  yes.textContent = "Confirm";
  const no = document.createElement("button");
  no.type = "button";
  no.className = "btn";
  no.textContent = "Cancel";
  const decide = async (verb) => {
    yes.disabled = true; no.disabled = true;
    try {
      await apiJson("/api/v1/control/commands/" + encodeURIComponent(p.id) + "/" + verb, { method: "POST" });
      label.textContent = (verb === "confirm" ? "Sent: " : "Cancelled: ") + p.summary;
      yes.remove(); no.remove();
    } catch (err) {
      label.textContent = (err instanceof Error ? err.message : "Failed") + ": " + p.summary;
      yes.disabled = false; no.disabled = false;
    }
  };
  yes.addEventListener("click", () => decide("confirm"));
  no.addEventListener("click", () => decide("cancel"));
  box.append(label, yes, no);
  return box;
}

// screenshots need the bearer token, so they come in as a blob rather than a plain img src
function controlScreenshot(s) {
  const link = document.createElement("a");
  link.className = "chat-shot";
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = "Loading " + s.summary + "...";
  (async () => {
    const send = (token) => fetch("/api/v1/control/commands/" + encodeURIComponent(s.id) + "/image", { headers: { Authorization: "Bearer " + token } });
    let session = getStoredSession();
    let res = await send(session ? session.accessToken : "");
    if (res.status === 401 && session && session.refreshToken) res = await send((await refreshStoredSession()).accessToken);
    if (!res.ok) throw new Error("gone");
    const url = URL.createObjectURL(await res.blob());
    const img = document.createElement("img");
    img.src = url;
    img.alt = s.summary;
    link.textContent = "";
    link.href = url;
    link.appendChild(img);
  })().catch(() => { link.textContent = "The screenshot is no longer available."; });
  return link;
}

async function sendChat(text) {
  const input = document.getElementById("chat-input");
  const sendBtn = document.getElementById("chat-send-btn");
  const content = (text || "").trim();
  if (!content || (sendBtn && sendBtn.getAttribute("aria-busy") === "true")) return;
  chatTurns.push({ role: "user", content: content });
  appendChat("user", content);
  if (input) input.value = "";
  if (sendBtn) { sendBtn.setAttribute("aria-busy", "true"); sendBtn.disabled = true; }
  const thinking = appendChat("nexus", "Thinking...");
  try {
    const res = await apiJson("/api/v1/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: chatTurns.slice(-20) })
    });
    if (thinking) thinking.remove();
    chatTurns.push({ role: "assistant", content: res.reply });
    appendChat("nexus", res.reply, { actions: res.actions, model: res.model, pending: res.pending, screenshots: res.screenshots });
    if (res.actions && res.actions.length) {
      // the assistant changed mail or packages: refresh what the other views show
      try { await loadInboxData(); } catch {}
    }
  } catch (err) {
    if (thinking) thinking.remove();
    chatTurns.pop();
    appendChat("nexus", err instanceof Error ? err.message : "The assistant did not answer.", { error: true });
  } finally {
    if (sendBtn) { sendBtn.removeAttribute("aria-busy"); sendBtn.disabled = false; }
    if (input) input.focus();
  }
}

(function wireAssistant() {
  const form = document.getElementById("chat-form");
  const input = document.getElementById("chat-input");
  if (!form || !input) return;
  form.addEventListener("submit", (e) => { e.preventDefault(); sendChat(input.value); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendChat(input.value); }
  });
  for (const chip of document.querySelectorAll("#chat-suggest [data-prompt]")) {
    chip.addEventListener("click", () => sendChat(chip.getAttribute("data-prompt")));
  }
  const clear = document.getElementById("chat-clear-btn");
  if (clear) clear.addEventListener("click", () => {
    chatTurns.length = 0;
    const log = document.getElementById("chat-log");
    const suggest = document.getElementById("chat-suggest");
    if (log) for (const m of [...log.querySelectorAll(".chat-msg")]) m.remove();
    if (suggest) suggest.classList.remove("hidden");
  });
})();

function renderPackagesView() {
  const tbody = document.getElementById("packages-tbody");
  const countLabel = document.getElementById("pkg-count-label");
  if (countLabel) countLabel.textContent = state.packages.length + " parcels";
  if (!tbody) return;
  tbody.replaceChildren();

  if (state.packages.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 4;
    td.textContent = "No packages tracked yet. Click + Track Package to add one.";
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  for (const pkg of state.packages) {
    const tr = document.createElement("tr");
    tr.setAttribute("data-search", ((pkg.customLabel || "") + " " + pkg.trackingNumber + " " + pkg.carrierName + " " + pkg.status).toLowerCase());

    const tdParcel = document.createElement("td");
    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "btn btn-sm";
    openBtn.textContent = pkg.customLabel || pkg.trackingNumber;
    openBtn.addEventListener("click", () => {
      void openPackageDetail(pkg.id);
    });
    const sub = document.createElement("div");
    sub.className = "flow-row-sub tabular";
    sub.textContent = pkg.trackingNumber;
    tdParcel.append(openBtn, sub);

    const tdCarrier = document.createElement("td");
    const c1 = document.createElement("span");
    c1.className = "flow-chip";
    c1.textContent = pkg.carrierName + " | " + (pkg.trackingSource === "email_parsed" ? "Email-tracked" : "Direct API");
    tdCarrier.appendChild(c1);

    const tdStatus = document.createElement("td");
    const sp = document.createElement("span");
    sp.className = pkg.status === "delivered" ? "flow-status-active" : "flow-chip";
    sp.textContent = pkg.status.replace(/_/g, " ");
    tdStatus.appendChild(sp);

    const tdAct = document.createElement("td");
    const refBtn = document.createElement("button");
    refBtn.type = "button";
    refBtn.className = "btn btn-sm";
    refBtn.textContent = "Refresh";
    refBtn.addEventListener("click", async () => {
      try {
        await apiJson("/api/v1/packages/" + pkg.id + "/refresh", { method: "POST" });
        await loadPackagesData();
        if (state.selectedPackageId === pkg.id) await openPackageDetail(pkg.id);
      } catch (err) {
        showError(err instanceof Error ? err.message : "Refresh failed.");
      }
    });
    tdAct.appendChild(refBtn);

    tr.append(tdParcel, tdCarrier, tdStatus, tdAct);
    tbody.appendChild(tr);
  }
  applyRowFilter();
}

async function openPackageDetail(packageId) {
  state.selectedPackageId = packageId;
  const panel = document.getElementById("package-detail");
  if (!panel) return;
  panel.replaceChildren();
  const loading = document.createElement("div");
  loading.className = "empty-state";
  loading.textContent = "Loading tracking events...";
  panel.appendChild(loading);

  try {
    const detail = await apiJson("/api/v1/packages/" + packageId);
    const pkg = detail.package;
    panel.replaceChildren();

    const title = document.createElement("h3");
    title.className = "flow-table-title";
    title.textContent = pkg.customLabel || pkg.trackingNumber;

    const meta = document.createElement("p");
    meta.className = "field-help tabular";
    meta.textContent = pkg.carrierName + " | " + pkg.trackingNumber + " | Status: " + pkg.status.replace(/_/g, " ");

    const actions = document.createElement("div");
    actions.className = "action-row";

    const archBtn = document.createElement("button");
    archBtn.type = "button";
    archBtn.className = "btn btn-sm";
    archBtn.textContent = pkg.isArchived ? "Unarchive" : "Archive";
    archBtn.addEventListener("click", async () => {
      await apiJson("/api/v1/packages/" + pkg.id, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isArchived: !pkg.isArchived })
      });
      await loadPackagesData();
      await openPackageDetail(pkg.id);
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn btn-sm btn-danger";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", async () => {
      await apiJson("/api/v1/packages/" + pkg.id, { method: "DELETE" });
      state.selectedPackageId = null;
      panel.replaceChildren();
      const d = document.createElement("div");
      d.className = "empty-state";
      d.textContent = "Package deleted.";
      panel.appendChild(d);
      await loadPackagesData();
    });
    actions.append(archBtn, delBtn);

    if (pkg.trackingUrl) {
      const link = document.createElement("a");
      link.href = pkg.trackingUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.className = "btn btn-sm";
      link.textContent = "Carrier Lookup";
      actions.appendChild(link);
    }

    panel.append(title, meta, actions);

    const events = detail.events || [];
    if (events.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "No carrier events recorded yet.";
      panel.appendChild(empty);
    } else {
      for (const ev of events) {
        const item = document.createElement("div");
        item.className = "detail-message-item";
        const d = document.createElement("div");
        d.className = "flow-row-primary";
        d.textContent = ev.description;
        const m = document.createElement("div");
        m.className = "flow-row-sub tabular";
        m.textContent = new Date(ev.occurredAt).toLocaleString() + (ev.location ? " | " + ev.location : "");
        item.append(d, m);
        panel.appendChild(item);
      }
    }
  } catch (err) {
    panel.replaceChildren();
    const e = document.createElement("div");
    e.className = "empty-state";
    e.textContent = err instanceof Error ? err.message : "Failed to load package.";
    panel.appendChild(e);
  }
}

function renderPcView() {
  const hostsBox = document.getElementById("pc-hosts-container");
  const chartCard = document.getElementById("pc-chart-card");
  if (hostsBox) {
    hostsBox.replaceChildren();
    if (state.pcHosts.length === 0) {
      hostsBox.className = "empty-state";
      hostsBox.textContent = "No Windows PC agent paired yet. Generate a pairing code above and pair agents/windows-agent.";
      chartCard?.classList.add("hidden");
    } else {
      hostsBox.className = "fleet-content";
      const grid = document.createElement("div");
      grid.className = "fleet-cards-grid";
      for (const h of state.pcHosts) grid.appendChild(buildPcHostCard(h));
      hostsBox.appendChild(grid);
      chartCard?.classList.remove("hidden");
    }
  }

  if (state.pcAnalytics) {
    const sum = state.pcAnalytics.summary;
    const sumEl = document.getElementById("pc-analytics-summary");
    if (sumEl && sum) {
      const up = sum.uptimePctInRange !== null ? sum.uptimePctInRange.toFixed(1) + "% online" : "Pending";
      const maxCpu = sum.maxCpuPct !== null ? sum.maxCpuPct.toFixed(0) + "% max CPU" : "-";
      sumEl.textContent = "Range " + state.pcRange + " | " + up + " | " + maxCpu;
    }
    drawTelemetryCanvas("pc-chart-canvas", state.pcAnalytics.points || [], [
      { color: "#22C55E", extract: (p) => p.cpuPctAvg },
      { color: "#8F7BFE", extract: (p) => p.gpuPctAvg },
      { color: "#60A5FA", extract: (p) => p.ramUsedMbAvg && p.ramTotalMbAvg ? (p.ramUsedMbAvg / p.ramTotalMbAvg) * 100 : null }
    ]);
  }

  const procBody = document.getElementById("pc-processes-tbody");
  const procUpd = document.getElementById("pc-proc-updated");
  const snap = state.pcSnapshot;
  if (procUpd) procUpd.textContent = snap && snap.updatedAt ? new Date(snap.updatedAt).toLocaleTimeString() : "";
  if (procBody) {
    procBody.replaceChildren();
    const procs = snap && snap.processes ? snap.processes.slice(0, 15) : [];
    if (procs.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 4;
      td.textContent = "No live process snapshot yet.";
      tr.appendChild(td);
      procBody.appendChild(tr);
    } else {
      for (const pr of procs) {
        const tr = document.createElement("tr");
        const tdN = document.createElement("td");
        tdN.textContent = pr.processName;
        const tdP = document.createElement("td");
        tdP.className = "tabular";
        tdP.textContent = String(pr.pid);
        const tdC = document.createElement("td");
        tdC.className = "tabular";
        tdC.textContent = pr.cpuPct.toFixed(1) + "%";
        const tdR = document.createElement("td");
        tdR.className = "tabular";
        tdR.textContent = Math.round(pr.ramMb) + " MB";
        tr.append(tdN, tdP, tdC, tdR);
        procBody.appendChild(tr);
      }
    }
  }

  const disksBox = document.getElementById("pc-disks-container");
  if (disksBox) {
    disksBox.replaceChildren();
    const disks = snap && snap.disksHealth ? snap.disksHealth : [];
    if (disks.length === 0) {
      disksBox.className = "empty-state";
      disksBox.textContent = "No disk health snapshot yet.";
    } else {
      disksBox.className = "detail-card";
      for (const d of disks) {
        const box = document.createElement("div");
        box.className = "detail-message-item";
        const p = document.createElement("div");
        p.className = "flow-row-primary";
        p.textContent = d.mount + " (" + d.name + ") - " + d.healthStatus;
        const m = document.createElement("div");
        m.className = "flow-row-sub tabular";
        m.textContent = d.usedGb.toFixed(1) + " / " + d.totalGb.toFixed(1) + " GB used" + (d.temperatureC !== null ? " | " + d.temperatureC + " C" : "");
        box.append(p, m);
        disksBox.appendChild(box);
      }
    }
  }
}

function renderXccNodes() {
  const container = document.getElementById("xcc-nodes-container");
  const countLabel = document.getElementById("xcc-count-label");
  const chartCard = document.getElementById("xcc-chart-card");
  const select = document.getElementById("xcc-node-select");

  if (!container) return;
  container.replaceChildren();
  if (countLabel) countLabel.textContent = state.xccNodes.length + " nodes";

  if (state.xccNodes.length === 0) {
    container.className = "empty-state";
    container.textContent = "No XCC server nodes paired yet. Generate a pairing code above to connect agents/xcc-agent on an Ubuntu server.";
    chartCard?.classList.add("hidden");
    return;
  }

  container.className = "fleet-content";
  const grid = document.createElement("div");
  grid.className = "fleet-cards-grid";
  for (const node of state.xccNodes) {
    grid.appendChild(buildXccNodeCard(node));
  }
  container.appendChild(grid);

  if (select) {
    select.replaceChildren();
    for (const node of state.xccNodes) {
      const opt = document.createElement("option");
      opt.value = node.id;
      opt.textContent = node.name + " (" + node.hostname + ")";
      if (node.id === state.selectedXccNodeId) opt.selected = true;
      select.appendChild(opt);
    }
  }
  chartCard?.classList.remove("hidden");

  if (state.xccAnalytics) {
    drawTelemetryCanvas("xcc-chart-canvas", state.xccAnalytics.points || [], [
      { color: "#22C55E", extract: (p) => p.cpuPctAvg },
      { color: "#60A5FA", extract: (p) => p.ramUsedMbAvg && p.ramTotalMbAvg ? (p.ramUsedMbAvg / p.ramTotalMbAvg) * 100 : null }
    ]);
  }
}

function renderNotificationsTable(items) {
  const tbody = document.getElementById("notifications-tbody");
  const countLabel = document.getElementById("notifications-count-label");
  const bell = document.getElementById("bell-badge");
  const railBadge = document.getElementById("rail-notif-badge");
  const unread = items.filter((n) => !n.readAt).length;
  if (countLabel) countLabel.textContent = items.length + " loaded, " + unread + " unread";
  if (bell) {
    bell.textContent = String(unread);
    bell.classList.toggle("hidden", unread === 0);
  }
  if (railBadge) {
    railBadge.textContent = String(unread);
    railBadge.classList.toggle("hidden", unread === 0);
  }
  if (!tbody) return;
  tbody.replaceChildren();

  const visible = state.notifUnreadOnly ? items.filter((n) => !n.readAt) : items;
  if (visible.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 6;
    td.textContent = state.notifUnreadOnly ? "No unread notifications." : "No notifications recorded yet.";
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  for (const n of visible) {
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

    const tdAct = document.createElement("td");
    if (!n.readAt) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm";
      btn.textContent = "Mark read";
      btn.addEventListener("click", () => {
        void markNotificationRead(n.id);
      });
      tdAct.appendChild(btn);
    } else {
      tdAct.textContent = "Read";
    }

    tr.append(tdMain, tdCat, tdPri, tdTime, tdState, tdAct);
    tbody.appendChild(tr);
  }
  applyRowFilter();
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
    td.colSpan = 6;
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

    const tdAct = document.createElement("td");
    if (!dev.revokedAt) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm btn-danger";
      btn.textContent = "Revoke";
      btn.addEventListener("click", async () => {
        try {
          await apiJson("/api/v1/security/devices/" + dev.id, { method: "DELETE" });
          showSuccess("Revoked device " + dev.name + ".");
          await loadSecurityData();
        } catch (err) {
          showError(err instanceof Error ? err.message : "Failed to revoke device.");
        }
      });
      tdAct.appendChild(btn);
    } else {
      tdAct.textContent = "Revoked";
    }

    tr.append(tdName, tdPlat, tdScopes, tdSeen, tdStatus, tdAct);
    tbody.appendChild(tr);
  }
  applyRowFilter();
}

function renderSecurityView() {
  renderDevicesTable(state.devices);

  const sessBody = document.getElementById("sessions-tbody");
  const sessCount = document.getElementById("sessions-count-label");
  if (sessCount) sessCount.textContent = state.sessions.length + " total";
  if (sessBody) {
    sessBody.replaceChildren();
    for (const s of state.sessions) {
      const tr = document.createElement("tr");
      const tdId = document.createElement("td");
      tdId.className = "tabular";
      tdId.textContent = s.id.slice(0, 12);
      const tdIp = document.createElement("td");
      tdIp.className = "tabular";
      tdIp.textContent = s.ipAddress || "Unknown";
      const tdExp = document.createElement("td");
      tdExp.className = "tabular";
      tdExp.textContent = new Date(s.expiresAt).toLocaleString();
      const tdSt = document.createElement("td");
      const pill = document.createElement("span");
      pill.className = s.revokedAt ? "flow-status-muted" : "flow-status-active";
      pill.textContent = s.revokedAt ? "Revoked" : "Active";
      tdSt.appendChild(pill);
      const tdAct = document.createElement("td");
      if (!s.revokedAt) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-sm btn-danger";
        btn.textContent = "Revoke";
        btn.addEventListener("click", async () => {
          try {
            await apiJson("/api/v1/security/sessions/" + s.id, { method: "DELETE" });
            showSuccess("Session revoked.");
            await loadSecurityData();
          } catch (err) {
            showError(err instanceof Error ? err.message : "Failed to revoke session.");
          }
        });
        tdAct.appendChild(btn);
      } else {
        tdAct.textContent = "Revoked";
      }
      tr.append(tdId, tdIp, tdExp, tdSt, tdAct);
      sessBody.appendChild(tr);
    }
  }

  const auditBody = document.getElementById("audit-tbody");
  const auditCount = document.getElementById("audit-count-label");
  if (auditCount) auditCount.textContent = state.auditEvents.length + " recent";
  if (auditBody) {
    auditBody.replaceChildren();
    for (const ev of state.auditEvents) {
      const tr = document.createElement("tr");
      const tdEv = document.createElement("td");
      const c = document.createElement("span");
      c.className = "flow-chip";
      c.textContent = ev.eventType;
      tdEv.appendChild(c);
      const tdAct = document.createElement("td");
      tdAct.textContent = ev.actorType;
      const tdIp = document.createElement("td");
      tdIp.className = "tabular";
      tdIp.textContent = ev.ipAddress || "-";
      const tdTm = document.createElement("td");
      tdTm.className = "tabular";
      tdTm.textContent = new Date(ev.createdAt).toLocaleString();
      tr.append(tdEv, tdAct, tdIp, tdTm);
      auditBody.appendChild(tr);
    }
  }
}

function applyRowFilter() {
  const input = document.getElementById("row-filter");
  const q = input ? input.value.trim().toLowerCase() : "";
  for (const id of ["devices-tbody", "notifications-tbody", "inbox-tbody", "packages-tbody"]) {
    const body = document.getElementById(id);
    if (!body) continue;
    for (const row of body.querySelectorAll("tr[data-search]")) {
      row.classList.toggle("hidden", q !== "" && !row.getAttribute("data-search").includes(q));
    }
  }
}

document.getElementById("row-filter")?.addEventListener("input", applyRowFilter);

async function markNotificationRead(id) {
  try {
    await apiJson("/api/v1/notifications/" + id + "/read", { method: "PATCH" });
    await loadOverviewData();
  } catch (err) {
    showError(err instanceof Error ? err.message : "Failed to update notification.");
  }
}

async function loadOverviewData() {
  const [sessionsData, pcData, xccData, pkgData, notifData] = await Promise.all([
    apiJson("/api/v1/security/sessions"),
    apiJson("/api/v1/pc/status"),
    apiJson("/api/v1/xcc/nodes"),
    apiJson("/api/v1/packages?limit=50"),
    apiJson("/api/v1/notifications?limit=40")
  ]);
  state.sessions = sessionsData.sessions || [];
  state.pcHosts = pcData.hosts || [];
  state.xccNodes = xccData.nodes || [];
  state.packages = pkgData.packages || [];
  state.notifications = notifData.notifications || [];
  renderOverviewView();
  renderNotificationsTable(state.notifications);
}

async function loadInboxData() {
  const params = new URLSearchParams();
  params.set("limit", "40");
  if (state.inboxCategory) params.set("category", state.inboxCategory);
  if (state.inboxUnreadOnly) params.set("unreadOnly", "true");
  const [accData, thData] = await Promise.all([
    apiJson("/api/v1/mail/accounts"),
    apiJson("/api/v1/mail/threads?" + params.toString())
  ]);
  state.accounts = accData.accounts || [];
  state.threads = thData.threads || [];
  renderInboxView();
}

async function loadPackagesData() {
  const params = new URLSearchParams();
  params.set("limit", "50");
  if (state.pkgShowArchived) params.set("archived", "true");
  const pkgData = await apiJson("/api/v1/packages?" + params.toString());
  state.packages = pkgData.packages || [];
  renderPackagesView();
}

async function loadPcData() {
  const pcData = await apiJson("/api/v1/pc/status");
  state.pcHosts = pcData.hosts || [];
  if (!state.selectedPcHostId && state.pcHosts.length > 0) {
    state.selectedPcHostId = state.pcHosts[0].id;
  }
  if (state.selectedPcHostId) {
    const [analytics, snap] = await Promise.all([
      apiJson("/api/v1/pc/analytics?hostId=" + encodeURIComponent(state.selectedPcHostId) + "&range=" + state.pcRange),
      apiJson("/api/v1/pc/processes?hostId=" + encodeURIComponent(state.selectedPcHostId)).catch(() => null)
    ]);
    state.pcAnalytics = analytics;
    state.pcSnapshot = snap;
  } else {
    state.pcAnalytics = null;
    state.pcSnapshot = null;
  }
  renderPcView();
}

async function loadXccData() {
  const xccData = await apiJson("/api/v1/xcc/nodes");
  state.xccNodes = xccData.nodes || [];
  if (!state.selectedXccNodeId && state.xccNodes.length > 0) {
    state.selectedXccNodeId = state.xccNodes[0].id;
  }
  if (state.selectedXccNodeId) {
    state.xccAnalytics = await apiJson(
      "/api/v1/xcc/nodes/" + encodeURIComponent(state.selectedXccNodeId) + "/metrics?range=" + state.xccRange
    ).catch(() => null);
  } else {
    state.xccAnalytics = null;
  }
  renderXccNodes();
}

async function loadSecurityData() {
  const [devData, sessData, auditData] = await Promise.all([
    apiJson("/api/v1/security/devices"),
    apiJson("/api/v1/security/sessions"),
    apiJson("/api/v1/security/audit?limit=40")
  ]);
  state.devices = devData.devices || [];
  state.sessions = sessData.sessions || [];
  state.auditEvents = auditData.events || [];
  renderSecurityView();
}

async function refreshActiveView() {
  try {
    if (activeView === "overview" || activeView === "notifications") {
      await loadOverviewData();
    } else if (activeView === "inbox") {
      await loadInboxData();
    } else if (activeView === "packages") {
      await loadPackagesData();
    } else if (activeView === "pc") {
      await loadPcData();
    } else if (activeView === "xcc") {
      await loadXccData();
    } else if (activeView === "security") {
      await Promise.all([loadSecurityData(), loadTwoFactor()]);
    } else if (activeView === "jarvis") {
      await loadJarvisData();
    } else if (activeView === "calendar") {
      await loadCalendarData();
    } else if (activeView === "desktop") {
      await loadDesktopData();
    }
  } catch (err) {
    if (err && err.status !== 401) {
      showError(err instanceof Error ? err.message : "Failed to load console view.");
    }
  }
}

function setActiveView(viewName) {
  activeView = viewName;
  clearAlerts();
  const titleEl = document.getElementById("console-title");
  if (titleEl) titleEl.textContent = VIEW_TITLES[viewName] || "Command Console";

  for (const btn of document.querySelectorAll("#rail-app-nav button[data-view]")) {
    const isCurrent = btn.getAttribute("data-view") === viewName;
    if (isCurrent) {
      btn.setAttribute("aria-current", "page");
    } else {
      btn.removeAttribute("aria-current");
    }
  }

  for (const panel of document.querySelectorAll(".console-view")) {
    panel.classList.toggle("hidden", panel.id !== "view-" + viewName);
  }
  void refreshActiveView();
}

// name and picture set in the desktop app's Profile settings; the picture is fetched only when its version moves
var profileAvatarVersion = null;
async function syncProfile() {
  try {
    const profile = await apiJson("/api/v1/profile");
    const avatar = document.getElementById("user-avatar");
    if (!avatar) return;
    avatar.setAttribute("aria-label", "Signed in as " + profile.displayName);
    if (profile.avatarUpdatedAt === profileAvatarVersion && avatar.querySelector("img")) return;
    profileAvatarVersion = profile.avatarUpdatedAt;
    avatar.textContent = (profile.displayName || profile.username || "XT").slice(0, 2).toUpperCase();
    if (!profile.avatarUpdatedAt) return;
    const picture = await apiJson("/api/v1/profile/avatar");
    if (["image/png", "image/jpeg", "image/webp"].indexOf(picture.mime) < 0) return;
    const img = document.createElement("img");
    img.alt = "";
    img.src = "data:" + picture.mime + ";base64," + picture.data;
    avatar.textContent = "";
    avatar.appendChild(img);
  } catch {
    // the initials stay; the profile is decoration here
  }
}

async function renderAuthenticatedSession(session) {
  document.body.classList.remove("is-signed-out");
  authCard?.classList.add("hidden");
  sessionPanel?.classList.remove("hidden");
  document.getElementById("rail-public-nav")?.classList.add("hidden");
  document.getElementById("rail-app-nav")?.classList.remove("hidden");
  document.getElementById("topbar-search-wrap")?.classList.remove("hidden");
  document.getElementById("bell-link")?.classList.remove("hidden");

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

  void syncProfile();
  void connectWebSocket();
  const requestedView = new URLSearchParams(window.location.search).get("view");
  setActiveView(requestedView && document.getElementById("view-" + requestedView) ? requestedView : activeView);
  consumeMailOAuthResult();
}

for (const btn of document.querySelectorAll("#rail-app-nav button[data-view]")) {
  btn.addEventListener("click", () => {
    const view = btn.getAttribute("data-view");
    if (view) setActiveView(view);
  });
}

document.getElementById("overview-open-notifs")?.addEventListener("click", () => setActiveView("notifications"));
document.getElementById("bell-link")?.addEventListener("click", () => setActiveView("notifications"));

for (const btn of document.querySelectorAll("button[data-oauth]")) {
  btn.addEventListener("click", async () => {
    const provider = btn.getAttribute("data-oauth");
    clearAlerts();
    btn.setAttribute("aria-busy", "true");
    btn.disabled = true;
    try {
      const res = await apiJson("/api/v1/mail/accounts/oauth/" + provider + "/start", { method: "POST" });
      window.location.assign(res.authorizationUrl);
    } catch (err) {
      btn.removeAttribute("aria-busy");
      btn.disabled = false;
      showError(err instanceof Error ? err.message : "Could not start the sign-in.");
    }
  });
}

// back from Google or Microsoft: say what happened, open the inbox, and tidy the address bar
function consumeMailOAuthResult() {
  const params = new URLSearchParams(window.location.search);
  const outcome = params.get("mail");
  if (!outcome) return;
  const name = params.get("provider") === "outlook" ? "Outlook" : "Gmail";
  if (outcome === "connected") {
    showSuccess(name + " connected" + (params.get("email") ? ": " + params.get("email") : "") + ". The first sync is running.");
    const id = params.get("account");
    if (id) void apiJson("/api/v1/mail/accounts/" + id + "/sync", { method: "POST" }).then(() => loadInboxData()).catch(() => {});
  } else {
    const reasons = {
      cancelled: "Sign-in was cancelled, so nothing changed.",
      expired: "That sign-in link expired. Press Connect " + name + " again.",
      exchange: name + " refused the sign-in. Check the client ID and secret on the VPS, then try again.",
      provider: name + " returned an error. Try Connect " + name + " again."
    };
    showError(reasons[params.get("reason")] || reasons.provider);
  }
  history.replaceState(null, "", window.location.pathname);
}

document.getElementById("toggle-imap-form-btn")?.addEventListener("click", () => {
  document.getElementById("form-connect-imap")?.classList.toggle("hidden");
});

document.getElementById("form-connect-imap")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlerts();
  try {
    await apiJson("/api/v1/mail/accounts/imap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        emailAddress: document.getElementById("imap-email")?.value?.trim() || "",
        displayName: document.getElementById("imap-name")?.value?.trim() || "",
        host: document.getElementById("imap-host")?.value?.trim() || "",
        port: Number(document.getElementById("imap-port")?.value || "993"),
        secure: true,
        username: document.getElementById("imap-user")?.value?.trim() || "",
        password: document.getElementById("imap-pass")?.value || ""
      })
    });
    document.getElementById("form-connect-imap")?.classList.add("hidden");
    showSuccess("IMAP mailbox saved.");
    await loadInboxData();
  } catch (err) {
    showError(err instanceof Error ? err.message : "Failed to save IMAP account.");
  }
});

for (const btn of document.querySelectorAll("#inbox-cat-filters button[data-cat]")) {
  btn.addEventListener("click", () => {
    state.inboxCategory = btn.getAttribute("data-cat") || "";
    for (const sibling of document.querySelectorAll("#inbox-cat-filters button[data-cat]")) {
      sibling.classList.toggle("is-active", sibling === btn);
    }
    void loadInboxData();
  });
}

document.getElementById("inbox-unread-btn")?.addEventListener("click", (e) => {
  state.inboxUnreadOnly = !state.inboxUnreadOnly;
  e.currentTarget.classList.toggle("is-active", state.inboxUnreadOnly);
  void loadInboxData();
});

document.getElementById("toggle-pkg-form-btn")?.addEventListener("click", () => {
  document.getElementById("form-create-pkg")?.classList.toggle("hidden");
});

document.getElementById("pkg-archived-btn")?.addEventListener("click", (e) => {
  state.pkgShowArchived = !state.pkgShowArchived;
  e.currentTarget.classList.toggle("is-active", state.pkgShowArchived);
  void loadPackagesData();
});

document.getElementById("form-create-pkg")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlerts();
  const trackingNumber = document.getElementById("pkg-tracking")?.value?.trim() || "";
  const carrierCode = document.getElementById("pkg-carrier")?.value || "";
  const customLabel = document.getElementById("pkg-label")?.value?.trim() || "";
  if (!trackingNumber) {
    showError("Enter a tracking number.");
    return;
  }
  const body = { trackingNumber };
  if (carrierCode) body.carrierCode = carrierCode;
  if (customLabel) body.customLabel = customLabel;

  try {
    await apiJson("/api/v1/packages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    document.getElementById("form-create-pkg")?.classList.add("hidden");
    showSuccess("Package added.");
    await loadPackagesData();
  } catch (err) {
    showError(err instanceof Error ? err.message : "Failed to add package.");
  }
});

document.getElementById("pc-pair-btn")?.addEventListener("click", async () => {
  clearAlerts();
  try {
    const res = await apiJson("/api/v1/devices/pair/init", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Windows 11 Workstation", platform: "windows_agent" })
    });
    renderPairingResult("pc-pair-code", "pc-pair-cli", "pc-pair-output", res, "Windows 11 Workstation");
  } catch (err) {
    showError(err instanceof Error ? err.message : "Failed to generate pairing code.");
  }
});

for (const btn of document.querySelectorAll("#pc-range-pills button[data-range]")) {
  btn.addEventListener("click", () => {
    state.pcRange = btn.getAttribute("data-range") || "1h";
    for (const s of document.querySelectorAll("#pc-range-pills button[data-range]")) {
      s.classList.toggle("is-active", s === btn);
    }
    void loadPcData();
  });
}

document.getElementById("xcc-pair-btn")?.addEventListener("click", async () => {
  clearAlerts();
  try {
    const res = await apiJson("/api/v1/devices/pair/init", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "XCC-Node", platform: "xcc_agent" })
    });
    renderPairingResult("xcc-pair-code", "xcc-pair-cli", "xcc-pair-output", res, "XCC-Node");
  } catch (err) {
    showError(err instanceof Error ? err.message : "Failed to generate XCC pairing code.");
  }
});

document.getElementById("xcc-node-select")?.addEventListener("change", (e) => {
  state.selectedXccNodeId = e.target.value;
  void loadXccData();
});

for (const btn of document.querySelectorAll("#xcc-range-pills button[data-range]")) {
  btn.addEventListener("click", () => {
    state.xccRange = btn.getAttribute("data-range") || "1h";
    for (const s of document.querySelectorAll("#xcc-range-pills button[data-range]")) {
      s.classList.toggle("is-active", s === btn);
    }
    void loadXccData();
  });
}

document.getElementById("notif-unread-btn")?.addEventListener("click", (e) => {
  state.notifUnreadOnly = !state.notifUnreadOnly;
  e.currentTarget.classList.toggle("is-active", state.notifUnreadOnly);
  renderNotificationsTable(state.notifications);
});

document.getElementById("notif-mark-all-btn")?.addEventListener("click", async () => {
  clearAlerts();
  try {
    const res = await apiJson("/api/v1/notifications/read-all", { method: "POST" });
    showSuccess("Marked " + (res.markedCount || 0) + " notifications read.");
    await loadOverviewData();
  } catch (err) {
    showError(err instanceof Error ? err.message : "Failed to mark notifications read.");
  }
});

document.getElementById("form-pair-device")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlerts();
  const name = document.getElementById("pair-name")?.value?.trim() || "New Device";
  const platform = document.getElementById("pair-platform")?.value || "windows_agent";
  try {
    const res = await apiJson("/api/v1/devices/pair/init", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, platform })
    });
    renderPairingResult("security-pair-code", "security-pair-cli", "security-pair-output", res, name);
  } catch (err) {
    showError(err instanceof Error ? err.message : "Failed to create pairing code.");
  }
});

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
  submitBtn?.setAttribute("aria-busy", "true");
  try {
    const result = await rawFetchJson("/api/v1/auth/login", {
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
    submitBtn?.removeAttribute("aria-busy");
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
  submitBtn?.setAttribute("aria-busy", "true");
  try {
    const result = await rawFetchJson("/api/v1/auth/2fa/verify", {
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
    submitBtn?.removeAttribute("aria-busy");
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
  submitBtn?.setAttribute("aria-busy", "true");
  try {
    const created = await rawFetchJson("/api/v1/auth/bootstrap", {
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
    submitBtn?.removeAttribute("aria-busy");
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
  void refreshActiveView();
});

document.getElementById("signout-btn")?.addEventListener("click", async () => {
  disconnectWebSocket();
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
  document.getElementById("rail-app-nav")?.classList.add("hidden");
  document.getElementById("rail-public-nav")?.classList.remove("hidden");
  document.getElementById("topbar-search-wrap")?.classList.add("hidden");
  document.getElementById("ws-status-pill")?.classList.add("hidden");
  document.getElementById("bell-link")?.classList.add("hidden");
  sessionPanel?.classList.add("hidden");
  authCard?.classList.remove("hidden");
  document.body.classList.add("is-signed-out");
  switchTab("signin");
  showSuccess("Signed out.");
});

void loadTopbarStatus();
const existingSession = getStoredSession();
if (existingSession && existingSession.accessToken) {
  void renderAuthenticatedSession(existingSession);
}
`;
