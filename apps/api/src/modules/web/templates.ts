export function renderLandingPage(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Nexus | Personal Command Center</title>
  <meta name="description" content="Private self-hosted command center for accounts, deliveries, workstation telemetry, and XCC infrastructure.">
  <meta name="theme-color" content="#05060A">
  <link rel="stylesheet" href="/assets/nexus.css">
</head>
<body class="landing-body">
  <a class="skip-link" href="#main">Skip to main content</a>

  <div class="landing-frame">
  <header class="landing-header">
    <div class="landing-brand-group">
      <a class="landing-wordmark" href="/">Nexus</a>
      <nav class="landing-pill-nav" aria-label="Primary">
        <a class="pill-nav-link" href="/" aria-current="page">Overview</a>
        <a class="pill-nav-link" href="/status">Status</a>
        <a class="pill-nav-link" href="/login">Console</a>
      </nav>
    </div>
    <a class="pill-action-link" href="/login">
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="5.5" r="2.6" stroke="currentColor" stroke-width="1.4"/><path d="M2.8 13.5C3.4 11 5.4 9.8 8 9.8S12.6 11 13.2 13.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
      Sign in
    </a>
  </header>

  <main id="main" class="landing-main">
    <p class="landing-caption">Nexus Control Plane</p>
    <h1 class="landing-hero-title">
      Personal command center
      <span class="landing-hero-emphasis">Built for <strong>XTor and XCC</strong></span>
    </h1>

    <section class="command-launcher" aria-live="polite" aria-label="Live service summary and workspace entry">
      <div class="launcher-readout">
        <div id="landing-status-badge" class="launcher-status-text state-not_monitored">
          <span class="status-dot" aria-hidden="true"></span>
          <span id="landing-status-text">Checking verified backend health...</span>
        </div>
        <span id="landing-status-meta" class="launcher-timestamp tabular">Source: /api/v1/status/public</span>
      </div>
      <div class="launcher-footer-row">
        <div class="launcher-chips">
          <a class="launcher-chip" href="/status"><svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2 8.5H4.8L6.6 4.5L9.4 11.5L11.2 8.5H14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>&nbsp;System Status</a>
          <a class="launcher-chip" href="/api/v1/openapi.json"><svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M5 4L2 8L5 12M11 4L14 8L11 12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>&nbsp;OpenAPI Spec</a>
        </div>
        <a class="launcher-go-btn" href="/login" aria-label="Open Nexus Console">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M3 8H13M9 4L13 8L9 12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </a>
      </div>
    </section>

    <section class="module-strip" aria-label="Nexus modules">
      <a class="module-tile" href="/status">
        <h2 class="module-tile-title">Unified Inbox across Gmail, Outlook and IMAP</h2>
        <span class="module-tile-meta state-operational">
          <span class="status-dot" aria-hidden="true"></span>
          <span>Live module</span>
        </span>
      </a>
      <a class="module-tile" href="/status">
        <h2 class="module-tile-title">Free-first Package Tracking and Amazon parsing</h2>
        <span class="module-tile-meta state-operational">
          <span class="status-dot" aria-hidden="true"></span>
          <span>Live module</span>
        </span>
      </a>
      <a class="module-tile" href="/status">
        <h2 class="module-tile-title">Windows PC Telemetry and TimescaleDB rollups</h2>
        <span class="module-tile-meta state-operational">
          <span class="status-dot" aria-hidden="true"></span>
          <span>Live module</span>
        </span>
      </a>
      <a class="module-tile" href="/status">
        <h2 class="module-tile-title">XCC Fleet Nodes and systemd service checks</h2>
        <span class="module-tile-meta state-operational">
          <span class="status-dot" aria-hidden="true"></span>
          <span>Live module</span>
        </span>
      </a>
      <a class="module-tile" href="/login">
        <h2 class="module-tile-title">Qwen Assistant via OpenRouter streaming</h2>
        <span class="module-tile-meta state-not_monitored">
          <span class="status-dot" aria-hidden="true"></span>
          <span>Phase 8 next</span>
        </span>
      </a>
    </section>
  </main>

  <footer class="landing-footer">
    <span>Nexus on XCC</span>
    <a href="/status">Public Status</a>
    <a href="/login">Account Login</a>
    <a href="/api/v1/health">Health JSON</a>
  </footer>
  </div>

  <script type="module" src="/assets/landing.js"></script>
</body>
</html>`;
}

export function renderStatusPage(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>System Status | Nexus</title>
  <meta name="description" content="Live verified service health and measured uptime for Nexus API, database, Redis, background workers, and modules.">
  <meta name="theme-color" content="#07080A">
  <link rel="stylesheet" href="/assets/nexus.css">
</head>
<body class="fleet-body">
  <a class="skip-link" href="#main">Skip to main content</a>

  <div class="fleet-frame">
    <header class="fleet-topbar">
      <div class="fleet-topbar-left">
        <span class="traffic-dots" aria-hidden="true">
          <span class="traffic-dot traffic-red"></span>
          <span class="traffic-dot traffic-amber"></span>
          <span class="traffic-dot traffic-green"></span>
        </span>
        <span class="fleet-topbar-title">Status Dashboard</span>
      </div>
      <nav class="fleet-topbar-nav" aria-label="Primary">
        <a class="fleet-nav-link" href="/">Overview</a>
        <a class="fleet-nav-link" href="/status" aria-current="page">System Status</a>
        <a class="fleet-nav-link" href="/login">Console</a>
        <button id="status-refresh-btn" type="button" class="btn">Refresh now</button>
      </nav>
    </header>

    <main id="main" class="fleet-content">
      <div id="status-error" class="error-banner hidden" role="alert">
        <span id="status-error-text">Unable to load live status data.</span>
        <button id="status-retry-btn" type="button" class="btn">Retry check</button>
      </div>

      <section id="overall-banner" class="fleet-hero-card" aria-live="polite">
        <div>
          <p class="fleet-eyebrow">NEXUS DASHBOARD</p>
          <h1 class="fleet-h1">Quick health view for every service</h1>
          <p class="fleet-subtitle">
            Review API, database, Redis, workers, email, packages, PC, and XCC health at a glance. Live cards refresh every 30 seconds.
          </p>
          <p class="fleet-meta"><span id="overall-label">Checking verified health...</span><span id="overall-timestamp"></span></p>
        </div>
        <span id="overall-pill" class="fleet-state-badge">Checking</span>
      </section>

      <section class="fleet-kpi-grid" aria-label="Service counts summary">
        <article class="fleet-kpi-card">
          <div class="fleet-kpi-label">Components</div>
          <div id="kpi-total" class="fleet-kpi-value tabular">-</div>
          <div class="fleet-kpi-caption">Monitored Nexus surfaces</div>
        </article>
        <article class="fleet-kpi-card kpi-healthy">
          <div class="fleet-kpi-label">Operational</div>
          <div id="kpi-healthy" class="fleet-kpi-value tabular">-</div>
          <div class="fleet-kpi-caption">Verified healthy live checks</div>
        </article>
        <article class="fleet-kpi-card kpi-warning">
          <div class="fleet-kpi-label">Attention</div>
          <div id="kpi-attention" class="fleet-kpi-value tabular">-</div>
          <div class="fleet-kpi-caption">Degraded or outage signals</div>
        </article>
        <article class="fleet-kpi-card">
          <div class="fleet-kpi-label">Not Monitored</div>
          <div id="kpi-unmonitored" class="fleet-kpi-value tabular">-</div>
          <div class="fleet-kpi-caption">Awaiting paired agents or accounts</div>
        </article>
      </section>

      <section id="component-grid" class="fleet-cards-grid" aria-label="Component telemetry cards">
        <div class="incident-panel">
          <div class="empty-state">Checking Nexus API, database, Redis, workers, and modules...</div>
        </div>
      </section>

      <section class="incident-panel" aria-labelledby="active-incidents-heading">
        <div class="incident-panel-head">
          <h2 id="active-incidents-heading" class="incident-panel-title">Active incidents and scheduled maintenance</h2>
        </div>
        <div id="active-incidents-container" class="empty-state">Loading active incident status...</div>
      </section>

      <section class="incident-panel" aria-labelledby="incident-history-heading">
        <div class="incident-panel-head">
          <h2 id="incident-history-heading" class="incident-panel-title">Incident history</h2>
        </div>
        <div id="incident-history-container" class="empty-state">Loading incident history...</div>
      </section>

      <noscript>
        <p class="fleet-subtitle">
          JavaScript is disabled. Raw verified status JSON is available at
          <a href="/api/v1/status/public">/api/v1/status/public</a>.
        </p>
      </noscript>
    </main>
  </div>

  <script type="module" src="/assets/status.js"></script>
</body>
</html>`;
}

export function renderLoginPage(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Console & Sign In | Nexus</title>
  <meta name="description" content="Sign in to the Nexus control plane console to view sessions, paired devices, and XCC server telemetry.">
  <meta name="theme-color" content="#050608">
  <link rel="stylesheet" href="/assets/nexus.css">
</head>
<body class="console-body">
  <a class="skip-link" href="#main">Skip to main content</a>

  <div class="console-layout">
    <aside class="console-rail" aria-label="Workspace navigation">
      <div>
        <a class="rail-brand" href="/">
          <span class="rail-logo-tile" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path d="M3 12V4L13 12V4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
          <span>Nexus</span>
        </a>

        <nav class="rail-nav" aria-label="Primary">
          <a class="rail-item" href="/">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M2.5 7.5L8 2.5L13.5 7.5V13.5H9.5V9.5H6.5V13.5H2.5V7.5Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
            </svg>
            <span>Overview</span>
          </a>
          <a class="rail-item" href="/status">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M2 8.5H4.8L6.6 4.5L9.4 11.5L11.2 8.5H14" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            <span>System Status</span>
          </a>
          <a class="rail-item" href="/login" aria-current="page">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="2.5" y="3" width="11" height="10" rx="2" stroke="currentColor" stroke-width="1.4" />
              <path d="M5.5 6.5L7.5 8L5.5 9.5M9 9.5H11" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            <span>Console</span>
          </a>
          <a class="rail-item" href="/api/v1/openapi.json">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M5 4L2 8L5 12M11 4L14 8L11 12M9 3L7 13" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            <span>API Spec</span>
          </a>
        </nav>
      </div>

      <div class="rail-footer-card">
        <h2 class="rail-footer-title">Central VPS Status</h2>
        <p id="rail-status-sub" class="rail-footer-sub">Verifying live backend state...</p>
        <a class="rail-footer-link" href="/status">Open Status Board</a>
      </div>
    </aside>

    <div class="console-main-wrap">
      <header class="console-topbar">
        <div class="topbar-left">
          <div id="topbar-status" class="topbar-status-pill state-not_monitored">
            <span class="status-dot" aria-hidden="true"></span>
            <span id="topbar-status-text">Checking system health...</span>
          </div>
          <label id="topbar-search-wrap" class="topbar-search hidden">
            <span class="sr-only">Filter devices and notifications</span>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="7" cy="7" r="4.5" stroke="currentColor" stroke-width="1.4"/><path d="M10.5 10.5L14 14" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
            <input id="row-filter" type="search" placeholder="Search devices, notifications..." autocomplete="off">
          </label>
        </div>
        <div class="topbar-right">
          <a id="bell-link" class="topbar-bell hidden" href="#notifications-title" aria-label="Jump to notifications">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 11V7.5A4 4 0 0 1 12 7.5V11L13 12.5H3L4 11Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M6.5 14H9.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
            <span id="bell-badge" class="bell-badge hidden">0</span>
          </a>
          <span id="user-avatar" class="topbar-avatar" aria-label="Account initials">NX</span>
        </div>
      </header>

      <main id="main" class="console-main">
        <div id="auth-card" class="auth-card-flow">
          <div class="tab-row" role="tablist" aria-label="Authentication mode">
            <button id="tab-signin" class="tab-btn" type="button" role="tab" aria-selected="true" aria-controls="form-signin">Sign in</button>
            <button id="tab-bootstrap" class="tab-btn" type="button" role="tab" aria-selected="false" aria-controls="form-bootstrap">First-time setup</button>
          </div>

          <div id="auth-error" class="error-banner hidden" role="alert">
            <span id="auth-error-text"></span>
          </div>

          <div id="auth-success" class="success-banner hidden" role="status">
            <span id="auth-success-text"></span>
          </div>

          <form id="form-signin" class="form-body" novalidate>
            <h1 class="console-h1">Sign in</h1>
            <div class="field-group">
              <label class="field-label" for="signin-username">Username</label>
              <input id="signin-username" class="field-input" name="username" type="text" autocomplete="username" required>
            </div>
            <div class="field-group">
              <label class="field-label" for="signin-password">Password</label>
              <input id="signin-password" class="field-input" name="password" type="password" autocomplete="current-password" required>
            </div>
            <div class="field-group">
              <label class="field-label" for="signin-device">Device label</label>
              <input id="signin-device" class="field-input" name="deviceName" type="text" value="Nexus Web Console" maxlength="100">
            </div>
            <button id="signin-submit" class="btn btn-white" type="submit">Sign in</button>
          </form>

          <form id="form-totp" class="form-body hidden" novalidate>
            <h1 class="console-h1">Two-factor check</h1>
            <p class="field-help">Enter your 6-digit authenticator code to complete sign in.</p>
            <div class="field-group">
              <label class="field-label" for="totp-code">Authenticator code</label>
              <input id="totp-code" class="field-input" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="12" required>
            </div>
            <div class="launcher-chips">
              <button id="totp-submit" class="btn btn-white" type="submit">Verify and sign in</button>
              <button id="totp-cancel" class="btn" type="button">Back</button>
            </div>
          </form>

          <form id="form-bootstrap" class="form-body hidden" novalidate>
            <h1 class="console-h1">Owner setup</h1>
            <p class="field-help">Initialize the single owner account if this VPS has no users yet.</p>
            <div class="field-group">
              <label class="field-label" for="boot-username">Owner username</label>
              <input id="boot-username" class="field-input" name="username" type="text" autocomplete="username" required>
            </div>
            <div class="field-group">
              <label class="field-label" for="boot-display">Display name</label>
              <input id="boot-display" class="field-input" name="displayName" type="text" value="XTor" required>
            </div>
            <div class="field-group">
              <label class="field-label" for="boot-password">Password (minimum 12 characters)</label>
              <input id="boot-password" class="field-input" name="password" type="password" autocomplete="new-password" minlength="12" required>
            </div>
            <button id="boot-submit" class="btn btn-white" type="submit">Initialize owner account</button>
            <div id="boot-totp-container" class="hidden">
              <p class="field-help">Save this TOTP URI in your authenticator app before continuing:</p>
              <div id="boot-totp-uri" class="totp-box hidden"></div>
              <div class="launcher-chips">
                <button id="boot-totp-toggle" class="btn" type="button">Show TOTP setup URI</button>
                <button id="boot-goto-signin" class="btn btn-white" type="button">Continue to Sign in</button>
              </div>
            </div>
          </form>
        </div>

        <section id="session-panel" class="hidden" aria-live="polite" aria-labelledby="console-title">
          <div class="console-heading-row">
            <div>
              <h1 id="console-title" class="console-h1">Command Console</h1>
              <p id="session-user-line" class="field-help"></p>
            </div>
            <div class="launcher-chips">
              <button id="console-refresh-btn" class="btn" type="button">Refresh data</button>
              <button id="signout-btn" class="btn" type="button">Sign out</button>
            </div>
          </div>

          <section class="flow-kpi-grid" aria-label="Account summary metrics">
            <article class="flow-kpi-card">
              <span class="flow-circle-icon flow-circle-emerald" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M4 12L12 4M6 4H12V10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
              <div>
                <div class="flow-kpi-label">Active Sessions</div>
                <div id="stat-sessions" class="flow-kpi-value kpi-green tabular">-</div>
              </div>
            </article>
            <article class="flow-kpi-card">
              <span class="flow-circle-icon flow-circle-blue" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 16 16" fill="none"><rect x="4" y="2.5" width="8" height="11" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M7 11.5H9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></span>
              <div>
                <div class="flow-kpi-label">Registered Devices</div>
                <div id="stat-devices" class="flow-kpi-value kpi-blue tabular">-</div>
              </div>
            </article>
            <article class="flow-kpi-card">
              <span class="flow-circle-icon flow-circle-violet" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 16 16" fill="none"><rect x="2.5" y="3" width="11" height="4" rx="1.2" stroke="currentColor" stroke-width="1.5"/><rect x="2.5" y="9" width="11" height="4" rx="1.2" stroke="currentColor" stroke-width="1.5"/></svg></span>
              <div>
                <div class="flow-kpi-label">Monitored Nodes</div>
                <div id="stat-nodes" class="flow-kpi-value kpi-violet tabular">-</div>
              </div>
            </article>
          </section>

          <section class="flow-table-card" aria-labelledby="devices-table-title">
            <div class="flow-table-header">
              <h2 id="devices-table-title" class="flow-table-title">Registered Devices</h2>
              <span id="devices-count-label" class="field-help tabular"></span>
            </div>
            <div class="table-scroll">
              <table class="flow-table">
                <thead>
                  <tr>
                    <th scope="col">Device</th>
                    <th scope="col">Platform</th>
                    <th scope="col">Scopes</th>
                    <th scope="col">Last Seen</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody id="devices-tbody">
                  <tr><td colspan="5">Loading devices...</td></tr>
                </tbody>
              </table>
            </div>
          </section>

          <section id="notifications" class="flow-table-card" aria-labelledby="notifications-title">
            <div class="flow-table-header">
              <h2 id="notifications-title" class="flow-table-title">Recent Notifications</h2>
              <span id="notifications-count-label" class="field-help tabular"></span>
            </div>
            <div class="table-scroll">
              <table class="flow-table">
                <thead>
                  <tr>
                    <th scope="col">Alert</th>
                    <th scope="col">Category</th>
                    <th scope="col">Priority</th>
                    <th scope="col">Time</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody id="notifications-tbody">
                  <tr><td colspan="5">Loading notifications...</td></tr>
                </tbody>
              </table>
            </div>
          </section>

          <section class="flow-table-card" aria-labelledby="xcc-panel-title">
            <div class="flow-table-header">
              <h2 id="xcc-panel-title" class="flow-table-title">XCC Server Fleet</h2>
              <span id="xcc-count-label" class="field-help tabular"></span>
            </div>
            <div id="xcc-nodes-container" class="empty-state">Loading XCC infrastructure nodes...</div>
          </section>
        </section>
      </main>
    </div>
  </div>

  <script type="module" src="/assets/login.js"></script>
</body>
</html>`;
}
