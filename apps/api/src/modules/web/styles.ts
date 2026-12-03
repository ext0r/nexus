export const NEXUS_CSS = `:root {
  color-scheme: dark;
  --nx-bg-canvas: #05060A;
  --nx-bg-rail: #060608;
  --nx-bg-surface: #0E1014;
  --nx-bg-surface-elevated: #15181C;
  --nx-border: #1F222A;
  --nx-border-strong: #2B303C;

  --nx-text-primary: #F5F7FA;
  --nx-text-secondary: #A0A7B4;
  --nx-text-muted: #9CA3AF;

  --nx-pill-active-bg: #FFFFFF;
  --nx-pill-active-fg: #09090B;
  --nx-accent: #7C3AED;
  --nx-accent-hover: #6D28D9;
  --nx-accent-text: #A78BFA;

  --nx-dot-healthy: #22C55E;
  --nx-text-healthy: #34D399;
  --nx-bg-healthy: #0E1A14;
  --nx-border-healthy: #1B3529;

  --nx-dot-warning: #EAB308;
  --nx-text-warning: #FBBF24;
  --nx-bg-warning: #1B160D;
  --nx-border-warning: #3A2D15;

  --nx-dot-critical: #EF4444;
  --nx-text-critical: #F87171;
  --nx-bg-critical: #1D1113;
  --nx-border-critical: #421E23;

  --nx-dot-offline: #6B7280;
  --nx-text-offline: #9CA3AF;
  --nx-text-info: #60A5FA;

  --nx-radius-sm: 6px;
  --nx-radius-md: 10px;
  --nx-radius-lg: 14px;
  --nx-motion-fast: 150ms;
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

html,
body {
  margin: 0;
  padding: 0;
  min-height: 100vh;
  background: var(--nx-bg-canvas);
  color: var(--nx-text-primary);
  font-family: "Inter", "Segoe UI", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}

a {
  color: var(--nx-text-primary);
  text-decoration: none;
  cursor: pointer;
}

a:hover {
  text-decoration: underline;
}

button,
input,
select {
  font: inherit;
  color: inherit;
}

button {
  cursor: pointer;
}

:focus-visible {
  outline: 2px solid var(--nx-accent-text);
  outline-offset: 2px;
}

.skip-link {
  position: absolute;
  left: -9999px;
  top: 0;
  padding: 10px 16px;
  background: var(--nx-pill-active-bg);
  color: var(--nx-pill-active-fg);
  z-index: 100;
}

.skip-link:focus {
  left: 16px;
  top: 16px;
  border-radius: var(--nx-radius-sm);
}

.hidden {
  display: none !important;
}

.tabular {
  font-variant-numeric: tabular-nums;
}

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 44px;
  padding: 0 16px;
  border-radius: 8px;
  border: 1px solid var(--nx-border-strong);
  background: #111318;
  color: var(--nx-text-primary);
  font-size: 13px;
  font-weight: 500;
  transition: background-color var(--nx-motion-fast) ease, border-color var(--nx-motion-fast) ease;
}

.btn:hover {
  background: var(--nx-bg-surface-elevated);
  border-color: #3A4151;
  text-decoration: none;
}

.btn-white {
  background: var(--nx-pill-active-bg);
  border-color: var(--nx-pill-active-bg);
  color: var(--nx-pill-active-fg);
  font-weight: 600;
}

.btn-white:hover {
  background: #E5E7EB;
  border-color: #E5E7EB;
  color: var(--nx-pill-active-fg);
}

.btn[disabled] {
  opacity: 0.6;
  cursor: not-allowed;
}

/* =========================================================================
   1. LANDING PAGE (LiLi Reference Aesthetic)
   Purpose: calm overhead monochrome architectural luminance wash matching
   the dark centered launcher canvas without colored blobs or gradients.
   ========================================================================= */
.landing-body {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  background-color: #05060A;
  background-image: radial-gradient(ellipse 68% 48% at 55% 0%, rgba(255, 255, 255, 0.085), transparent 72%);
  background-repeat: no-repeat;
}

.landing-header {
  width: 100%;
  max-width: 1200px;
  margin: 0 auto;
  padding: 20px 28px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.landing-brand-group {
  display: flex;
  align-items: center;
  gap: 28px;
  flex-wrap: wrap;
}

.landing-wordmark {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--nx-text-primary);
}

.landing-wordmark:hover {
  text-decoration: none;
}

.landing-pill-nav {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.pill-nav-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  padding: 0 18px;
  border-radius: 999px;
  border: 1px solid #242731;
  background: rgba(13, 15, 20, 0.85);
  color: var(--nx-text-muted);
  font-size: 13px;
  font-weight: 500;
  transition: border-color var(--nx-motion-fast) ease, color var(--nx-motion-fast) ease, background-color var(--nx-motion-fast) ease;
}

.pill-nav-link:hover {
  border-color: #3E4454;
  color: var(--nx-text-primary);
  text-decoration: none;
}

.pill-nav-link[aria-current="page"] {
  border-color: #4B5263;
  background: #13161D;
  color: var(--nx-text-primary);
}

.pill-action-link {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 0 18px;
  border-radius: 999px;
  border: 1px solid #2E323F;
  background: #0D0F14;
  color: var(--nx-text-primary);
  font-size: 13px;
  font-weight: 500;
}

.pill-action-link:hover {
  border-color: #52596D;
  background: #151821;
  text-decoration: none;
}

.landing-main {
  flex: 1 0 auto;
  width: 100%;
  max-width: 780px;
  margin: 0 auto;
  padding: 64px 20px 48px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}

.landing-caption {
  margin: 0 0 26px;
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0.04em;
  color: var(--nx-text-muted);
}

.landing-hero-title {
  margin: 0 0 34px;
  text-align: center;
  font-size: clamp(28px, 4.2vw, 42px);
  line-height: 1.24;
  letter-spacing: -0.02em;
  font-weight: 400;
  color: var(--nx-text-secondary);
}

.landing-hero-emphasis {
  display: block;
  color: var(--nx-text-primary);
  font-weight: 600;
}

.command-launcher {
  width: 100%;
  background: #141519;
  border: 1px solid #242731;
  border-radius: 16px;
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.launcher-readout {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.launcher-status-text {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-size: 14px;
  color: var(--nx-text-secondary);
}

.launcher-timestamp {
  font-size: 12px;
  color: var(--nx-text-muted);
}

.launcher-footer-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.launcher-chips {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.launcher-chip {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 44px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid #2A2D38;
  background: #191B20;
  color: var(--nx-text-secondary);
  font-size: 12px;
  font-weight: 500;
}

.launcher-chip:hover {
  border-color: #464B5C;
  color: var(--nx-text-primary);
  text-decoration: none;
}

.launcher-go-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  border: 1px solid #2E323F;
  background: #1E2027;
  color: var(--nx-text-primary);
}

.launcher-go-btn:hover {
  background: var(--nx-pill-active-bg);
  border-color: var(--nx-pill-active-bg);
  color: var(--nx-pill-active-fg);
  text-decoration: none;
}

.module-strip {
  width: 100%;
  margin-top: 14px;
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 10px;
}

.module-tile {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 18px;
  min-height: 92px;
  padding: 13px 14px;
  background: #0F1116;
  border: 1px solid #1E212B;
  border-radius: 12px;
  transition: border-color var(--nx-motion-fast) ease, background-color var(--nx-motion-fast) ease;
}

.module-tile:hover {
  border-color: #343949;
  background: #13161D;
  text-decoration: none;
}

.module-tile-title {
  margin: 0;
  font-size: 12px;
  line-height: 1.4;
  font-weight: 500;
  color: var(--nx-text-primary);
}

.module-tile-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--nx-text-muted);
}

.landing-footer {
  padding: 20px 20px 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 24px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--nx-text-muted);
}

.landing-footer a {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: var(--nx-text-muted);
}

.landing-footer a:hover {
  color: var(--nx-text-primary);
}

/* =========================================================================
   2. STATUS DOT & BADGES (Shared)
   ========================================================================= */
.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  display: inline-block;
  flex: 0 0 auto;
  background: var(--nx-dot-offline);
}

.state-operational .status-dot,
.state-online .status-dot {
  background: var(--nx-dot-healthy);
}

.state-degraded .status-dot {
  background: var(--nx-dot-warning);
}

.state-outage .status-dot,
.state-critical .status-dot {
  background: var(--nx-dot-critical);
}

.state-not_monitored .status-dot,
.state-offline .status-dot {
  background: var(--nx-dot-offline);
}

/* =========================================================================
   3. FLEET STATUS PAGE (/status - Fleet Dashboard Reference Aesthetic)
   ========================================================================= */
.fleet-body {
  background: #07080A;
  padding: 20px;
}

.fleet-frame {
  width: 100%;
  max-width: 1120px;
  margin: 0 auto;
  background: #0D0F11;
  border: 1px solid #1E2228;
  border-radius: 16px;
  overflow: hidden;
}

.fleet-topbar {
  padding: 10px 18px;
  background: #0B0D0F;
  border-bottom: 1px solid #1C2026;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.fleet-topbar-left {
  display: flex;
  align-items: center;
  gap: 14px;
}

.traffic-dots {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.traffic-dot {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  display: inline-block;
}

.traffic-red { background: #EF4444; }
.traffic-amber { background: #F59E0B; }
.traffic-green { background: #22C55E; }

.fleet-topbar-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--nx-text-secondary);
}

.fleet-topbar-nav {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.fleet-nav-link {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: 0 12px;
  border-radius: 7px;
  font-size: 13px;
  font-weight: 500;
  color: var(--nx-text-muted);
}

.fleet-nav-link:hover {
  color: var(--nx-text-primary);
  background: #15181C;
  text-decoration: none;
}

.fleet-nav-link[aria-current="page"] {
  color: var(--nx-text-primary);
  background: #171A1F;
}

.fleet-content {
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.fleet-hero-card {
  padding: 22px 24px;
  background: #111315;
  border: 1px solid #1F2329;
  border-radius: 14px;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 18px;
  flex-wrap: wrap;
}

.fleet-eyebrow {
  margin: 0 0 8px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--nx-text-muted);
}

.fleet-h1 {
  margin: 0 0 8px;
  font-size: clamp(22px, 3vw, 28px);
  line-height: 1.2;
  font-weight: 600;
  letter-spacing: -0.015em;
  color: var(--nx-text-primary);
}

.fleet-subtitle {
  margin: 0;
  font-size: 14px;
  color: var(--nx-text-secondary);
  max-width: 68ch;
}

.fleet-kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
}

.fleet-kpi-card {
  padding: 16px 18px;
  border-radius: 12px;
  border: 1px solid #1F2329;
  background: #111316;
}

.fleet-kpi-card.kpi-healthy {
  background: var(--nx-bg-healthy);
  border-color: var(--nx-border-healthy);
}

.fleet-kpi-card.kpi-warning {
  background: var(--nx-bg-warning);
  border-color: var(--nx-border-warning);
}

.fleet-kpi-label {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--nx-text-muted);
}

.fleet-kpi-card.kpi-healthy .fleet-kpi-label {
  color: var(--nx-text-healthy);
}

.fleet-kpi-card.kpi-warning .fleet-kpi-label {
  color: var(--nx-text-warning);
}

.fleet-kpi-value {
  margin-top: 6px;
  font-size: 28px;
  line-height: 1.15;
  font-weight: 600;
  color: var(--nx-text-primary);
}

.fleet-kpi-caption {
  margin-top: 6px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--nx-text-muted);
}

.fleet-cards-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.fleet-node-card {
  padding: 18px;
  border-radius: 14px;
  border: 1px solid #20242B;
  background: #111316;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.fleet-node-card.state-operational,
.fleet-node-card.state-online {
  background: #0D1410;
  border-color: var(--nx-border-healthy);
}

.fleet-node-card.state-degraded {
  background: #15120C;
  border-color: var(--nx-border-warning);
}

.fleet-node-card.state-outage,
.fleet-node-card.state-critical {
  background: #170E10;
  border-color: var(--nx-border-critical);
}

.fleet-card-head {
  display: flex;
  align-items: flex-start;
  gap: 14px;
}

.fleet-icon-box {
  width: 40px;
  height: 40px;
  border-radius: 10px;
  border: 1px solid #262A34;
  background: #16191E;
  color: var(--nx-text-muted);
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
}

.state-operational .fleet-icon-box,
.state-online .fleet-icon-box {
  background: #10251A;
  border-color: #1F4733;
  color: var(--nx-text-healthy);
}

.state-degraded .fleet-icon-box {
  background: #271E0F;
  border-color: #4B3819;
  color: var(--nx-text-warning);
}

.state-outage .fleet-icon-box,
.state-critical .fleet-icon-box {
  background: #281316;
  border-color: #542329;
  color: var(--nx-text-critical);
}

.fleet-card-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.fleet-card-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--nx-text-primary);
}

.fleet-state-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid #2E333E;
  background: #171A20;
  color: var(--nx-text-muted);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.fleet-state-badge.state-operational,
.fleet-state-badge.state-online,
.state-operational .fleet-state-badge,
.state-online .fleet-state-badge {
  background: #0F261A;
  border-color: #1F4D35;
  color: var(--nx-text-healthy);
}

.fleet-state-badge.state-degraded,
.state-degraded .fleet-state-badge {
  background: #261E0F;
  border-color: #4B3818;
  color: var(--nx-text-warning);
}

.fleet-state-badge.state-outage,
.fleet-state-badge.state-critical,
.state-outage .fleet-state-badge,
.state-critical .fleet-state-badge {
  background: #2B1317;
  border-color: #57222A;
  color: var(--nx-text-critical);
}

.fleet-state-badge.state-not_monitored,
.fleet-state-badge.state-offline {
  background: #171A20;
  border-color: #2E333E;
  color: #9EA6B3;
}

.fleet-card-sub {
  margin: 4px 0 0;
  font-size: 12px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: var(--nx-text-muted);
}

.micro-tiles-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.micro-tile {
  padding: 12px 13px;
  border-radius: 10px;
  border: 1px solid #22262E;
  background: #14161A;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.micro-tile-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.micro-tile-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--nx-text-muted);
}

.micro-tile-badge {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid #2A2E38;
  background: #1A1D23;
  color: var(--nx-text-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.state-operational .micro-tile-badge,
.state-online .micro-tile-badge {
  border-color: #1F4733;
  color: var(--nx-text-healthy);
}

.state-degraded .micro-tile-badge {
  border-color: #4B3819;
  color: var(--nx-text-warning);
}

.state-outage .micro-tile-badge,
.state-critical .micro-tile-badge {
  border-color: #542329;
  color: var(--nx-text-critical);
}

.micro-tile-value {
  font-size: 20px;
  line-height: 1.15;
  font-weight: 600;
  color: var(--nx-text-primary);
}

.state-operational .micro-tile-value.is-colored,
.state-online .micro-tile-value.is-colored {
  color: var(--nx-text-healthy);
}

.state-degraded .micro-tile-value.is-colored {
  color: var(--nx-text-warning);
}

.state-outage .micro-tile-value.is-colored,
.state-critical .micro-tile-value.is-colored {
  color: var(--nx-text-critical);
}

.progress-track {
  width: 100%;
  height: 3px;
  border-radius: 999px;
  background: #232730;
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--nx-dot-offline);
}

.state-operational .progress-fill,
.state-online .progress-fill {
  background: var(--nx-dot-healthy);
}

.state-degraded .progress-fill {
  background: var(--nx-dot-warning);
}

.state-outage .progress-fill,
.state-critical .progress-fill {
  background: var(--nx-dot-critical);
}

.micro-tile-cap {
  font-size: 11px;
  color: var(--nx-text-muted);
}

.incident-panel {
  background: #111316;
  border: 1px solid #1F2329;
  border-radius: 12px;
  overflow: hidden;
}

.incident-panel-head {
  padding: 14px 18px;
  border-bottom: 1px solid #1F2329;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.incident-panel-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--nx-text-primary);
}

.empty-state {
  padding: 18px;
  font-size: 13px;
  color: var(--nx-text-secondary);
}

.error-banner {
  padding: 14px 16px;
  border-radius: 10px;
  border: 1px solid var(--nx-border-critical);
  background: var(--nx-bg-critical);
  color: var(--nx-text-critical);
  font-size: 13px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.success-banner {
  padding: 14px 16px;
  border-radius: 10px;
  border: 1px solid var(--nx-border-healthy);
  background: var(--nx-bg-healthy);
  color: var(--nx-text-healthy);
  font-size: 13px;
}

/* =========================================================================
   4. AUTH & CONSOLE SHELL (/login - FlowFin Reference Aesthetic)
   ========================================================================= */
.console-layout {
  min-height: 100vh;
  display: grid;
  grid-template-columns: 236px minmax(0, 1fr);
  background: #090A0D;
}

.console-rail {
  background: #050608;
  border-right: 1px solid #191B21;
  padding: 20px 14px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 24px;
}

.rail-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 8px 18px;
  font-size: 18px;
  font-weight: 700;
  color: var(--nx-text-primary);
}

.rail-brand:hover {
  text-decoration: none;
}

.rail-logo-tile {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: var(--nx-accent);
  color: #FFFFFF;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.rail-nav {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.rail-item {
  display: flex;
  align-items: center;
  gap: 11px;
  min-height: 44px;
  padding: 0 14px;
  border-radius: 9px;
  font-size: 13px;
  font-weight: 500;
  color: var(--nx-text-muted);
  transition: background-color var(--nx-motion-fast) ease, color var(--nx-motion-fast) ease;
}

.rail-item:hover {
  background: #111318;
  color: var(--nx-text-primary);
  text-decoration: none;
}

.rail-item[aria-current="page"] {
  background: var(--nx-pill-active-bg);
  color: var(--nx-pill-active-fg);
  font-weight: 600;
}

.rail-footer-card {
  padding: 14px;
  border-radius: 12px;
  border: 1px solid #222530;
  background: #101218;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rail-footer-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--nx-text-primary);
}

.rail-footer-sub {
  margin: 0;
  font-size: 12px;
  color: var(--nx-text-muted);
}

.rail-footer-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  padding: 0 12px;
  border-radius: 7px;
  border: 1px solid #2E3240;
  background: #171A23;
  color: var(--nx-text-primary);
  font-size: 12px;
  font-weight: 500;
}

.rail-footer-link:hover {
  background: #1F2330;
  text-decoration: none;
}

.console-main-wrap {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.console-topbar {
  min-height: 60px;
  padding: 10px 28px;
  border-bottom: 1px solid #16181E;
  background: #090A0D;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.topbar-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 7px 14px;
  border-radius: 8px;
  border: 1px solid #1E212B;
  background: #101217;
  font-size: 12px;
  color: var(--nx-text-secondary);
}

.topbar-avatar {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  border: 1px solid #2B303D;
  background: #161922;
  color: var(--nx-text-primary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 600;
}

.console-main {
  flex: 1 0 auto;
  padding: 28px;
  max-width: 1120px;
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.console-heading-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.console-h1 {
  margin: 0;
  font-size: 26px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--nx-text-primary);
}

.auth-card-flow {
  max-width: 460px;
  width: 100%;
  margin: 24px auto;
  background: #101216;
  border: 1px solid #1F222A;
  border-radius: 12px;
  overflow: hidden;
}

.tab-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  border-bottom: 1px solid #1F222A;
}

.tab-btn {
  min-height: 44px;
  padding: 10px 14px;
  background: #0B0C10;
  border: 0;
  border-bottom: 2px solid transparent;
  color: var(--nx-text-muted);
  font-size: 13px;
  font-weight: 500;
}

.tab-btn[aria-selected="true"] {
  background: #101216;
  color: var(--nx-text-primary);
  border-bottom-color: var(--nx-pill-active-bg);
}

.form-body {
  padding: 22px 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.field-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--nx-text-secondary);
}

.field-input {
  width: 100%;
  min-height: 44px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid #262A35;
  background: #08090C;
  color: var(--nx-text-primary);
  font-size: 14px;
}

.field-help {
  margin: 0;
  font-size: 12px;
  color: var(--nx-text-muted);
}

.totp-box {
  padding: 12px;
  background: #08090C;
  border: 1px solid #2B303D;
  border-radius: 8px;
  word-break: break-all;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
}

.flow-kpi-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}

.flow-kpi-card {
  padding: 16px 18px;
  background: #0F1115;
  border: 1px solid #1E212A;
  border-radius: 12px;
  display: flex;
  align-items: center;
  gap: 14px;
}

.flow-circle-icon {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
}

.flow-circle-emerald {
  background: #0F291D;
  color: var(--nx-text-healthy);
}

.flow-circle-blue {
  background: #11223B;
  color: var(--nx-text-info);
}

.flow-circle-violet {
  background: #1E1736;
  color: var(--nx-accent-text);
}

.flow-kpi-label {
  font-size: 12px;
  color: var(--nx-text-muted);
}

.flow-kpi-value {
  font-size: 20px;
  font-weight: 600;
  color: var(--nx-text-primary);
}

.flow-table-card {
  background: #0F1115;
  border: 1px solid #1E212A;
  border-radius: 12px;
  overflow: hidden;
}

.flow-table-header {
  padding: 16px 18px;
  border-bottom: 1px solid #1E212A;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.flow-table-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--nx-text-primary);
}

.table-scroll {
  width: 100%;
  overflow-x: auto;
}

.flow-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.flow-table th {
  padding: 12px 18px;
  text-align: left;
  font-size: 12px;
  font-weight: 500;
  color: var(--nx-text-muted);
  border-bottom: 1px solid #1B1E26;
}

.flow-table td {
  padding: 14px 18px;
  border-bottom: 1px solid #171A21;
  color: var(--nx-text-secondary);
  vertical-align: middle;
}

.flow-table tr:last-child td {
  border-bottom: 0;
}

.flow-row-primary {
  font-weight: 500;
  color: var(--nx-text-primary);
}

.flow-row-sub {
  font-size: 11px;
  color: var(--nx-text-muted);
}

.flow-chip {
  display: inline-flex;
  align-items: center;
  padding: 3px 10px;
  border-radius: 6px;
  border: 1px solid #282C38;
  background: #151820;
  font-size: 11px;
  color: var(--nx-text-secondary);
}

.flow-status-active {
  display: inline-flex;
  align-items: center;
  padding: 4px 12px;
  border-radius: 999px;
  background: var(--nx-pill-active-bg);
  color: var(--nx-pill-active-fg);
  font-size: 11px;
  font-weight: 600;
}

.flow-status-muted {
  display: inline-flex;
  align-items: center;
  padding: 4px 12px;
  border-radius: 999px;
  border: 1px solid #2B303D;
  background: #181B22;
  color: var(--nx-text-muted);
  font-size: 11px;
  font-weight: 500;
}

@media (max-width: 900px) {
  .fleet-kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .fleet-cards-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .console-layout {
    grid-template-columns: minmax(0, 1fr);
  }

  .console-rail {
    border-right: 0;
    border-bottom: 1px solid #191B21;
    padding: 14px 16px;
  }

  .rail-nav {
    flex-direction: row;
    flex-wrap: wrap;
  }

  .rail-footer-card {
    display: none;
  }

  .flow-kpi-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 720px) {
  .module-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .fleet-body {
    padding: 10px;
  }

  .console-main {
    padding: 18px 14px;
  }
}

@media (max-width: 480px) {
  .fleet-kpi-grid,
  .micro-tiles-grid,
  .module-strip {
    grid-template-columns: minmax(0, 1fr);
  }
}

/* =========================================================================
   REFERENCE-MATCH LAYER
   Purpose: reproduce the three supplied reference screens (LiLi, Fleet
   Dashboard, FlowFin) as closely as the content allows. Gradients here are
   limited to the reference's own light rays and state tinting.
   ========================================================================= */
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

/* ---- LiLi landing ---- */
.landing-body {
  display: block;
  min-height: 100vh;
  padding: 36px;
  background: radial-gradient(ellipse 90% 60% at 50% 0%, #2E2E30 0%, #171718 55%, #0D0D0E 100%) #121213;
}

.landing-frame {
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: calc(100vh - 72px);
  background: #02040B;
  border: 1px solid #12141B;
  border-radius: 14px;
  overflow: hidden;
}

.landing-frame::before {
  content: "";
  position: absolute;
  inset: 0 0 auto 0;
  height: 68%;
  pointer-events: none;
  background:
    repeating-linear-gradient(100deg, rgba(255, 255, 255, 0) 0 34px, rgba(255, 255, 255, 0.045) 44px, rgba(255, 255, 255, 0) 74px),
    radial-gradient(ellipse 42% 80% at 55% 0%, rgba(255, 255, 255, 0.11), rgba(255, 255, 255, 0) 70%);
  -webkit-mask-image: linear-gradient(to bottom, #000 0%, transparent 100%);
  mask-image: linear-gradient(to bottom, #000 0%, transparent 100%);
}

.landing-frame > * {
  position: relative;
  z-index: 1;
}

.landing-header {
  max-width: none;
  margin: 0;
  padding: 22px 26px;
}

.landing-wordmark {
  font-size: 16px;
  font-weight: 500;
  letter-spacing: 0;
}

.pill-nav-link {
  min-height: 34px;
  padding: 0 16px;
  font-size: 12px;
  position: relative;
  background: transparent;
  border-color: #2A2D37;
}

.pill-nav-link::after,
.pill-action-link::after {
  content: "";
  position: absolute;
  inset: -5px 0;
}

.pill-nav-link[aria-current="page"] {
  background: transparent;
  border-color: #E5E7EB;
  color: #FFFFFF;
}

.pill-action-link {
  position: relative;
  min-height: 34px;
  padding: 0 16px;
  font-size: 12px;
  background: transparent;
}

.landing-main {
  max-width: 560px;
  padding: 56px 20px 40px;
}

.landing-caption {
  margin: 0 0 40px;
  font-size: 11px;
  font-weight: 400;
  letter-spacing: 0;
  color: #C4C8D2;
}

.landing-hero-title {
  margin: 0 0 30px;
  font-size: clamp(22px, 2.6vw, 28px);
  line-height: 1.3;
  font-weight: 300;
  color: #9EA1AB;
}

.landing-hero-emphasis {
  font-weight: 300;
  color: #9EA1AB;
  font-size: clamp(24px, 3vw, 31px);
}

.landing-hero-emphasis strong {
  font-weight: 600;
  color: #FFFFFF;
}

.command-launcher {
  background: #17181C;
  border: 0;
  border-radius: 14px;
  padding: 18px 18px 14px;
  gap: 34px;
}

.launcher-status-text {
  font-size: 13px;
  color: #8D909B;
}

.launcher-timestamp {
  font-size: 11px;
}

.launcher-chip {
  position: relative;
  min-height: 30px;
  padding: 0 12px;
  font-size: 11px;
  background: transparent;
  border-color: #33353D;
}

.launcher-chip::after {
  content: "";
  position: absolute;
  inset: -7px -2px;
}

.launcher-go-btn {
  position: relative;
  width: 32px;
  height: 32px;
  background: transparent;
  border-color: #3A3C44;
}

.launcher-go-btn::after {
  content: "";
  position: absolute;
  inset: -6px;
}

.module-strip {
  gap: 8px;
  margin-top: 12px;
}

.module-tile {
  min-height: 72px;
  gap: 14px;
  padding: 11px 12px;
  background: #14151A;
  border-color: #1B1D24;
  border-radius: 10px;
}

.module-tile-title {
  font-size: 11px;
  font-weight: 400;
  color: #E7E9EE;
}

.module-tile-meta {
  font-size: 10px;
  white-space: nowrap;
}

.landing-footer {
  padding: 14px 20px 26px;
  gap: 18px;
}

.landing-footer a {
  font-size: 11px;
  text-decoration: underline;
  text-underline-offset: 3px;
}

@media (max-width: 720px) {
  .landing-body {
    padding: 0;
  }

  .landing-frame {
    min-height: 100vh;
    border: 0;
    border-radius: 0;
  }
}

/* ---- Fleet Dashboard status page ---- */
.fleet-frame {
  border-radius: 18px;
  background: #0D0E10;
  border-color: #25282D;
}

.fleet-hero-card {
  border-radius: 26px;
  padding: 26px 28px;
  background: #111214;
  border-color: #1F2227;
}

.fleet-eyebrow {
  font-size: 10px;
  font-weight: 400;
  letter-spacing: 0.22em;
}

.fleet-h1 {
  font-size: clamp(26px, 3.4vw, 36px);
  font-weight: 600;
  letter-spacing: -0.02em;
}

.fleet-meta {
  margin: 14px 0 0;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 12px;
  color: var(--nx-text-muted);
}

.fleet-kpi-card {
  border-radius: 22px;
  padding: 18px 20px;
}

.fleet-kpi-label {
  font-size: 10px;
  font-weight: 400;
  letter-spacing: 0.2em;
}

.fleet-kpi-value {
  font-size: 30px;
  font-weight: 500;
}

.fleet-kpi-card.kpi-healthy {
  background: linear-gradient(135deg, rgba(34, 197, 94, 0.11), rgba(14, 26, 20, 0.5) 55%, #111316);
}

.fleet-kpi-card.kpi-warning {
  background: linear-gradient(135deg, rgba(234, 179, 8, 0.11), rgba(27, 22, 13, 0.5) 55%, #111316);
}

.fleet-node-card {
  border-radius: 28px;
  padding: 20px;
}

.fleet-node-card.state-operational,
.fleet-node-card.state-online {
  background: linear-gradient(135deg, rgba(34, 197, 94, 0.10), #0F1210 58%);
}

.fleet-node-card.state-degraded {
  background: linear-gradient(135deg, rgba(234, 179, 8, 0.10), #13110D 58%);
}

.fleet-node-card.state-outage,
.fleet-node-card.state-critical {
  background: linear-gradient(135deg, rgba(239, 68, 68, 0.10), #130F10 58%);
}

.fleet-icon-box {
  width: 44px;
  height: 44px;
  border-radius: 12px;
}

.fleet-card-title {
  font-size: 18px;
}

.micro-tile {
  border-radius: 14px;
  padding: 13px 14px;
}

.micro-tile-label {
  font-size: 9.5px;
  font-weight: 400;
  letter-spacing: 0.18em;
}

.micro-tile-badge {
  width: 28px;
  height: 28px;
  border-radius: 8px;
}

.micro-tile-value {
  font-size: 22px;
}

/* ---- FlowFin console ---- */
.console-body {
  background: #090909;
  padding: 0;
}

.console-layout {
  width: 100%;
  min-height: 100vh;
  margin: 0;
  display: grid;
  grid-template-columns: 248px minmax(0, 1fr);
  background: #090909;
}

.console-rail {
  background: #0A0A0A;
  border-right: 1px solid #1E1E1E;
}

.rail-logo-tile {
  background: linear-gradient(135deg, #6366F1, #7C3AED);
}

.rail-section-label {
  margin: 14px 12px 4px;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: #717886;
}

button.rail-item {
  width: 100%;
  border: 0;
  background: transparent;
  text-align: left;
  cursor: pointer;
}

.rail-item {
  border-radius: 6px;
}

.rail-badge {
  margin-left: auto;
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  border-radius: 999px;
  background: #27223B;
  color: #DDD6FE;
  font-size: 11px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.rail-item[aria-current="page"] .rail-badge {
  background: #141418;
  color: #F4F4F5;
}

.console-main {
  max-width: 1320px;
  width: 100%;
}

.ws-live-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid #1E212B;
  background: #101217;
  font-size: 12px;
  color: var(--nx-text-secondary);
}

.flow-kpi-grid {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.flow-circle-amber {
  background: #2D210B;
  color: #FACC15;
}

.flow-kpi-value.kpi-amber { color: #FACC15; }

.chip-filter-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.chip-filter-btn {
  min-height: 44px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid #282B36;
  background: #111217;
  color: var(--nx-text-secondary);
  font-size: 12px;
  font-weight: 500;
}

.chip-filter-btn:hover {
  background: #191B22;
  color: var(--nx-text-primary);
}

.chip-filter-btn.is-active {
  background: var(--nx-pill-active-bg);
  border-color: var(--nx-pill-active-bg);
  color: var(--nx-pill-active-fg);
  font-weight: 600;
}

.inline-form-card {
  padding: 18px;
  background: #0F1115;
  border: 1px solid #1E212A;
  border-radius: 12px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.inline-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 12px;
  align-items: end;
}

.pairing-result-box {
  padding: 14px 16px;
  border-radius: 10px;
  border: 1px solid #2A3548;
  background: #080A0F;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.pairing-code-display {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 20px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: #C4B5FD;
}

.cli-snippet {
  margin: 0;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid #222632;
  background: #050608;
  color: #E5E7EB;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  overflow-x: auto;
  white-space: pre-wrap;
  word-break: break-all;
}

.chart-card {
  padding: 18px;
  background: #0F1115;
  border: 1px solid #1E212A;
  border-radius: 12px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.chart-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.chart-legend {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--nx-text-secondary);
}

.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.legend-swatch {
  width: 10px;
  height: 10px;
  border-radius: 3px;
  display: inline-block;
}

.swatch-violet { background: #8B5CF6; }
.swatch-green { background: #22C55E; }
.swatch-blue { background: #60A5FA; }

.range-pills {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.range-pill {
  min-height: 44px;
  min-width: 44px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid #282B36;
  background: #111318;
  color: var(--nx-text-secondary);
  font-size: 12px;
  font-weight: 500;
}

.range-pill:hover {
  background: #1B1E26;
  color: var(--nx-text-primary);
}

.range-pill.is-active {
  background: var(--nx-pill-active-bg);
  border-color: var(--nx-pill-active-bg);
  color: var(--nx-pill-active-fg);
  font-weight: 600;
}

canvas.telemetry-canvas {
  width: 100%;
  height: 220px;
  display: block;
}

.split-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}

.detail-card {
  padding: 18px;
  background: #0F1115;
  border: 1px solid #1E212A;
  border-radius: 12px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.detail-message-item {
  padding: 14px;
  border-radius: 10px;
  border: 1px solid #1E222B;
  background: #0B0C10;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.detail-message-body {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--nx-text-secondary);
  white-space: pre-wrap;
  word-break: break-word;
}

.btn-sm {
  min-height: 44px;
  padding: 0 12px;
  font-size: 12px;
}

.btn-danger {
  border-color: #542329;
  background: #231114;
  color: #FCA5A5;
}

.btn-danger:hover {
  background: #33161B;
}

.action-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.unit-pills-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.unit-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid #262B35;
  background: #12151B;
  font-size: 11px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: var(--nx-text-secondary);
}

.console-view {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

@media (max-width: 1120px) {
  .flow-kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .split-layout {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 900px) {
  .console-layout {
    grid-template-columns: minmax(0, 1fr);
  }
}

.console-topbar {
  gap: 14px;
  background: #090909;
  border-bottom-color: #222222;
}

.topbar-left,
.topbar-right {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.topbar-left {
  flex: 1;
}

.topbar-search {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  max-width: 340px;
  min-height: 36px;
  padding: 0 12px;
  border: 1px solid #2A2A2A;
  border-radius: 6px;
  background: #0E0E0E;
  color: var(--nx-text-muted);
}

.topbar-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--nx-text-primary);
  font-size: 12px;
}

.topbar-search input:focus-visible {
  outline: none;
}

.topbar-search:focus-within {
  outline: 2px solid var(--nx-accent-text);
  outline-offset: 2px;
}

.topbar-bell {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  color: var(--nx-text-secondary);
}

.topbar-bell:hover {
  color: var(--nx-text-primary);
  text-decoration: none;
}

.bell-badge {
  position: absolute;
  top: 5px;
  right: 3px;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background: #3A3A3A;
  color: #FFFFFF;
  font-size: 10px;
  font-weight: 600;
  line-height: 16px;
  text-align: center;
}

.topbar-avatar {
  background: #1C1C1C;
  border-color: #333333;
}

.flow-kpi-card {
  border-radius: 10px;
  background: #0B0B0B;
  border-color: #262626;
}

.flow-circle-icon svg {
  display: block;
}

.flow-circle-emerald {
  background: #12361F;
  color: #22C55E;
}

.flow-circle-blue {
  background: #14295A;
  color: #3B82F6;
}

.flow-circle-violet {
  background: #2A1A52;
  color: #A78BFA;
}

.flow-kpi-value.kpi-green { color: #22C55E; }
.flow-kpi-value.kpi-blue { color: #60A5FA; }
.flow-kpi-value.kpi-violet { color: #A78BFA; }

.flow-table-card {
  background: #0B0B0B;
  border-color: #262626;
}

.flow-table-title {
  font-weight: 500;
}

.flow-table th {
  color: var(--nx-text-primary);
  font-weight: 500;
}

.flow-icon-cell {
  display: flex;
  align-items: center;
  gap: 12px;
}

.flow-avatar-circle {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
}

.flow-avatar-violet { background: #3B1B72; color: #C4B5FD; }
.flow-avatar-green { background: #0F3A22; color: #4ADE80; }
.flow-avatar-blue { background: #14295A; color: #93C5FD; }
.flow-avatar-teal { background: #0E3A3A; color: #5EEAD4; }

.flow-chip {
  border-radius: 6px;
  background: transparent;
  border-color: #3A3A3A;
  color: var(--nx-text-primary);
}

.flow-status-active {
  padding: 4px 14px;
  border-radius: 6px;
  font-weight: 500;
}

.flow-status-muted {
  border-radius: 6px;
  background: #262626;
  border: 0;
  color: var(--nx-text-primary);
}

.flow-money-red { color: #EF4444; }
.flow-money-green { color: #22C55E; }

.state-operational > .status-dot,
.state-online > .status-dot {
  background: #22C55E;
}

.state-degraded > .status-dot {
  background: #EAB308;
}

.state-outage > .status-dot,
.state-critical > .status-dot {
  background: #EF4444;
}

.state-not_monitored > .status-dot,
.state-offline > .status-dot {
  background: #6B7280;
}

@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    transition-duration: 0.01ms !important;
    animation-duration: 0.01ms !important;
  }
}
`;
