export const NEXUS_CSS = `:root {
  color-scheme: dark;
  --nx-bg-canvas: #0B0C0E;
  --nx-bg-rail: #08090B;
  --nx-bg-surface: #131518;
  --nx-bg-surface-elevated: #1A1D22;
  --nx-border: #242830;
  --nx-border-strong: #323846;

  --nx-text-primary: #F2F4F8;
  --nx-text-secondary: #A0A7B4;
  --nx-text-muted: #8E96A4;

  --nx-accent: #7C3AED;
  --nx-accent-hover: #6D28D9;
  --nx-accent-text: #C4B5FD;
  --nx-accent-on-fill: #FFFFFF;

  --nx-dot-healthy: #22C55E;
  --nx-text-healthy: #4ADE80;
  --nx-dot-warning: #EAB308;
  --nx-text-warning: #FACC15;
  --nx-dot-critical: #EF4444;
  --nx-text-critical: #F87171;
  --nx-dot-offline: #6B7280;
  --nx-text-offline: #9CA3AF;

  --nx-radius-sm: 6px;
  --nx-radius-md: 10px;
  --nx-motion-fast: 150ms;
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

html {
  background: var(--nx-bg-canvas);
  color: var(--nx-text-primary);
  font-family: "Inter", "Segoe UI", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}

body {
  margin: 0;
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--nx-bg-canvas);
  color: var(--nx-text-primary);
}

a {
  color: var(--nx-accent-text);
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
  background: var(--nx-accent);
  color: var(--nx-accent-on-fill);
  z-index: 100;
}

.skip-link:focus {
  left: 16px;
  top: 16px;
  border-radius: var(--nx-radius-sm);
}

.site-header {
  background: var(--nx-bg-rail);
  border-bottom: 1px solid var(--nx-border);
}

.header-inner {
  max-width: 1100px;
  margin: 0 auto;
  padding: 12px 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.brand-link {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  color: var(--nx-text-primary);
  font-weight: 600;
  font-size: 16px;
  letter-spacing: -0.01em;
}

.brand-link:hover {
  text-decoration: none;
}

.brand-sub {
  color: var(--nx-text-muted);
  font-weight: 400;
  font-size: 13px;
}

.primary-nav {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.nav-link {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: 0 14px;
  border-radius: var(--nx-radius-sm);
  color: var(--nx-text-secondary);
  font-size: 14px;
  font-weight: 500;
  border: 1px solid transparent;
  transition: background-color var(--nx-motion-fast) ease, border-color var(--nx-motion-fast) ease, color var(--nx-motion-fast) ease;
}

.nav-link:hover {
  background: var(--nx-bg-surface);
  color: var(--nx-text-primary);
  text-decoration: none;
}

.nav-link[aria-current="page"] {
  background: var(--nx-bg-surface);
  border-color: var(--nx-border-strong);
  color: var(--nx-text-primary);
}

.nav-cta {
  background: var(--nx-accent);
  color: var(--nx-accent-on-fill);
  border-color: var(--nx-accent);
}

.nav-cta:hover {
  background: var(--nx-accent-hover);
  border-color: var(--nx-accent-hover);
  color: var(--nx-accent-on-fill);
}

.page-main {
  flex: 1 0 auto;
  width: 100%;
  max-width: 1100px;
  margin: 0 auto;
  padding: 40px 20px 64px;
}

.intro-block {
  max-width: 72ch;
  padding-bottom: 32px;
  border-bottom: 1px solid var(--nx-border);
}

.page-title {
  margin: 0 0 14px;
  font-size: clamp(28px, 4vw, 40px);
  line-height: 1.15;
  letter-spacing: -0.02em;
  font-weight: 600;
  color: var(--nx-text-primary);
}

.page-lead {
  margin: 0 0 24px;
  font-size: 16px;
  line-height: 1.6;
  color: var(--nx-text-secondary);
  max-width: 66ch;
}

.action-row {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
}

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 44px;
  padding: 0 18px;
  border-radius: var(--nx-radius-sm);
  font-size: 14px;
  font-weight: 500;
  border: 1px solid var(--nx-border-strong);
  background: var(--nx-bg-surface);
  color: var(--nx-text-primary);
  transition: background-color var(--nx-motion-fast) ease, border-color var(--nx-motion-fast) ease;
}

.btn:hover {
  background: var(--nx-bg-surface-elevated);
  border-color: var(--nx-border-strong);
  text-decoration: none;
}

.btn-primary {
  background: var(--nx-accent);
  border-color: var(--nx-accent);
  color: var(--nx-accent-on-fill);
}

.btn-primary:hover {
  background: var(--nx-accent-hover);
  border-color: var(--nx-accent-hover);
  color: var(--nx-accent-on-fill);
}

.btn[disabled] {
  opacity: 0.65;
  cursor: not-allowed;
}

.status-strip {
  margin-top: 24px;
  padding: 14px 18px;
  background: var(--nx-bg-surface);
  border: 1px solid var(--nx-border);
  border-radius: var(--nx-radius-md);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.status-summary-inline {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-size: 14px;
  color: var(--nx-text-primary);
}

.status-meta {
  font-size: 13px;
  color: var(--nx-text-muted);
  font-variant-numeric: tabular-nums;
}

.status-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  display: inline-block;
  flex: 0 0 auto;
  background: var(--nx-dot-offline);
}

.state-operational .status-dot {
  background: var(--nx-dot-healthy);
}

.state-degraded .status-dot {
  background: var(--nx-dot-warning);
}

.state-outage .status-dot {
  background: var(--nx-dot-critical);
}

.state-not_monitored .status-dot {
  background: var(--nx-dot-offline);
}

.pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--nx-border-strong);
  background: var(--nx-bg-surface-elevated);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}

.pill.state-operational {
  color: var(--nx-text-healthy);
}

.pill.state-degraded {
  color: var(--nx-text-warning);
}

.pill.state-outage {
  color: var(--nx-text-critical);
}

.pill.state-not_monitored {
  color: var(--nx-text-offline);
}

.ledger-columns {
  margin-top: 36px;
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: 24px;
  align-items: start;
}

.panel {
  background: var(--nx-bg-surface);
  border: 1px solid var(--nx-border);
  border-radius: var(--nx-radius-md);
  overflow: hidden;
}

.panel-header {
  padding: 14px 18px;
  border-bottom: 1px solid var(--nx-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.panel-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--nx-text-primary);
}

.panel-subtitle {
  margin: 0;
  font-size: 13px;
  color: var(--nx-text-muted);
}

.ledger-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.ledger-row {
  padding: 14px 18px;
  border-bottom: 1px solid var(--nx-border);
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.ledger-row:last-child {
  border-bottom: 0;
}

.ledger-name {
  margin: 0 0 3px;
  font-size: 14px;
  font-weight: 600;
  color: var(--nx-text-primary);
}

.ledger-desc {
  margin: 0;
  font-size: 13px;
  color: var(--nx-text-secondary);
}

.tag-muted {
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid var(--nx-border-strong);
  background: var(--nx-bg-surface-elevated);
  color: var(--nx-text-muted);
  font-size: 12px;
  white-space: nowrap;
}

.overall-banner {
  margin-top: 24px;
  padding: 18px 20px;
  background: var(--nx-bg-surface);
  border: 1px solid var(--nx-border);
  border-radius: var(--nx-radius-md);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.overall-banner.state-operational {
  border-left: 4px solid var(--nx-dot-healthy);
}

.overall-banner.state-degraded {
  border-left: 4px solid var(--nx-dot-warning);
}

.overall-banner.state-outage {
  border-left: 4px solid var(--nx-dot-critical);
}

.overall-title {
  margin: 0 0 4px;
  font-size: 18px;
  font-weight: 600;
  color: var(--nx-text-primary);
  display: flex;
  align-items: center;
  gap: 10px;
}

.component-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.component-row {
  padding: 16px 18px;
  border-bottom: 1px solid var(--nx-border);
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) auto;
  gap: 12px 20px;
  align-items: center;
}

.component-row:last-child {
  border-bottom: 0;
}

.component-meta-right {
  text-align: right;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
}

.uptime-line {
  font-size: 12px;
  color: var(--nx-text-muted);
  font-variant-numeric: tabular-nums;
}

.section-stack {
  margin-top: 24px;
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.empty-state {
  padding: 20px 18px;
  font-size: 14px;
  color: var(--nx-text-secondary);
}

.error-banner {
  padding: 14px 16px;
  border: 1px solid var(--nx-dot-critical);
  background: var(--nx-bg-surface);
  border-radius: var(--nx-radius-sm);
  color: var(--nx-text-critical);
  font-size: 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.success-banner {
  padding: 14px 16px;
  border: 1px solid var(--nx-dot-healthy);
  background: var(--nx-bg-surface);
  border-radius: var(--nx-radius-sm);
  color: var(--nx-text-healthy);
  font-size: 14px;
}

.auth-shell {
  max-width: 460px;
  margin: 12px auto 0;
}

.tab-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  border-bottom: 1px solid var(--nx-border);
}

.tab-btn {
  min-height: 44px;
  padding: 10px 14px;
  background: var(--nx-bg-rail);
  border: 0;
  border-bottom: 2px solid transparent;
  color: var(--nx-text-secondary);
  font-size: 14px;
  font-weight: 500;
}

.tab-btn[aria-selected="true"] {
  background: var(--nx-bg-surface);
  color: var(--nx-text-primary);
  border-bottom-color: var(--nx-accent);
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
  font-size: 13px;
  font-weight: 500;
  color: var(--nx-text-secondary);
}

.field-input {
  width: 100%;
  min-height: 44px;
  padding: 10px 12px;
  border-radius: var(--nx-radius-sm);
  border: 1px solid var(--nx-border-strong);
  background: var(--nx-bg-canvas);
  color: var(--nx-text-primary);
  font-size: 14px;
}

.field-input:focus {
  border-color: var(--nx-accent-text);
}

.field-help {
  margin: 0;
  font-size: 12px;
  color: var(--nx-text-muted);
}

.session-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.stat-tile {
  padding: 14px;
  background: var(--nx-bg-surface-elevated);
  border: 1px solid var(--nx-border);
  border-radius: var(--nx-radius-sm);
}

.stat-label {
  font-size: 12px;
  color: var(--nx-text-muted);
}

.stat-value {
  margin-top: 4px;
  font-size: 20px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--nx-text-primary);
}

.totp-box {
  padding: 12px;
  background: var(--nx-bg-surface-elevated);
  border: 1px solid var(--nx-border-strong);
  border-radius: var(--nx-radius-sm);
  word-break: break-all;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  color: var(--nx-text-primary);
}

.hidden {
  display: none;
}

.site-footer {
  border-top: 1px solid var(--nx-border);
  background: var(--nx-bg-rail);
}

.footer-inner {
  max-width: 1100px;
  margin: 0 auto;
  padding: 18px 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  font-size: 13px;
  color: var(--nx-text-muted);
}

.footer-links {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}

@media (max-width: 820px) {
  .ledger-columns {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 600px) {
  .page-main {
    padding: 28px 16px 48px;
  }

  .component-row {
    grid-template-columns: minmax(0, 1fr);
  }

  .component-meta-right {
    align-items: flex-start;
    text-align: left;
  }

  .session-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    transition-duration: 0.01ms;
    animation-duration: 0.01ms;
  }
}
`;
