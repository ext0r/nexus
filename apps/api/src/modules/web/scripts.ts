export const LANDING_JS = `async function loadLandingStatus() {
  const badge = document.getElementById("landing-status-badge");
  const text = document.getElementById("landing-status-text");
  const meta = document.getElementById("landing-status-meta");
  if (!badge || !text || !meta) return;

  try {
    const res = await fetch("/api/v1/status/public", { cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();

    badge.className = "status-summary-inline " + mapOverallClass(data.overallStatus);
    text.textContent = "Service status: " + data.overallLabel;
    meta.textContent = "Verified at " + new Date(data.generatedAt).toLocaleTimeString();
  } catch {
    badge.className = "status-summary-inline state-degraded";
    text.textContent = "Unable to verify status right now";
    meta.textContent = "Check /status for details";
  }
}

function mapOverallClass(overall) {
  if (overall === "operational") return "state-operational";
  if (overall === "degraded_performance" || overall === "partial_outage") return "state-degraded";
  if (overall === "major_outage") return "state-outage";
  return "state-not_monitored";
}

void loadLandingStatus();
`;

export const STATUS_JS = `const STATE_LABELS = {
  operational: "Operational",
  degraded: "Degraded",
  outage: "Outage",
  not_monitored: "Not yet monitored"
};

function mapOverallBannerClass(overall) {
  if (overall === "operational") return "state-operational";
  if (overall === "degraded_performance" || overall === "partial_outage") return "state-degraded";
  if (overall === "major_outage") return "state-outage";
  return "state-not_monitored";
}

function formatUptimeText(comp) {
  if (comp.status === "not_monitored" && comp.sampleCount24h === 0) {
    return "Not yet monitored";
  }
  if (comp.sampleCount24h === 0 || comp.uptime24hPct === null) {
    return "Awaiting first recorded probe";
  }
  if (comp.sampleCount24h < 5) {
    return "Collecting baseline (" + comp.uptime24hPct.toFixed(2) + "% across " + comp.sampleCount24h + " checks)";
  }
  return "24h uptime: " + comp.uptime24hPct.toFixed(2) + "% (" + comp.sampleCount24h + " checks)";
}

function renderComponents(components) {
  const list = document.getElementById("component-list");
  if (!list) return;
  list.replaceChildren();

  for (const comp of components) {
    const li = document.createElement("li");
    li.className = "component-row";

    const left = document.createElement("div");
    const name = document.createElement("h3");
    name.className = "ledger-name";
    name.textContent = comp.name;

    const desc = document.createElement("p");
    desc.className = "ledger-desc";
    desc.textContent = comp.note || comp.description;

    left.append(name, desc);

    const right = document.createElement("div");
    right.className = "component-meta-right";

    const pill = document.createElement("span");
    pill.className = "pill state-" + comp.status;

    const dot = document.createElement("span");
    dot.className = "status-dot";
    dot.setAttribute("aria-hidden", "true");

    const label = document.createElement("span");
    label.textContent = STATE_LABELS[comp.status] || comp.status;

    pill.append(dot, label);

    const uptime = document.createElement("span");
    uptime.className = "uptime-line";
    uptime.textContent = formatUptimeText(comp);

    right.append(pill, uptime);
    li.append(left, right);
    list.append(li);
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
  const ul = document.createElement("ul");
  ul.className = "ledger-list";

  for (const item of items) {
    const li = document.createElement("li");
    li.className = "ledger-row";

    const left = document.createElement("div");
    const title = document.createElement("h3");
    title.className = "ledger-name";
    title.textContent = item.title;

    const msg = document.createElement("p");
    msg.className = "ledger-desc";
    msg.textContent = item.message;

    const meta = document.createElement("p");
    meta.className = "uptime-line";
    const started = new Date(item.startedAt).toLocaleString();
    meta.textContent = item.resolvedAt
      ? "Started " + started + " | Resolved " + new Date(item.resolvedAt).toLocaleString()
      : "Started " + started + " | Components: " + item.affectedComponents.join(", ");

    left.append(title, msg, meta);

    const badge = document.createElement("span");
    badge.className = "tag-muted";
    badge.textContent = item.status;

    li.append(left, badge);
    ul.append(li);
  }

  container.append(ul);
}

async function fetchStatus() {
  const errorBox = document.getElementById("status-error");
  const errorText = document.getElementById("status-error-text");
  const banner = document.getElementById("overall-banner");
  const label = document.getElementById("overall-label");
  const timestamp = document.getElementById("overall-timestamp");
  const refreshBtn = document.getElementById("status-refresh-btn");

  if (refreshBtn) refreshBtn.setAttribute("disabled", "true");

  try {
    const res = await fetch("/api/v1/status/public", { cache: "no-store" });
    if (!res.ok) throw new Error("Status request failed with HTTP " + res.status);
    const data = await res.json();

    if (errorBox) errorBox.classList.add("hidden");
    if (banner) banner.className = "overall-banner " + mapOverallBannerClass(data.overallStatus);
    if (label) label.textContent = data.overallLabel;
    if (timestamp) {
      timestamp.textContent =
        "Last verified " + new Date(data.generatedAt).toLocaleString() + " | Auto-refreshes every 30s";
    }

    renderComponents(data.components || []);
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
    const errMsg = data && data.error && data.error.message ? data.error.message : "Request failed (" + res.status + ")";
    const error = new Error(errMsg);
    error.status = res.status;
    throw error;
  }
  return data;
}

async function renderAuthenticatedSession(session) {
  authCard?.classList.add("hidden");
  sessionPanel?.classList.remove("hidden");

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
    const [sessionsData, devicesData, hostsData] = await Promise.all([
      fetchJson("/api/v1/security/sessions", { headers }),
      fetchJson("/api/v1/devices", { headers }),
      fetchJson("/api/v1/pc/status", { headers })
    ]);

    const statSessions = document.getElementById("stat-sessions");
    const statDevices = document.getElementById("stat-devices");
    const statHosts = document.getElementById("stat-hosts");
    if (statSessions) statSessions.textContent = String((sessionsData.sessions || []).length);
    if (statDevices) statDevices.textContent = String((devicesData.devices || []).length);
    if (statHosts) statHosts.textContent = String((hostsData.hosts || []).length);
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

document.getElementById("signout-btn")?.addEventListener("click", async () => {
  const session = getStoredSession();
  if (session && session.accessToken) {
    try {
      await fetch("/api/v1/auth/logout", {
        method: "POST",
        headers: { Authorization: "Bearer " + session.accessToken }
      });
    } catch {
      // Clear local session regardless of network outcome
    }
  }
  clearSession();
  sessionPanel?.classList.add("hidden");
  authCard?.classList.remove("hidden");
  switchTab("signin");
  showSuccess("Signed out.");
});

const existingSession = getStoredSession();
if (existingSession && existingSession.accessToken) {
  void renderAuthenticatedSession(existingSession);
}
`;
