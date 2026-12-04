export function renderLandingPage(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Nexus | Personal Command Center</title>
  <meta name="description" content="Private self-hosted command center for accounts, deliveries, workstation telemetry, and XCC infrastructure.">
  <meta name="theme-color" content="#09070B">
  <link rel="preload" href="/assets/fonts/libre-caslon-display-latin.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="/assets/fonts/inter-latin.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="icon" href="/favicon.ico?v=3" sizes="32x32">
  <link rel="icon" href="/favicon.svg?v=3" type="image/svg+xml">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="manifest" href="/manifest.webmanifest">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black">
  <meta name="apple-mobile-web-app-title" content="Nexus">
  <link rel="stylesheet" href="/assets/nexus.css">
  <noscript><link rel="stylesheet" href="/assets/landing-noscript.css"></noscript>
</head>
<body class="lx lx-loading">
  <div class="lx-loader" role="status" aria-live="polite">
    <svg class="lx-n" viewBox="171 382 1706 1284" aria-hidden="true">
      <defs>
        <linearGradient id="lx-n-grad" gradientUnits="userSpaceOnUse" x1="254" y1="465" x2="1370" y2="1583"><stop offset="0" stop-color="#8F7BFE"/><stop offset="1" stop-color="#E8A9C4"/></linearGradient>
        <clipPath id="lx-n-stems"><rect x="171" y="382" width="366" height="1284" rx="183"/><rect x="1087" y="382" width="366" height="1284" rx="183"/></clipPath>
        <filter id="lx-n-blur" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="46"/></filter>
      </defs>
      <rect class="lx-n-stem lx-n-l" x="171" y="382" width="366" height="1284" rx="183"/>
      <rect class="lx-n-stem lx-n-r" x="1087" y="382" width="366" height="1284" rx="183"/>
      <g clip-path="url(#lx-n-stems)"><line class="lx-n-fold" x1="354" y1="565" x2="1270" y2="1483" stroke-width="366" stroke-linecap="round" filter="url(#lx-n-blur)"/></g>
      <line class="lx-n-diag" pathLength="1" x1="354" y1="565" x2="1270" y2="1483" stroke="url(#lx-n-grad)" stroke-width="366" stroke-linecap="round"/>
      <circle class="lx-n-dot" cx="1663" cy="1509" r="155"/>
    </svg>
    <div class="lx-track" aria-hidden="true"><span></span></div>
    <span class="sr-only">Loading Nexus</span>
  </div>

  <svg class="sr-only" aria-hidden="true" focusable="false"><defs><linearGradient id="nx-brand" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8F7BFE"/><stop offset="1" stop-color="#E8A9C4"/></linearGradient></defs></svg>
  <a class="skip-link" href="#main">Skip to main content</a>

  <header class="lx-top" id="top">
    <a class="lx-brand" href="/"><img class="lx-word" src="/assets/brand/nexus-wordmark.png" alt="Nexus" width="111" height="28"></a>
    <nav class="lx-nav" aria-label="Primary">
      <a href="/" aria-current="page">Overview</a>
      <a href="/status">Status</a>
      <a href="/dashboard">Console</a>
    </nav>
    <a class="lx-pill" href="/login">Sign in</a>
  </header>

  <main id="main" class="lx-main" aria-busy="true">
    <section class="lx-hero" aria-labelledby="hero-h">
      <svg class="lx-doodle lx-arrow" viewBox="0 0 150 110" aria-hidden="true">
        <path pathLength="1" d="M6 24c9-5 21-9 37-10 22-2 41 3 55 15 9 8 14 17 16 27 2 9 1 19-2 31"/>
        <path class="lx-thin" pathLength="1" d="M9 20c13-6 30-9 47-8 19 1 35 7 46 18 8 9 13 20 13 32 0 8-1 15-4 24"/>
        <path pathLength="1" d="M97 74c4 6 9 13 14 20 1 1 2 1 3 0 5-6 11-12 17-17"/>
        <path class="lx-thin" pathLength="1" d="M100 71c3 7 8 15 12 21m2 1c4-5 10-10 15-14"/>
      </svg>
      <svg class="lx-doodle lx-tick" viewBox="0 0 120 100" aria-hidden="true">
        <path pathLength="1" d="M8 54c6 3 12 8 17 13 5 5 10 11 14 18 3-6 8-14 14-23 14-21 32-41 56-58"/>
        <path class="lx-thin" pathLength="1" d="M13 58c8 5 16 12 22 21 2 3 3 5 4 7m3-4c6-10 14-22 24-34 12-14 25-26 40-36"/>
      </svg>

      <h1 id="hero-h"><span class="lx-w">Everything,</span> <span class="lx-w">in</span> <span class="lx-w lx-ringed">one place<svg class="lx-ring" viewBox="0 0 200 110" preserveAspectRatio="none" aria-hidden="true"><path pathLength="1" d="M170 22C140 6 70 4 34 20 6 33 2 64 26 84c30 24 112 26 150 2 26-17 22-52-6-66-20-10-48-12-70-11"/></svg></span>.</h1>
      <p class="lx-sub">Nexus is XTor's private command center. Email, packages, the Windows PC, XCC servers, notifications and the Qwen assistant, run from one VPS.</p>
      <div class="lx-actions">
        <a class="lx-pill" href="/login">Open console</a>
        <a class="lx-link" href="/status">System status</a>
      </div>

      <section class="lx-panel" id="now" aria-labelledby="now-h">
        <div class="lx-panel-head">
          <div>
            <h2 id="now-h">Right now</h2>
            <p class="lx-note" id="now-note" aria-live="polite">Checking /api/v1/status/public</p>
          </div>
          <span class="lx-chip is-off" id="now-chip">Checking</span>
        </div>
        <ul class="lx-list" id="now-list">
          <li class="lx-row is-loading"><span class="lx-state" aria-hidden="true"></span><span class="lx-name">Checking services</span><span class="lx-meta"></span></li>
          <li class="lx-row is-loading"><span class="lx-state" aria-hidden="true"></span><span class="lx-name">Checking services</span><span class="lx-meta"></span></li>
          <li class="lx-row is-loading"><span class="lx-state" aria-hidden="true"></span><span class="lx-name">Checking services</span><span class="lx-meta"></span></li>
        </ul>
        <a class="lx-panel-foot" href="/status">Open the status page</a>
      </section>
    </section>

    <section class="lx-how" id="modules" aria-labelledby="modules-h">
      <h2 id="modules-h">What it keeps track of.</h2>
      <ol class="lx-steps" id="steps">
        <li><h3>Unified inbox</h3><p>Gmail, Outlook and IMAP accounts read as one inbox.</p></li>
        <li><h3>Packages</h3><p>Deliveries and Amazon orders parsed from email and tracked free-first.</p></li>
        <li><h3>PC telemetry</h3><p>The Windows 11 agent reports hardware health into TimescaleDB rollups.</p></li>
        <li><h3>XCC fleet</h3><p>Server nodes and systemd services on XCC, checked around the clock.</p></li>
        <li><h3>Notifications</h3><p>One feed for alerts from every module.</p></li>
        <li><h3>Qwen assistant</h3><p>Questions across your data through OpenRouter. Arrives in phase 8.</p></li>
      </ol>
    </section>

    <section class="lx-close" aria-labelledby="close-h">
      <h2 id="close-h">Less checking. More <span class="lx-ringed">done<svg class="lx-ring" viewBox="0 0 200 110" preserveAspectRatio="none" aria-hidden="true"><path pathLength="1" d="M170 22C140 6 70 4 34 20 6 33 2 64 26 84c30 24 112 26 150 2 26-17 22-52-6-66-20-10-48-12-70-11"/></svg></span>.</h2>
      <div class="lx-actions">
        <a class="lx-pill" href="/login">Open console</a>
      </div>
    </section>
  </main>

  <footer class="lx-foot">
    <span>Nexus on XCC</span>
    <nav aria-label="Footer">
      <a href="/status">Public status</a>
      <a href="/login">Account login</a>
      <a href="/api/v1/health">Health JSON</a>
    </nav>
  </footer>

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
  <meta name="theme-color" content="#09070B">
  <link rel="icon" href="/favicon.ico?v=3" sizes="32x32">
  <link rel="icon" href="/favicon.svg?v=3" type="image/svg+xml">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="manifest" href="/manifest.webmanifest">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black">
  <meta name="apple-mobile-web-app-title" content="Nexus">
  <link rel="stylesheet" href="/assets/nexus.css">
</head>
<body class="fleet-body">
  <svg class="sr-only" aria-hidden="true" focusable="false"><defs><linearGradient id="nx-brand" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8F7BFE"/><stop offset="1" stop-color="#E8A9C4"/></linearGradient></defs></svg>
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
  <meta name="theme-color" content="#09070B">
  <link rel="icon" href="/favicon.ico?v=3" sizes="32x32">
  <link rel="icon" href="/favicon.svg?v=3" type="image/svg+xml">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="manifest" href="/manifest.webmanifest">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black">
  <meta name="apple-mobile-web-app-title" content="Nexus">
  <link rel="stylesheet" href="/assets/nexus.css">
</head>
<body class="console-body is-signed-out">
  <svg class="sr-only" aria-hidden="true" focusable="false"><defs><linearGradient id="nx-brand" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8F7BFE"/><stop offset="1" stop-color="#E8A9C4"/></linearGradient></defs></svg>
  <a class="skip-link" href="#main">Skip to main content</a>

  <div class="console-layout">
    <aside class="console-rail" aria-label="Workspace navigation">
      <div>
        <a class="rail-brand" href="/">
          <img class="lx-word" src="/assets/brand/nexus-wordmark.png" alt="Nexus" width="111" height="28">
        </a>

        <nav id="rail-public-nav" class="rail-nav" aria-label="Public navigation">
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
          <a class="rail-item" href="/dashboard" aria-current="page">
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

        <nav id="rail-app-nav" class="rail-nav hidden" aria-label="Workspace sections">
          <p class="rail-section-label">Workspace</p>
          <button class="rail-item" type="button" data-view="overview" aria-current="page">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" stroke="currentColor" stroke-width="1.4"/><rect x="9" y="2.5" width="4.5" height="4.5" rx="1" stroke="currentColor" stroke-width="1.4"/><rect x="2.5" y="9" width="4.5" height="4.5" rx="1" stroke="currentColor" stroke-width="1.4"/><rect x="9" y="9" width="4.5" height="4.5" rx="1" stroke="currentColor" stroke-width="1.4"/></svg>
            <span>Overview</span>
          </button>
          <button class="rail-item" type="button" data-view="inbox">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2" y="3.5" width="12" height="9" rx="1.5" stroke="currentColor" stroke-width="1.4"/><path d="M2.5 4.5L8 8.5L13.5 4.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
            <span>Inbox</span>
          </button>
          <button class="rail-item" type="button" data-view="packages">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 2L13.5 5V11L8 14L2.5 11V5L8 2Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M2.5 5L8 8L13.5 5M8 8V14" stroke="currentColor" stroke-width="1.4"/></svg>
            <span>Packages</span>
          </button>

          <button class="rail-item" type="button" data-view="assistant">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2.5 4A1.5 1.5 0 0 1 4 2.5H12A1.5 1.5 0 0 1 13.5 4V9.5A1.5 1.5 0 0 1 12 11H7L4 13.5V11H4A1.5 1.5 0 0 1 2.5 9.5V4Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>
            <span>Assistant</span>
          </button>

          <p class="rail-section-label">Infrastructure</p>
          <button class="rail-item" type="button" data-view="pc">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2" y="3" width="12" height="8.5" rx="1.5" stroke="currentColor" stroke-width="1.4"/><path d="M5.5 13.5H10.5M8 11.5V13.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
            <span>PC Monitor</span>
          </button>
          <button class="rail-item" type="button" data-view="xcc">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2.5" y="2.5" width="11" height="4.5" rx="1.2" stroke="currentColor" stroke-width="1.4"/><rect x="2.5" y="9" width="11" height="4.5" rx="1.2" stroke="currentColor" stroke-width="1.4"/></svg>
            <span>XCC Fleet</span>
          </button>

          <p class="rail-section-label">System</p>
          <button class="rail-item" type="button" data-view="notifications">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 11V7.5A4 4 0 0 1 12 7.5V11L13 12.5H3L4 11Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M6.5 14H9.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
            <span>Notifications</span>
            <span id="rail-notif-badge" class="rail-badge hidden">0</span>
          </button>
          <button class="rail-item" type="button" data-view="security">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 2L13 4V7.8C13 11 10.8 13.3 8 14C5.2 13.3 3 11 3 7.8V4L8 2Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>
            <span>Security &amp; Devices</span>
          </button>

          <p class="rail-section-label">Links</p>
          <a class="rail-item" href="/status">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2 8.5H4.8L6.6 4.5L9.4 11.5L11.2 8.5H14" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" /></svg>
            <span>Public Status</span>
          </a>
          <a class="rail-item" href="/">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2.5 7.5L8 2.5L13.5 7.5V13.5H9.5V9.5H6.5V13.5H2.5V7.5Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" /></svg>
            <span>Overview Page</span>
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
          <div id="ws-status-pill" class="ws-live-pill state-not_monitored hidden">
            <span class="status-dot" aria-hidden="true"></span>
            <span id="ws-status-text">Offline</span>
          </div>
          <label id="topbar-search-wrap" class="topbar-search hidden">
            <span class="sr-only">Filter active view rows</span>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="7" cy="7" r="4.5" stroke="currentColor" stroke-width="1.4"/><path d="M10.5 10.5L14 14" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
            <input id="row-filter" type="search" placeholder="Filter devices, threads, packages, alerts..." autocomplete="off">
          </label>
        </div>
        <div class="topbar-right">
          <button id="bell-link" class="topbar-bell hidden" type="button" aria-label="Open notifications">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 11V7.5A4 4 0 0 1 12 7.5V11L13 12.5H3L4 11Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M6.5 14H9.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
            <span id="bell-badge" class="bell-badge hidden">0</span>
          </button>
          <span id="user-avatar" class="topbar-avatar" aria-label="Account initials">NX</span>
        </div>
      </header>

      <main id="main" class="console-main">
        <div class="auth-hero">
          <a class="auth-brand" href="/"><img class="lx-word" src="/assets/brand/nexus-wordmark.png" alt="Nexus" width="111" height="28"></a>
          <p class="auth-hero-title">Welcome <span class="lx-ringed">back<svg class="lx-ring" viewBox="0 0 200 110" preserveAspectRatio="none" aria-hidden="true"><path pathLength="1" d="M170 22C140 6 70 4 34 20 6 33 2 64 26 84c30 24 112 26 150 2 26-17 22-52-6-66-20-10-48-12-70-11"/></svg></span>.</p>
          <p class="auth-hero-sub">Private console. Argon2 passwords, authenticator codes that work once, and accounts that lock after repeated failures.</p>
        </div>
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
        <a class="auth-back" href="/">Back to overview</a>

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

          <div id="console-error" class="error-banner hidden" role="alert">
            <span id="console-error-text"></span>
          </div>
          <div id="console-success" class="success-banner hidden" role="status">
            <span id="console-success-text"></span>
          </div>

          <!-- 1. OVERVIEW -->
          <div id="view-overview" class="console-view">
            <section class="flow-kpi-grid" aria-label="Account summary metrics">
              <article class="flow-kpi-card">
                <span class="flow-circle-icon flow-circle-violet" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 16 16" fill="none"><rect x="2.5" y="3" width="11" height="4" rx="1.2" stroke="currentColor" stroke-width="1.5"/><rect x="2.5" y="9" width="11" height="4" rx="1.2" stroke="currentColor" stroke-width="1.5"/></svg></span>
                <div>
                  <div class="flow-kpi-label">Monitored Nodes</div>
                  <div id="stat-nodes" class="flow-kpi-value kpi-violet tabular">-</div>
                </div>
              </article>
              <article class="flow-kpi-card">
                <span class="flow-circle-icon flow-circle-blue" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M8 2L13.5 5V11L8 14L2.5 11V5L8 2Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg></span>
                <div>
                  <div class="flow-kpi-label">Active Packages</div>
                  <div id="stat-packages" class="flow-kpi-value kpi-blue tabular">-</div>
                </div>
              </article>
              <article class="flow-kpi-card">
                <span class="flow-circle-icon flow-circle-amber" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M4 11V7.5A4 4 0 0 1 12 7.5V11L13 12.5H3L4 11Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg></span>
                <div>
                  <div class="flow-kpi-label">Unread Alerts</div>
                  <div id="stat-unread" class="flow-kpi-value kpi-amber tabular">-</div>
                </div>
              </article>
              <article class="flow-kpi-card">
                <span class="flow-circle-icon flow-circle-emerald" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M4 12L12 4M6 4H12V10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
                <div>
                  <div class="flow-kpi-label">Active Sessions</div>
                  <div id="stat-sessions" class="flow-kpi-value kpi-green tabular">-</div>
                </div>
              </article>
            </section>

            <section class="flow-table-card" aria-labelledby="overview-fleet-title">
              <div class="flow-table-header">
                <h2 id="overview-fleet-title" class="flow-table-title">Windows PC &amp; XCC Fleet</h2>
                <span id="overview-fleet-count" class="field-help tabular"></span>
              </div>
              <div id="overview-fleet-container" class="empty-state">Loading telemetry nodes...</div>
            </section>

            <section class="flow-table-card" aria-labelledby="overview-alerts-title">
              <div class="flow-table-header">
                <h2 id="overview-alerts-title" class="flow-table-title">Recent Alerts</h2>
                <button id="overview-open-notifs" class="btn btn-sm" type="button">View all notifications</button>
              </div>
              <div class="table-scroll">
                <table class="flow-table">
                  <thead>
                    <tr>
                      <th scope="col">Alert</th>
                      <th scope="col">Category</th>
                      <th scope="col">Time</th>
                      <th scope="col">State</th>
                      <th scope="col">Action</th>
                    </tr>
                  </thead>
                  <tbody id="overview-notif-tbody">
                    <tr><td colspan="5">Loading recent alerts...</td></tr>
                  </tbody>
                </table>
              </div>
            </section>
          </div>

          <!-- 2. INBOX -->
          <div id="view-inbox" class="console-view hidden">
            <section class="inline-form-card">
              <div class="chart-header">
                <div>
                  <h2 class="flow-table-title">Connected Accounts</h2>
                  <p id="inbox-accounts-sub" class="field-help">Add as many Gmail, Outlook and IMAP accounts as you like. They sync into one inbox.</p>
                </div>
                <div class="mail-connect-actions">
                  <button class="btn btn-white btn-sm" type="button" data-oauth="gmail">Connect Gmail</button>
                  <button class="btn btn-white btn-sm" type="button" data-oauth="outlook">Connect Outlook</button>
                  <button id="toggle-imap-form-btn" class="btn btn-sm" type="button">Connect IMAP</button>
                </div>
              </div>
              <div id="inbox-accounts-row" class="chip-filter-row"></div>
              <form id="form-connect-imap" class="inline-form-grid hidden" novalidate>
                <div class="field-group">
                  <label class="field-label" for="imap-email">Email address</label>
                  <input id="imap-email" class="field-input" type="email" required placeholder="you@domain.com">
                </div>
                <div class="field-group">
                  <label class="field-label" for="imap-name">Label</label>
                  <input id="imap-name" class="field-input" type="text" required placeholder="Primary Mail">
                </div>
                <div class="field-group">
                  <label class="field-label" for="imap-host">IMAP host</label>
                  <input id="imap-host" class="field-input" type="text" required placeholder="imap.fastmail.com">
                </div>
                <div class="field-group">
                  <label class="field-label" for="imap-port">Port</label>
                  <input id="imap-port" class="field-input" type="number" value="993" required>
                </div>
                <div class="field-group">
                  <label class="field-label" for="imap-user">Username</label>
                  <input id="imap-user" class="field-input" type="text" required>
                </div>
                <div class="field-group">
                  <label class="field-label" for="imap-pass">App password</label>
                  <input id="imap-pass" class="field-input" type="password" required>
                </div>
                <button id="imap-submit-btn" class="btn btn-white" type="submit">Save IMAP account</button>
              </form>
            </section>

            <div class="chart-header">
              <div id="inbox-cat-filters" class="chip-filter-row" role="group" aria-label="Filter inbox by category">
                <button class="chip-filter-btn is-active" type="button" data-cat="">All</button>
                <button class="chip-filter-btn" type="button" data-cat="primary">Primary</button>
                <button class="chip-filter-btn" type="button" data-cat="delivery">Delivery</button>
                <button class="chip-filter-btn" type="button" data-cat="finance">Finance</button>
                <button class="chip-filter-btn" type="button" data-cat="infrastructure">Infrastructure</button>
                <button class="chip-filter-btn" type="button" data-cat="newsletters">Newsletters</button>
              </div>
              <button id="inbox-unread-btn" class="chip-filter-btn" type="button">Unread only</button>
            </div>

            <div class="split-layout">
              <section class="flow-table-card" aria-labelledby="inbox-threads-title">
                <div class="flow-table-header">
                  <h2 id="inbox-threads-title" class="flow-table-title">Email Threads</h2>
                  <span id="inbox-count-label" class="field-help tabular"></span>
                </div>
                <div class="table-scroll">
                  <table class="flow-table">
                    <thead>
                      <tr>
                        <th scope="col">Thread</th>
                        <th scope="col">Category</th>
                        <th scope="col">Updated</th>
                        <th scope="col">State</th>
                      </tr>
                    </thead>
                    <tbody id="inbox-tbody">
                      <tr><td colspan="4">Loading email threads...</td></tr>
                    </tbody>
                  </table>
                </div>
              </section>

              <aside id="inbox-detail" class="detail-card" aria-label="Selected email thread">
                <div class="empty-state">Select a thread to read messages and manage flags.</div>
              </aside>
            </div>
          </div>

          <!-- 3. PACKAGES -->
          <div id="view-packages" class="console-view hidden">
            <section class="inline-form-card">
              <div class="chart-header">
                <div>
                  <h2 class="flow-table-title">Package Tracking</h2>
                  <p class="field-help">Supports USPS, UPS, FedEx, DHL, and email-parsed Amazon TBA parcels.</p>
                </div>
                <div class="action-row">
                  <button id="pkg-archived-btn" class="chip-filter-btn" type="button">Show archived</button>
                  <button id="toggle-pkg-form-btn" class="btn btn-white btn-sm" type="button">+ Track Package</button>
                </div>
              </div>
              <form id="form-create-pkg" class="inline-form-grid hidden" novalidate>
                <div class="field-group">
                  <label class="field-label" for="pkg-tracking">Tracking number</label>
                  <input id="pkg-tracking" class="field-input" type="text" required placeholder="1Z999AA10123456784">
                </div>
                <div class="field-group">
                  <label class="field-label" for="pkg-carrier">Carrier (optional)</label>
                  <select id="pkg-carrier" class="field-input">
                    <option value="">Auto-detect</option>
                    <option value="usps">USPS</option>
                    <option value="ups">UPS</option>
                    <option value="fedex">FedEx</option>
                    <option value="dhl">DHL</option>
                    <option value="amazon_logistics">Amazon Logistics</option>
                    <option value="other">Other</option>
                  </select>
                </div>
                <div class="field-group">
                  <label class="field-label" for="pkg-label">Custom label</label>
                  <input id="pkg-label" class="field-input" type="text" placeholder="GPU waterblock">
                </div>
                <button id="pkg-submit-btn" class="btn btn-white" type="submit">Add parcel</button>
              </form>
            </section>

            <div class="split-layout">
              <section class="flow-table-card" aria-labelledby="pkg-list-title">
                <div class="flow-table-header">
                  <h2 id="pkg-list-title" class="flow-table-title">Shipments</h2>
                  <span id="pkg-count-label" class="field-help tabular"></span>
                </div>
                <div class="table-scroll">
                  <table class="flow-table">
                    <thead>
                      <tr>
                        <th scope="col">Parcel</th>
                        <th scope="col">Carrier &amp; Source</th>
                        <th scope="col">Status</th>
                        <th scope="col">Action</th>
                      </tr>
                    </thead>
                    <tbody id="packages-tbody">
                      <tr><td colspan="4">Loading packages...</td></tr>
                    </tbody>
                  </table>
                </div>
              </section>

              <aside id="package-detail" class="detail-card" aria-label="Selected package timeline">
                <div class="empty-state">Select a parcel to view milestone events and carrier actions.</div>
              </aside>
            </div>
          </div>

          <!-- 4. PC MONITOR -->
          <div id="view-pc" class="console-view hidden">
            <section class="inline-form-card">
              <div class="chart-header">
                <div>
                  <h2 class="flow-table-title">Windows PC Telemetry</h2>
                  <p class="field-help">Connect agents/windows-agent on your Windows 11 PC for Intel/NVIDIA live and TimescaleDB metrics.</p>
                </div>
                <button id="pc-pair-btn" class="btn btn-white btn-sm" type="button">Generate Windows Agent Pairing Code</button>
              </div>
              <div id="pc-pair-output" class="pairing-result-box hidden">
                <div class="field-help">Run this in PowerShell inside agents/windows-agent on your Windows 11 PC (expires in 5 minutes):</div>
                <div id="pc-pair-code" class="pairing-code-display"></div>
                <pre id="pc-pair-cli" class="cli-snippet"></pre>
              </div>
            </section>

            <div id="pc-hosts-container" class="empty-state">Loading Windows PC telemetry...</div>

            <section id="pc-chart-card" class="chart-card hidden">
              <div class="chart-header">
                <div>
                  <h2 class="flow-table-title">Historical Telemetry (Gap-Aware TimescaleDB)</h2>
                  <p id="pc-analytics-summary" class="field-help tabular"></p>
                </div>
                <div class="action-row">
                  <div class="chart-legend">
                    <span class="legend-item"><span class="legend-swatch swatch-green"></span>CPU %</span>
                    <span class="legend-item"><span class="legend-swatch swatch-violet"></span>GPU %</span>
                    <span class="legend-item"><span class="legend-swatch swatch-blue"></span>RAM %</span>
                  </div>
                  <div id="pc-range-pills" class="range-pills" role="group" aria-label="PC analytics time range">
                    <button class="range-pill" type="button" data-range="15m">15m</button>
                    <button class="range-pill is-active" type="button" data-range="1h">1h</button>
                    <button class="range-pill" type="button" data-range="6h">6h</button>
                    <button class="range-pill" type="button" data-range="24h">24h</button>
                    <button class="range-pill" type="button" data-range="7d">7d</button>
                    <button class="range-pill" type="button" data-range="30d">30d</button>
                  </div>
                </div>
              </div>
              <canvas id="pc-chart-canvas" class="telemetry-canvas" width="920" height="220"></canvas>
            </section>

            <div class="split-layout">
              <section class="flow-table-card" aria-labelledby="pc-proc-title">
                <div class="flow-table-header">
                  <h2 id="pc-proc-title" class="flow-table-title">Live Processes</h2>
                  <span id="pc-proc-updated" class="field-help tabular"></span>
                </div>
                <div class="table-scroll">
                  <table class="flow-table">
                    <thead>
                      <tr>
                        <th scope="col">Process</th>
                        <th scope="col">PID</th>
                        <th scope="col">CPU</th>
                        <th scope="col">RAM</th>
                      </tr>
                    </thead>
                    <tbody id="pc-processes-tbody">
                      <tr><td colspan="4">No live process snapshot yet.</td></tr>
                    </tbody>
                  </table>
                </div>
              </section>

              <section class="flow-table-card" aria-labelledby="pc-disk-title">
                <div class="flow-table-header">
                  <h2 id="pc-disk-title" class="flow-table-title">Storage Health</h2>
                </div>
                <div id="pc-disks-container" class="empty-state">No disk health snapshot yet.</div>
              </section>
            </div>
          </div>

          <!-- 5. XCC FLEET -->
          <div id="view-xcc" class="console-view hidden">
            <section class="inline-form-card">
              <div class="chart-header">
                <div>
                  <h2 class="flow-table-title">XCC Infrastructure Fleet</h2>
                  <p class="field-help">Amazon K2 Ubuntu server nodes streaming CPU, RAM, swap, disk, load, and systemd states.</p>
                </div>
                <button id="xcc-pair-btn" class="btn btn-white btn-sm" type="button">Generate XCC Node Pairing Code</button>
              </div>
              <div id="xcc-pair-output" class="pairing-result-box hidden">
                <div class="field-help">Run this on your Ubuntu server node with nexus-xcc-agent (expires in 5 minutes):</div>
                <div id="xcc-pair-code" class="pairing-code-display"></div>
                <pre id="xcc-pair-cli" class="cli-snippet"></pre>
              </div>
            </section>

            <section class="flow-table-card" aria-labelledby="xcc-panel-title">
              <div class="flow-table-header">
                <h2 id="xcc-panel-title" class="flow-table-title">Server Nodes</h2>
                <span id="xcc-count-label" class="field-help tabular"></span>
              </div>
              <div id="xcc-nodes-container" class="empty-state">Loading XCC infrastructure nodes...</div>
            </section>

            <section id="xcc-chart-card" class="chart-card hidden">
              <div class="chart-header">
                <div class="action-row">
                  <h2 class="flow-table-title">Node History</h2>
                  <select id="xcc-node-select" class="field-input"></select>
                </div>
                <div class="action-row">
                  <div class="chart-legend">
                    <span class="legend-item"><span class="legend-swatch swatch-green"></span>CPU %</span>
                    <span class="legend-item"><span class="legend-swatch swatch-blue"></span>RAM %</span>
                  </div>
                  <div id="xcc-range-pills" class="range-pills" role="group" aria-label="XCC analytics time range">
                    <button class="range-pill" type="button" data-range="15m">15m</button>
                    <button class="range-pill is-active" type="button" data-range="1h">1h</button>
                    <button class="range-pill" type="button" data-range="6h">6h</button>
                    <button class="range-pill" type="button" data-range="24h">24h</button>
                    <button class="range-pill" type="button" data-range="7d">7d</button>
                    <button class="range-pill" type="button" data-range="30d">30d</button>
                  </div>
                </div>
              </div>
              <canvas id="xcc-chart-canvas" class="telemetry-canvas" width="920" height="220"></canvas>
            </section>
          </div>

          <!-- 6. NOTIFICATIONS -->
          <div id="view-assistant" class="console-view hidden">
            <section class="flow-table-card chat-card" aria-labelledby="assistant-title">
              <div class="flow-table-header">
                <div>
                  <h2 id="assistant-title" class="flow-table-title">Assistant</h2>
                  <span class="field-help">Ask about your mail, packages, PC or servers. It can mark mail read, star, archive and track packages. It cannot send or delete anything.</span>
                </div>
                <button id="chat-clear-btn" class="btn btn-sm" type="button">New chat</button>
              </div>
              <div id="chat-log" class="chat-log" role="log" aria-live="polite">
                <div class="chat-suggest" id="chat-suggest">
                  <button class="chip-filter-btn" type="button" data-prompt="Brief me: what needs my attention right now?">Brief me</button>
                  <button class="chip-filter-btn" type="button" data-prompt="Summarize my unread email, most important first.">Summarize unread mail</button>
                  <button class="chip-filter-btn" type="button" data-prompt="Where are my packages and when do they arrive?">Where are my packages?</button>
                  <button class="chip-filter-btn" type="button" data-prompt="How is my PC doing? Anything using too much CPU or running hot?">How is my PC?</button>
                  <button class="chip-filter-btn" type="button" data-prompt="Are all my servers healthy?">Are my servers OK?</button>
                </div>
              </div>
              <form id="chat-form" class="chat-form">
                <label for="chat-input" class="sr-only">Message</label>
                <textarea id="chat-input" rows="2" maxlength="4000" placeholder="Ask Nexus, e.g. archive every promotion from this week" required></textarea>
                <button id="chat-send-btn" class="btn btn-white" type="submit">Send</button>
              </form>
            </section>
          </div>

          <div id="view-notifications" class="console-view hidden">
            <section id="notifications" class="flow-table-card" aria-labelledby="notifications-title">
              <div class="flow-table-header">
                <div>
                  <h2 id="notifications-title" class="flow-table-title">Notifications</h2>
                  <span id="notifications-count-label" class="field-help tabular"></span>
                </div>
                <div class="action-row">
                  <button id="notif-unread-btn" class="chip-filter-btn" type="button">Unread only</button>
                  <button id="notif-mark-all-btn" class="btn btn-sm" type="button">Mark all read</button>
                </div>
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
                      <th scope="col">Action</th>
                    </tr>
                  </thead>
                  <tbody id="notifications-tbody">
                    <tr><td colspan="6">Loading notifications...</td></tr>
                  </tbody>
                </table>
              </div>
            </section>
          </div>

          <!-- 7. SECURITY & DEVICES -->
          <div id="view-security" class="console-view hidden">
            <section class="inline-form-card">
              <h2 class="flow-table-title">Pair New Device or Agent</h2>
              <form id="form-pair-device" class="inline-form-grid" novalidate>
                <div class="field-group">
                  <label class="field-label" for="pair-name">Device name</label>
                  <input id="pair-name" class="field-input" type="text" required placeholder="Workstation PC">
                </div>
                <div class="field-group">
                  <label class="field-label" for="pair-platform">Platform</label>
                  <select id="pair-platform" class="field-input">
                    <option value="windows_agent">Windows PC Agent (ingest:pc)</option>
                    <option value="xcc_agent">XCC Ubuntu Node Agent (ingest:xcc)</option>
                    <option value="windows_desktop">Windows Desktop App (client:full)</option>
                    <option value="ios">iPhone 17 Pro Max App (client:full)</option>
                  </select>
                </div>
                <button id="pair-submit-btn" class="btn btn-white" type="submit">Generate pairing code</button>
              </form>
              <div id="security-pair-output" class="pairing-result-box hidden">
                <div id="security-pair-code" class="pairing-code-display"></div>
                <pre id="security-pair-cli" class="cli-snippet"></pre>
              </div>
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
                      <th scope="col">Action</th>
                    </tr>
                  </thead>
                  <tbody id="devices-tbody">
                    <tr><td colspan="6">Loading devices...</td></tr>
                  </tbody>
                </table>
              </div>
            </section>

            <section class="flow-table-card" aria-labelledby="sessions-table-title">
              <div class="flow-table-header">
                <h2 id="sessions-table-title" class="flow-table-title">Active Sessions</h2>
                <span id="sessions-count-label" class="field-help tabular"></span>
              </div>
              <div class="table-scroll">
                <table class="flow-table">
                  <thead>
                    <tr>
                      <th scope="col">Session ID</th>
                      <th scope="col">IP Address</th>
                      <th scope="col">Expires</th>
                      <th scope="col">Status</th>
                      <th scope="col">Action</th>
                    </tr>
                  </thead>
                  <tbody id="sessions-tbody">
                    <tr><td colspan="5">Loading sessions...</td></tr>
                  </tbody>
                </table>
              </div>
            </section>

            <section class="flow-table-card" aria-labelledby="audit-table-title">
              <div class="flow-table-header">
                <h2 id="audit-table-title" class="flow-table-title">Security Audit Log</h2>
                <span id="audit-count-label" class="field-help tabular"></span>
              </div>
              <div class="table-scroll">
                <table class="flow-table">
                  <thead>
                    <tr>
                      <th scope="col">Event</th>
                      <th scope="col">Actor</th>
                      <th scope="col">IP Address</th>
                      <th scope="col">Time</th>
                    </tr>
                  </thead>
                  <tbody id="audit-tbody">
                    <tr><td colspan="4">Loading audit events...</td></tr>
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </section>
      </main>
    </div>
  </div>

  <script type="module" src="/assets/login.js"></script>
</body>
</html>`;
}
