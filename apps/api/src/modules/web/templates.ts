function renderShell(options: {
  title: string;
  description: string;
  activeRoute: "home" | "status" | "login";
  scriptSrc: string;
  mainHtml: string;
}): string {
  const { title, description, activeRoute, scriptSrc, mainHtml } = options;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <meta name="description" content="${description}">
  <meta name="theme-color" content="#0B0C0E">
  <link rel="stylesheet" href="/assets/nexus.css">
</head>
<body>
  <a class="skip-link" href="#main">Skip to main content</a>
  <header class="site-header">
    <div class="header-inner">
      <a class="brand-link" href="/">
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <rect x="1.5" y="1.5" width="17" height="17" rx="4" stroke="#8E96A4" stroke-width="1.5" />
          <path d="M6 14V6L14 14V6" stroke="#C4B5FD" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <span>Nexus</span>
        <span class="brand-sub">Command Center</span>
      </a>
      <nav class="primary-nav" aria-label="Primary">
        <a class="nav-link" href="/"${activeRoute === "home" ? ' aria-current="page"' : ""}>Overview</a>
        <a class="nav-link" href="/status"${activeRoute === "status" ? ' aria-current="page"' : ""}>System status</a>
        <a class="nav-link nav-cta" href="/login"${activeRoute === "login" ? ' aria-current="page"' : ""}>Sign in</a>
      </nav>
    </div>
  </header>

  <main id="main" class="page-main">
    ${mainHtml}
  </main>

  <footer class="site-footer">
    <div class="footer-inner">
      <span>Nexus private self-hosted control plane for XTor and XCC</span>
      <div class="footer-links">
        <a href="/status">Public status</a>
        <a href="/login">Account login</a>
        <a href="/api/v1/health">Health JSON</a>
      </div>
    </div>
  </footer>

  <script type="module" src="${scriptSrc}"></script>
</body>
</html>`;
}

export function renderLandingPage(): string {
  const mainHtml = `
    <section class="intro-block" aria-labelledby="landing-heading">
      <h1 id="landing-heading" class="page-title">Nexus personal command center</h1>
      <p class="page-lead">
        Private central backend hosted on XCC connecting synced mailboxes, package deliveries,
        Windows workstation hardware telemetry, and alerts across desktop and iOS.
      </p>
      <div class="action-row">
        <a class="btn btn-primary" href="/login">Sign in to Nexus</a>
        <a class="btn" href="/status">View system status</a>
      </div>
    </section>

    <section class="status-strip" aria-live="polite" aria-label="Current system status">
      <div id="landing-status-badge" class="status-summary-inline state-not_monitored">
        <span class="status-dot" aria-hidden="true"></span>
        <span id="landing-status-text">Checking live service status...</span>
      </div>
      <div class="action-row">
        <span id="landing-status-meta" class="status-meta">Source: /api/v1/status/public</span>
        <a href="/status">Full status ledger</a>
      </div>
    </section>

    <div class="ledger-columns">
      <section class="panel" aria-labelledby="active-modules-heading">
        <div class="panel-header">
          <h2 id="active-modules-heading" class="panel-title">Running on this server</h2>
          <span class="panel-subtitle">Phases 1 to 6</span>
        </div>
        <ul class="ledger-list">
          <li class="ledger-row">
            <div>
              <h3 class="ledger-name">Authentication and Security Center</h3>
              <p class="ledger-desc">Argon2id credentials, TOTP 2FA, rotating refresh families, device pairing, and audit log.</p>
            </div>
            <span class="tag-muted">API live</span>
          </li>
          <li class="ledger-row">
            <div>
              <h3 class="ledger-name">Unified Inbox</h3>
              <p class="ledger-desc">Background Gmail, Microsoft Graph, and IMAP sync with HTML sanitization and cross-account search.</p>
            </div>
            <span class="tag-muted">API live</span>
          </li>
          <li class="ledger-row">
            <div>
              <h3 class="ledger-name">Package Tracking</h3>
              <p class="ledger-desc">Email tracking extraction and free carrier API polling across USPS, UPS, FedEx, DHL, and Amazon orders.</p>
            </div>
            <span class="tag-muted">API live</span>
          </li>
          <li class="ledger-row">
            <div>
              <h3 class="ledger-name">Windows PC Telemetry and Historical Analytics</h3>
              <p class="ledger-desc">CPU, GPU, thermals, RAM, disk, network, and process history backed by TimescaleDB continuous aggregates.</p>
            </div>
            <span class="tag-muted">API live</span>
          </li>
          <li class="ledger-row">
            <div>
              <h3 class="ledger-name">Notification Pipeline</h3>
              <p class="ledger-desc">Realtime WebSocket delivery paired with quiet-hours rules, ntfy, and Web Push channels.</p>
            </div>
            <span class="tag-muted">API live</span>
          </li>
        </ul>
      </section>

      <section class="panel" aria-labelledby="planned-modules-heading">
        <div class="panel-header">
          <h2 id="planned-modules-heading" class="panel-title">Upcoming modules</h2>
          <span class="panel-subtitle">Phases 7 to 11</span>
        </div>
        <ul class="ledger-list">
          <li class="ledger-row">
            <div>
              <h3 class="ledger-name">XCC Infrastructure Monitoring</h3>
              <p class="ledger-desc">Amazon K2 Linux server node metrics, service checks, and remote fleet health.</p>
            </div>
            <span class="tag-muted">Phase 7</span>
          </li>
          <li class="ledger-row">
            <div>
              <h3 class="ledger-name">Qwen AI Assistant</h3>
              <p class="ledger-desc">Streaming personal assistant via OpenRouter with private tool access across synced modules.</p>
            </div>
            <span class="tag-muted">Phase 8</span>
          </li>
          <li class="ledger-row">
            <div>
              <h3 class="ledger-name">iOS and Windows Desktop Apps</h3>
              <p class="ledger-desc">Native SwiftUI app for iPhone 17 Pro Max and Tauri desktop interface.</p>
            </div>
            <span class="tag-muted">Phases 9 to 10</span>
          </li>
        </ul>
      </section>
    </div>`;

  return renderShell({
    title: "Nexus | Personal Command Center",
    description: "Private self-hosted command center for accounts, deliveries, workstation telemetry, and infrastructure.",
    activeRoute: "home",
    scriptSrc: "/assets/landing.js",
    mainHtml
  });
}

export function renderStatusPage(): string {
  const mainHtml = `
    <section class="intro-block" aria-labelledby="status-heading">
      <h1 id="status-heading" class="page-title">Nexus system status</h1>
      <p class="page-lead">
        Live operational status and recorded uptime derived strictly from automated backend and worker health probes.
      </p>
    </section>

    <div id="status-error" class="error-banner hidden" role="alert">
      <span id="status-error-text">Unable to load live status data.</span>
      <button id="status-retry-btn" type="button" class="btn">Retry check</button>
    </div>

    <section id="overall-banner" class="overall-banner state-not_monitored" aria-live="polite">
      <div>
        <h2 class="overall-title">
          <span class="status-dot" aria-hidden="true"></span>
          <span id="overall-label">Loading verified health state...</span>
        </h2>
        <p id="overall-timestamp" class="panel-subtitle">Auto-refreshes every 30 seconds</p>
      </div>
      <div class="action-row">
        <button id="status-refresh-btn" type="button" class="btn">Refresh now</button>
      </div>
    </section>

    <div class="section-stack">
      <section class="panel" aria-labelledby="components-heading">
        <div class="panel-header">
          <h2 id="components-heading" class="panel-title">Components</h2>
          <span class="panel-subtitle">Unimplemented modules are labeled honestly until active</span>
        </div>
        <ul id="component-list" class="component-list">
          <li class="empty-state">Checking Nexus API, database, Redis, background workers, and module monitors...</li>
        </ul>
      </section>

      <section class="panel" aria-labelledby="active-incidents-heading">
        <div class="panel-header">
          <h2 id="active-incidents-heading" class="panel-title">Active incidents and scheduled maintenance</h2>
          <span class="panel-subtitle">Live notices</span>
        </div>
        <div id="active-incidents-container" class="empty-state">Loading active incident status...</div>
      </section>

      <section class="panel" aria-labelledby="incident-history-heading">
        <div class="panel-header">
          <h2 id="incident-history-heading" class="panel-title">Incident history</h2>
          <span class="panel-subtitle">Resolved records</span>
        </div>
        <div id="incident-history-container" class="empty-state">Loading incident history...</div>
      </section>
    </div>

    <noscript>
      <p class="page-lead">
        JavaScript is disabled. Raw verified status JSON is available at
        <a href="/api/v1/status/public">/api/v1/status/public</a>.
      </p>
    </noscript>`;

  return renderShell({
    title: "System Status | Nexus",
    description: "Live verified service status, component health checks, and incident history for Nexus.",
    activeRoute: "status",
    scriptSrc: "/assets/status.js",
    mainHtml
  });
}

export function renderLoginPage(): string {
  const mainHtml = `
    <div class="auth-shell">
      <section class="intro-block" aria-labelledby="login-heading">
        <h1 id="login-heading" class="page-title">Sign in to Nexus</h1>
        <p class="page-lead">
          Authenticate with your owner credentials and 2FA code to access your private command center session.
        </p>
      </section>

      <section id="auth-card" class="panel section-stack" aria-label="Authentication form">
        <div class="tab-row" role="tablist" aria-label="Authentication mode">
          <button id="tab-signin" class="tab-btn" type="button" role="tab" aria-selected="true" aria-controls="panel-signin">Sign in</button>
          <button id="tab-bootstrap" class="tab-btn" type="button" role="tab" aria-selected="false" aria-controls="panel-bootstrap">First-time setup</button>
        </div>

        <div id="auth-error" class="error-banner hidden" role="alert">
          <span id="auth-error-text"></span>
        </div>

        <div id="auth-success" class="success-banner hidden" role="status">
          <span id="auth-success-text"></span>
        </div>

        <form id="form-signin" class="form-body" novalidate>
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
          <button id="signin-submit" class="btn btn-primary" type="submit">Sign in</button>
        </form>

        <form id="form-totp" class="form-body hidden" novalidate>
          <p class="panel-subtitle">Two-factor authentication is enabled. Enter your 6-digit authenticator code.</p>
          <div class="field-group">
            <label class="field-label" for="totp-code">Authenticator code</label>
            <input id="totp-code" class="field-input" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="12" required>
          </div>
          <div class="action-row">
            <button id="totp-submit" class="btn btn-primary" type="submit">Verify and sign in</button>
            <button id="totp-cancel" class="btn" type="button">Back</button>
          </div>
        </form>

        <form id="form-bootstrap" class="form-body hidden" novalidate>
          <p class="panel-subtitle">Create the single owner account if this VPS has not been initialized yet.</p>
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
          <button id="boot-submit" class="btn btn-primary" type="submit">Initialize owner account</button>
          <div id="boot-totp-container" class="hidden">
            <p class="field-help">Save this TOTP URI in your authenticator app before leaving this screen:</p>
            <div id="boot-totp-uri" class="totp-box hidden"></div>
            <div class="action-row">
              <button id="boot-totp-toggle" class="btn" type="button">Show TOTP setup URI</button>
              <button id="boot-goto-signin" class="btn btn-primary" type="button">Continue to Sign in</button>
            </div>
          </div>
        </form>
      </section>

      <section id="session-panel" class="panel section-stack hidden" aria-live="polite" aria-labelledby="session-heading">
        <div class="panel-header">
          <div>
            <h2 id="session-heading" class="panel-title">Authenticated session</h2>
            <p id="session-user-line" class="panel-subtitle"></p>
          </div>
          <button id="signout-btn" class="btn" type="button">Sign out</button>
        </div>
        <div class="form-body">
          <div class="session-grid">
            <div class="stat-tile">
              <div class="stat-label">Active sessions</div>
              <div id="stat-sessions" class="stat-value">-</div>
            </div>
            <div class="stat-tile">
              <div class="stat-label">Registered devices</div>
              <div id="stat-devices" class="stat-value">-</div>
            </div>
            <div class="stat-tile">
              <div class="stat-label">PC agents</div>
              <div id="stat-hosts" class="stat-value">-</div>
            </div>
          </div>
          <p class="field-help">
            API documentation is served at <a href="/api/v1/openapi.json">/api/v1/openapi.json</a> and live system health at <a href="/status">/status</a>.
          </p>
        </div>
      </section>
    </div>`;

  return renderShell({
    title: "Sign in | Nexus",
    description: "Authenticate to your private Nexus control plane session.",
    activeRoute: "login",
    scriptSrc: "/assets/login.js",
    mainHtml
  });
}
