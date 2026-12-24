export const UI_HTML_PATH = "/__xray/ui";
export const UI_CSS_PATH = "/__xray/ui.css";
export const UI_JS_PATH = "/__xray/ui.js";

const FAVICON_SVG_DATA_URI =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%2338bdf8' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='7'/%3E%3Cline x1='12' y1='2' x2='12' y2='6'/%3E%3Cline x1='12' y1='18' x2='12' y2='22'/%3E%3Cline x1='2' y1='12' x2='6' y2='12'/%3E%3Cline x1='18' y1='12' x2='22' y2='12'/%3E%3Ccircle cx='12' cy='12' r='1.75' fill='%2338bdf8' stroke='none'/%3E%3C/svg%3E";

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function generateUiHtml(options: { targetOrigin?: string } = {}): string {
  const targetOrigin = options.targetOrigin ?? "";
  const originAttr = targetOrigin
    ? ` data-target-origin="${escapeHtmlAttr(targetOrigin)}"`
    : "";

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>xray timeline viewer</title>
    <link rel="icon" type="image/svg+xml" href="${FAVICON_SVG_DATA_URI}" />
    <link rel="stylesheet" href="${UI_CSS_PATH}" />
    <script src="${UI_JS_PATH}" defer></script>
  </head>
  <body${originAttr}>
    <div id="xray-app" class="app-shell">
      <noscript>
        <div class="noscript-banner">Enable JavaScript to inspect recorded xray traces.</div>
      </noscript>
    </div>
  </body>
</html>
`;
}

export function generateUiCss(): string {
  return `:root {
  color-scheme: dark;
  --bg-canvas: #0f1318;
  --bg-surface: #151b23;
  --bg-raised: #1b232e;
  --bg-hover: #212b38;
  --border: #263140;
  --border-strong: #334257;
  --text-primary: #e6edf5;
  --text-secondary: #8e9eb3;
  --text-muted: #66778d;
  --accent: #38bdf8;
  --accent-soft: rgba(56, 189, 248, 0.14);
  --ch-ui: #38bdf8;
  --ch-http-ok: #34d399;
  --ch-http-warn: #fbbf24;
  --ch-err: #f87171;
  --ch-err-soft: rgba(248, 113, 113, 0.14);
  --ch-server: #c084fc;
  --ch-db: #2dd4bf;
  --ch-asset: #fb923c;
  --ch-ok-soft: rgba(52, 211, 153, 0.14);
  --ch-warn-soft: rgba(251, 191, 36, 0.14);
  --ch-server-soft: rgba(192, 132, 252, 0.14);
  --ch-db-soft: rgba(45, 212, 191, 0.14);
  --ch-asset-soft: rgba(251, 146, 60, 0.14);
  --font-sans: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  --font-mono: "JetBrains Mono", "Cascadia Code", "SF Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
  --ease-in-out: cubic-bezier(0.77, 0, 0.175, 1);
  --radius-sm: 6px;
  --radius-md: 8px;
  --radius-pill: 999px;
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
  height: 100%;
  background: var(--bg-canvas);
  color: var(--text-primary);
  font-family: var(--font-sans);
  font-size: 13.5px;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
}

a {
  color: var(--accent);
  text-decoration: none;
}

button,
input {
  font: inherit;
  color: inherit;
}

button:focus-visible,
a:focus-visible,
input:focus-visible,
summary:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.noscript-banner {
  padding: 24px;
  color: var(--text-secondary);
}

.app-shell {
  display: flex;
  flex-direction: column;
  height: 100dvh;
  min-height: 0;
  overflow: hidden;
  background: var(--bg-canvas);
}

/* Top bar */
.topbar {
  height: 48px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 14px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border);
}

.topbar-left,
.topbar-right {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-weight: 600;
  font-size: 14px;
  letter-spacing: -0.015em;
  color: var(--text-primary);
  white-space: nowrap;
}

.brand-icon {
  width: 17px;
  height: 17px;
  flex-shrink: 0;
  color: var(--accent);
}

.target-chip {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--text-secondary);
  background: var(--bg-raised);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 2px 7px;
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.open-app-link {
  display: inline-flex;
  align-items: center;
  padding: 4px 9px;
  border-radius: var(--radius-sm);
  font-size: 12px;
  font-weight: 500;
  color: var(--text-primary);
  background: var(--bg-raised);
  border: 1px solid var(--border);
  white-space: nowrap;
  transition: background-color 150ms ease, border-color 150ms ease, transform 140ms var(--ease-out);
}

.open-app-link:active {
  transform: scale(0.97);
}

.segmented {
  display: inline-flex;
  align-items: center;
  background: var(--bg-canvas);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 2px;
  gap: 2px;
}

.seg-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  padding: 4px 10px;
  border-radius: 4px;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease, color 140ms ease, transform 140ms var(--ease-out);
}

.seg-btn:active {
  transform: scale(0.97);
}

.seg-btn.is-active {
  background: var(--bg-raised);
  color: var(--text-primary);
}

.seg-btn-compact {
  padding: 2px 8px;
  font-size: 11.5px;
}

.count-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 16px;
  padding: 0 5px;
  border-radius: var(--radius-pill);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  background: var(--ch-err-soft);
  color: var(--ch-err);
}

.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--border);
  background: var(--bg-raised);
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--text-muted);
}

.status-pill.is-live {
  color: var(--ch-http-ok);
  border-color: rgba(52, 211, 153, 0.35);
}

.status-pill.is-live .status-dot {
  background: var(--ch-http-ok);
  animation: xray-pulse 2.2s var(--ease-in-out) infinite;
}

.status-pill.is-reconnecting {
  color: var(--ch-http-warn);
  border-color: rgba(251, 191, 36, 0.35);
}

.status-pill.is-reconnecting .status-dot {
  background: var(--ch-http-warn);
}

.status-pill.is-offline .status-dot {
  background: var(--ch-err);
}

@keyframes xray-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.4;
  }
}

/* Buttons */
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-raised);
  color: var(--text-primary);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: transform 140ms var(--ease-out), background-color 150ms ease, border-color 150ms ease, color 150ms ease;
}

.btn:active {
  transform: scale(0.97);
}

.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
  transform: none;
}

.btn-primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #062133;
  font-weight: 600;
}

.btn-primary.is-copied {
  background: var(--ch-http-ok);
  border-color: var(--ch-http-ok);
  color: #05261a;
}

.btn-toggle.is-active {
  background: var(--accent-soft);
  border-color: rgba(56, 189, 248, 0.45);
  color: var(--accent);
}

.btn-danger-confirm {
  background: var(--ch-err-soft);
  border-color: rgba(248, 113, 113, 0.5);
  color: var(--ch-err);
}

.btn-sm {
  height: 26px;
  padding: 0 9px;
  font-size: 12px;
}

/* Main workspace */
.workspace {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

/* Sidebar */
.sidebar {
  width: 320px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--bg-surface);
  border-right: 1px solid var(--border);
}

.sidebar-header {
  padding: 10px 12px 8px;
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.sidebar-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.sidebar-meta {
  font-size: 11.5px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.sidebar-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px 10px;
  border-bottom: 1px solid var(--border);
}

.filter-input {
  flex: 1;
  min-width: 0;
  height: 28px;
  padding: 0 9px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-canvas);
  color: var(--text-primary);
  font-size: 12.5px;
  transition: border-color 150ms ease;
}

.filter-input::placeholder {
  color: var(--text-muted);
}

.filter-input:focus {
  border-color: var(--accent);
  outline: none;
}

.action-list {
  flex: 1;
  overflow-y: auto;
  min-height: 0;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.action-item {
  width: 100%;
  text-align: left;
  border: 1px solid transparent;
  border-left: 2px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  padding: 8px 10px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.action-item.has-error {
  border-left-color: rgba(248, 113, 113, 0.55);
}

.action-item.is-selected {
  background: var(--bg-raised);
  border-color: var(--border-strong);
}

.action-item.is-selected.has-error {
  border-left-color: var(--ch-err);
}

.action-row-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.action-row-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.action-row-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.action-id {
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.age-text {
  font-size: 11.5px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.action-primary {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 12.5px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.action-target-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.action-secondary {
  font-size: 11.5px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.action-secondary.is-error {
  color: var(--ch-err);
}

.sidebar-empty {
  padding: 20px 12px;
  font-size: 12.5px;
  color: var(--text-muted);
}

/* Badges and pills */
.badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.45;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  border: 1px solid var(--border);
  background: var(--bg-canvas);
  color: var(--text-secondary);
}

.badge-mono {
  font-family: var(--font-mono);
  font-size: 11px;
}

.badge-component {
  background: var(--accent-soft);
  border-color: rgba(56, 189, 248, 0.35);
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 11px;
}

.badge-ok {
  background: var(--ch-ok-soft);
  border-color: rgba(52, 211, 153, 0.32);
  color: var(--ch-http-ok);
}

.badge-warn {
  background: var(--ch-warn-soft);
  border-color: rgba(251, 191, 36, 0.35);
  color: var(--ch-http-warn);
}

.badge-err {
  background: var(--ch-err-soft);
  border-color: rgba(248, 113, 113, 0.35);
  color: var(--ch-err);
}

.badge-server {
  background: var(--ch-server-soft);
  border-color: rgba(192, 132, 252, 0.32);
  color: var(--ch-server);
}

.badge-db {
  background: var(--ch-db-soft);
  border-color: rgba(45, 212, 191, 0.32);
  color: var(--ch-db);
}

.badge-asset {
  background: var(--ch-asset-soft);
  border-color: rgba(251, 146, 60, 0.32);
  color: var(--ch-asset);
}

.badge-ui {
  background: var(--accent-soft);
  border-color: rgba(56, 189, 248, 0.32);
  color: var(--ch-ui);
}

.badge-redacted {
  background: var(--ch-warn-soft);
  border-color: rgba(251, 191, 36, 0.32);
  color: var(--ch-http-warn);
  font-family: var(--font-mono);
}

/* Detail pane */
.detail-pane {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  padding: 20px 24px 36px;
}

.empty-state {
  max-width: 520px;
  padding: 36px 24px;
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
}

.empty-title {
  margin: 0 0 8px;
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
}

.empty-body {
  margin: 0 0 16px;
  font-size: 13.5px;
  color: var(--text-secondary);
}

.inline-code {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-primary);
  background: var(--bg-raised);
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 1px 5px;
}

/* Detail header & toolbar */
.detail-header {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--border);
}

.detail-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.detail-heading {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.015em;
  color: var(--text-primary);
  word-break: break-word;
}

.detail-meta-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  color: var(--text-secondary);
  font-size: 12.5px;
}

.component-file {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-secondary);
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 1px 6px;
}

.toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 12px 0 16px;
}

.prompt-tray {
  margin-bottom: 18px;
  background: var(--bg-surface);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-md);
  overflow: hidden;
}

.prompt-tray-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
}

.code-block {
  margin: 0;
  padding: 12px;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-primary);
  background: var(--bg-canvas);
  white-space: pre-wrap;
  word-break: break-word;
  overflow-x: auto;
  max-height: 360px;
  overflow-y: auto;
}

/* Causal spine timeline */
.spine {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-left: 34px;
}

.spine::before {
  content: "";
  position: absolute;
  left: 11px;
  top: 12px;
  bottom: 12px;
  width: 1px;
  background: var(--border-strong);
}

.step {
  position: relative;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-left: 2px solid var(--border);
  border-radius: var(--radius-md);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.step.is-error {
  border-left-color: var(--ch-err);
}

.step-marker {
  position: absolute;
  left: -34px;
  top: 11px;
  width: 23px;
  height: 23px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  background: var(--bg-canvas);
  border: 1.5px solid var(--border-strong);
  color: var(--text-primary);
}

.step-marker.ch-ui {
  border-color: var(--ch-ui);
  color: var(--ch-ui);
}

.step-marker.ch-http {
  border-color: var(--ch-http-ok);
  color: var(--ch-http-ok);
}

.step-marker.ch-http.is-error {
  border-color: var(--ch-err);
  color: var(--ch-err);
}

.step-marker.ch-server {
  border-color: var(--ch-server);
  color: var(--ch-server);
}

.step-marker.ch-db {
  border-color: var(--ch-db);
  color: var(--ch-db);
}

.step-marker.ch-db.is-error {
  border-color: var(--ch-err);
  color: var(--ch-err);
}

.step-marker.ch-console {
  border-color: var(--ch-err);
  color: var(--ch-err);
}

.step-marker.ch-asset {
  border-color: var(--ch-asset);
  color: var(--ch-asset);
}

.step-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}

.step-spacer {
  flex: 1;
}

.step-message {
  font-family: var(--font-mono);
  font-size: 12.5px;
  color: var(--text-primary);
  white-space: pre-wrap;
  word-break: break-word;
}

.step-message.is-error {
  color: #fca5a5;
}

.http-url {
  font-family: var(--font-mono);
  font-size: 12.5px;
  color: var(--text-primary);
  word-break: break-all;
}

.chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.frames-list {
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-canvas);
  font-family: var(--font-mono);
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--text-secondary);
  overflow-x: auto;
}

.frame-line {
  white-space: pre;
}

.disclosure {
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-canvas);
  overflow: hidden;
}

.disclosure > summary {
  padding: 6px 10px;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
  cursor: pointer;
  user-select: none;
  list-style-position: inside;
}

.disclosure[open] > summary {
  border-bottom: 1px solid var(--border);
  color: var(--text-primary);
}

.kv-table {
  width: 100%;
  border-collapse: collapse;
  font-family: var(--font-mono);
  font-size: 11.5px;
}

.kv-table td {
  padding: 5px 10px;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
  word-break: break-word;
}

.kv-table tr:last-child td {
  border-bottom: 0;
}

.kv-key {
  width: 180px;
  color: var(--text-secondary);
}

.kv-val {
  color: var(--text-primary);
}

.kv-val.is-redacted {
  color: var(--ch-http-warn);
}

/* Errors view */
.errors-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 16px;
}

.errors-toolbar-left,
.errors-toolbar-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.error-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-width: 960px;
}

.error-card {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-left: 2px solid var(--ch-err);
  border-radius: var(--radius-md);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.error-card-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}

.error-card-summary {
  font-family: var(--font-mono);
  font-size: 12.5px;
  color: var(--text-primary);
  word-break: break-word;
}

.error-card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

/* Shortcuts hint */
.shortcuts-bar {
  margin-top: 24px;
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.kbd {
  font-family: var(--font-mono);
  font-size: 11px;
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
}

/* Toast */
.toast-container {
  position: fixed;
  right: 18px;
  bottom: 18px;
  z-index: 100;
  pointer-events: none;
}

.toast {
  background: var(--bg-raised);
  border: 1px solid var(--border-strong);
  color: var(--text-primary);
  padding: 8px 14px;
  border-radius: var(--radius-sm);
  font-size: 12.5px;
  font-weight: 500;
  opacity: 0;
  transform: translateY(8px) scale(0.96);
  transition: opacity 160ms var(--ease-out), transform 160ms var(--ease-out);
}

.toast.is-visible {
  opacity: 1;
  transform: translateY(0) scale(1);
  transition: opacity 220ms var(--ease-out), transform 220ms var(--ease-out);
}

.sr-copy-buffer {
  position: fixed;
  left: -9999px;
  top: 0;
  opacity: 0;
  pointer-events: none;
}

/* Hover polish only for fine pointers */
@media (hover: hover) and (pointer: fine) {
  .btn:not(:disabled):not(.btn-primary):hover,
  .open-app-link:hover {
    background: var(--bg-hover);
    border-color: var(--border-strong);
  }

  .btn-primary:not(:disabled):hover {
    filter: brightness(1.08);
  }

  .seg-btn:not(.is-active):hover {
    color: var(--text-primary);
  }

  .action-item:not(.is-selected):hover {
    background: var(--bg-hover);
  }

  .open-app-link:hover {
    text-decoration: none;
  }
}

/* Responsive layout */
@media (max-width: 820px) {
  .app-shell {
    height: auto;
    min-height: 100dvh;
    overflow: visible;
  }

  .topbar {
    height: auto;
    flex-wrap: wrap;
    padding: 8px 12px;
  }

  .target-chip {
    display: none;
  }

  .workspace {
    flex-direction: column;
    overflow: visible;
  }

  .sidebar {
    width: 100%;
    max-height: 290px;
    border-right: 0;
    border-bottom: 1px solid var(--border);
  }

  .detail-pane {
    padding: 16px 14px 32px;
    overflow: visible;
  }
}

/* Reduced motion */
@media (prefers-reduced-motion: reduce) {
  .status-pill.is-live .status-dot {
    animation: none;
  }

  .btn,
  .open-app-link,
  .seg-btn,
  .toast {
    transition-duration: 0ms;
  }

  .btn:active,
  .open-app-link:active,
  .seg-btn:active {
    transform: none;
  }

  .toast {
    transform: none;
  }

  .toast.is-visible {
    transform: none;
    transition: opacity 150ms ease;
  }
}
`;
}

export function generateUiScript(): string {
  return `(() => {
  "use strict";

  const root = document.getElementById("xray-app");
  if (!root) return;

  const targetOrigin = document.body.getAttribute("data-target-origin") || "";
  const SINCE_OPTIONS = [
    { label: "1m", seconds: 60 },
    { label: "5m", seconds: 300 },
    { label: "15m", seconds: 900 },
    { label: "1h", seconds: 3600 },
  ];

  const state = {
    view: "timeline",
    filterText: "",
    filterMode: "all",
    followLive: true,
    fullDetails: false,
    showPrompt: false,
    sinceSeconds: 300,
    sseStatus: "reconnecting",
    actions: [],
    stats: { eventCount: 0, actionCount: 0, fileBytes: 0 },
    selectedActionId: null,
    traceData: null,
    errorsData: { sinceSeconds: 300, totalGroups: 0, groups: [], formatted: "", reproPrompt: "" },
    confirmClear: false,
    copiedKey: null,
  };

  let refreshTimer = null;
  let clearConfirmTimer = null;
  let copiedTimer = null;
  let toastTimer = null;
  let traceRequestSeq = 0;
  let actionsRequestSeq = 0;
  let errorsRequestSeq = 0;
  let eventSource = null;

  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const key of Object.keys(props)) {
        const value = props[key];
        if (value === undefined || value === null || value === false) continue;
        if (key === "className") {
          node.className = String(value);
        } else if (key === "text") {
          node.textContent = String(value);
        } else if (key.startsWith("on") && typeof value === "function") {
          node.addEventListener(key.slice(2).toLowerCase(), value);
        } else if (key === "dataset" && typeof value === "object") {
          for (const dk of Object.keys(value)) {
            if (value[dk] !== undefined && value[dk] !== null) {
              node.dataset[dk] = String(value[dk]);
            }
          }
        } else if (value === true) {
          node.setAttribute(key, "");
        } else {
          node.setAttribute(key, String(value));
        }
      }
    }
    for (const child of children) {
      if (child === undefined || child === null || child === false) continue;
      if (Array.isArray(child)) {
        for (const nested of child) {
          if (nested === undefined || nested === null || nested === false) continue;
          node.appendChild(
            typeof nested === "string" || typeof nested === "number"
              ? document.createTextNode(String(nested))
              : nested,
          );
        }
      } else {
        node.appendChild(
          typeof child === "string" || typeof child === "number"
            ? document.createTextNode(String(child))
            : child,
        );
      }
    }
    return node;
  }

  function clearNode(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function createBrandIcon() {
    const svgNS = "http://www.w3.org/2000/svg";
    if (typeof document.createElementNS !== "function") {
      return el("span", { className: "brand-icon", text: "+" });
    }
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "brand-icon");

    const circle = document.createElementNS(svgNS, "circle");
    circle.setAttribute("cx", "12");
    circle.setAttribute("cy", "12");
    circle.setAttribute("r", "7");
    svg.appendChild(circle);

    const lines = [
      ["12", "2", "12", "6"],
      ["12", "18", "12", "22"],
      ["2", "12", "6", "12"],
      ["18", "12", "22", "12"],
    ];
    for (let i = 0; i < lines.length; i += 1) {
      const coords = lines[i];
      const line = document.createElementNS(svgNS, "line");
      line.setAttribute("x1", coords[0]);
      line.setAttribute("y1", coords[1]);
      line.setAttribute("x2", coords[2]);
      line.setAttribute("y2", coords[3]);
      svg.appendChild(line);
    }

    const dot = document.createElementNS(svgNS, "circle");
    dot.setAttribute("cx", "12");
    dot.setAttribute("cy", "12");
    dot.setAttribute("r", "1.75");
    dot.setAttribute("fill", "currentColor");
    dot.setAttribute("stroke", "none");
    svg.appendChild(dot);

    return svg;
  }

  function formatRelTime(ts) {
    const diffMs = Math.max(0, Date.now() - ts);
    if (diffMs < 100) return "0s ago";
    if (diffMs < 10000) return (diffMs / 1000).toFixed(1) + "s ago";
    if (diffMs < 60000) return Math.round(diffMs / 1000) + "s ago";
    if (diffMs < 3600000) return Math.round(diffMs / 60000) + "m ago";
    return Math.round(diffMs / 3600000) + "h ago";
  }

  function formatWindowLabel(seconds) {
    if (seconds < 60) return seconds + "s";
    if (seconds < 3600) return Math.round(seconds / 60) + "m";
    return Math.round(seconds / 3600) + "h";
  }

  function prettyBody(raw) {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return JSON.stringify(JSON.parse(trimmed), null, 2);
      } catch {
        return raw;
      }
    }
    return raw;
  }

  function statusBadgeClass(status) {
    if (status === 0 || status >= 500) return "badge badge-err badge-mono";
    if (status >= 400) return "badge badge-warn badge-mono";
    if (status >= 200 && status < 400) return "badge badge-ok badge-mono";
    return "badge badge-mono";
  }

  function categoryBadgeClass(category) {
    if (category === "http") return "badge badge-ok";
    if (category === "db") return "badge badge-db";
    if (category === "server") return "badge badge-server";
    if (category === "console") return "badge badge-err";
    if (category === "asset") return "badge badge-asset";
    return "badge badge-ui";
  }

  function getFilteredActions() {
    const q = state.filterText.trim().toLowerCase();
    return state.actions.filter((item) => {
      if (state.filterMode === "errors" && !item.hasErrors) {
        return false;
      }
      if (!q) return true;
      const haystack = [
        item.actionId,
        item.route || "",
        item.target || "",
        item.label || "",
        item.component || "",
        item.componentFile || "",
        item.failurePreview || "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }

  function showToast(message) {
    toastEl.textContent = message;
    toastEl.classList.add("is-visible");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.remove("is-visible");
    }, 2000);
  }

  async function copyText(text, keyLabel) {
    if (!text) {
      showToast("Nothing to copy yet");
      return;
    }
    let copied = false;
    if (
      typeof navigator !== "undefined" &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch {
        copied = false;
      }
    }
    if (!copied && typeof document.execCommand === "function") {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.className = "sr-copy-buffer";
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand("copy");
        document.body.removeChild(ta);
      } catch {
        copied = false;
      }
    }
    if (!copied) {
      showToast("Clipboard unavailable");
      return;
    }
    state.copiedKey = keyLabel;
    if (copiedTimer) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      state.copiedKey = null;
      renderDetail();
    }, 1800);
    showToast("Copied repro prompt");
    renderDetail();
  }

  // Static shell elements
  const timelineTabBtn = el("button", {
    type: "button",
    className: "seg-btn is-active",
    text: "Timeline",
    onClick: () => {
      state.view = "timeline";
      renderHeader();
      renderDetail();
    },
  });

  const errorsBadgeEl = el("span", { className: "count-pill", hidden: true });
  const errorsTabBtn = el(
    "button",
    {
      type: "button",
      className: "seg-btn",
      onClick: () => {
        state.view = "errors";
        renderHeader();
        renderDetail();
      },
    },
    "Errors",
    errorsBadgeEl,
  );

  const sseDotEl = el("span", { className: "status-dot" });
  const sseTextEl = el("span", { text: "Connecting" });
  const ssePillEl = el("span", { className: "status-pill is-reconnecting" }, sseDotEl, sseTextEl);

  const followBtn = el("button", {
    type: "button",
    className: "btn btn-sm btn-toggle is-active",
    text: "Follow live",
    "aria-pressed": "true",
    onClick: () => {
      state.followLive = !state.followLive;
      if (state.followLive && state.actions.length > 0) {
        const newest = state.actions[0].actionId;
        if (newest && newest !== state.selectedActionId) {
          state.selectedActionId = newest;
          void fetchTrace(newest);
          renderSidebar();
        }
      }
      renderHeader();
    },
  });

  const clearBtn = el("button", {
    type: "button",
    className: "btn btn-sm",
    text: "Clear",
    onClick: () => {
      if (!state.confirmClear) {
        state.confirmClear = true;
        renderHeader();
        if (clearConfirmTimer) clearTimeout(clearConfirmTimer);
        clearConfirmTimer = setTimeout(() => {
          state.confirmClear = false;
          renderHeader();
        }, 3000);
        return;
      }
      state.confirmClear = false;
      if (clearConfirmTimer) clearTimeout(clearConfirmTimer);
      renderHeader();
      void performClear();
    },
  });

  const topbar = el(
    "header",
    { className: "topbar" },
    el(
      "div",
      { className: "topbar-left" },
      el("div", { className: "brand" }, createBrandIcon(), el("span", { text: "xray" })),
      targetOrigin ? el("span", { className: "target-chip", text: targetOrigin }) : null,
      el("a", {
        className: "open-app-link",
        href: "/",
        target: "_blank",
        rel: "noopener",
        text: "Open app",
      }),
      el("nav", { className: "segmented", "aria-label": "Views" }, timelineTabBtn, errorsTabBtn),
    ),
    el("div", { className: "topbar-right" }, ssePillEl, followBtn, clearBtn),
  );

  const sidebarMetaEl = el("span", { className: "sidebar-meta", text: "0 actions" });
  const filterInputEl = el("input", {
    type: "search",
    className: "filter-input",
    placeholder: "Filter route, component, error...",
    "aria-label": "Filter actions",
    onInput: (ev) => {
      state.filterText = ev.target.value || "";
      renderSidebar();
    },
  });

  const filterAllBtn = el("button", {
    type: "button",
    className: "seg-btn seg-btn-compact is-active",
    text: "All",
    onClick: () => {
      state.filterMode = "all";
      renderSidebarControls();
      renderSidebar();
    },
  });

  const filterErrBtn = el("button", {
    type: "button",
    className: "seg-btn seg-btn-compact",
    text: "Errors",
    onClick: () => {
      state.filterMode = "errors";
      renderSidebarControls();
      renderSidebar();
    },
  });

  const actionListEl = el("div", {
    className: "action-list",
    role: "listbox",
    "aria-label": "Recorded actions",
  });

  const sidebar = el(
    "aside",
    { className: "sidebar" },
    el(
      "div",
      { className: "sidebar-header" },
      el("h2", { className: "sidebar-title", text: "Actions" }),
      sidebarMetaEl,
    ),
    el(
      "div",
      { className: "sidebar-controls" },
      filterInputEl,
      el("div", { className: "segmented", "aria-label": "Action filter" }, filterAllBtn, filterErrBtn),
    ),
    actionListEl,
  );

  const detailPaneEl = el("main", { className: "detail-pane" });
  const liveRegionEl = el("div", {
    className: "toast",
    role: "status",
    "aria-live": "polite",
  });
  const toastEl = liveRegionEl;

  root.appendChild(topbar);
  root.appendChild(el("div", { className: "workspace" }, sidebar, detailPaneEl));
  root.appendChild(el("div", { className: "toast-container" }, toastEl));

  function renderHeader() {
    timelineTabBtn.className = state.view === "timeline" ? "seg-btn is-active" : "seg-btn";
    errorsTabBtn.className = state.view === "errors" ? "seg-btn is-active" : "seg-btn";

    const errCount = state.errorsData ? state.errorsData.totalGroups : 0;
    if (errCount > 0) {
      errorsBadgeEl.hidden = false;
      errorsBadgeEl.textContent = String(errCount);
    } else {
      errorsBadgeEl.hidden = true;
      errorsBadgeEl.textContent = "";
    }

    if (state.sseStatus === "live") {
      ssePillEl.className = "status-pill is-live";
      sseTextEl.textContent = "Live";
    } else if (state.sseStatus === "offline") {
      ssePillEl.className = "status-pill is-offline";
      sseTextEl.textContent = "Offline";
    } else {
      ssePillEl.className = "status-pill is-reconnecting";
      sseTextEl.textContent = "Reconnecting";
    }

    followBtn.className = state.followLive
      ? "btn btn-sm btn-toggle is-active"
      : "btn btn-sm btn-toggle";
    followBtn.setAttribute("aria-pressed", state.followLive ? "true" : "false");

    clearBtn.textContent = state.confirmClear ? "Confirm clear" : "Clear";
    clearBtn.className = state.confirmClear ? "btn btn-sm btn-danger-confirm" : "btn btn-sm";
  }

  function renderSidebarControls() {
    filterAllBtn.className =
      state.filterMode === "all"
        ? "seg-btn seg-btn-compact is-active"
        : "seg-btn seg-btn-compact";
    filterErrBtn.className =
      state.filterMode === "errors"
        ? "seg-btn seg-btn-compact is-active"
        : "seg-btn seg-btn-compact";
  }

  function selectAction(actionId, manual) {
    if (!actionId) return;
    if (manual) {
      const newest = state.actions.length > 0 ? state.actions[0].actionId : null;
      state.followLive = actionId === newest;
    }
    state.selectedActionId = actionId;
    state.view = "timeline";
    renderHeader();
    renderSidebar();
    void fetchTrace(actionId);
  }

  function renderSidebar() {
    const filtered = getFilteredActions();
    const totalEvents = state.stats ? state.stats.eventCount : 0;
    const actionLabel = state.actions.length === 1 ? "action" : "actions";
    const eventLabel = totalEvents === 1 ? "event" : "events";
    sidebarMetaEl.textContent =
      state.actions.length + " " + actionLabel + ", " + totalEvents + " " + eventLabel;

    clearNode(actionListEl);

    if (filtered.length === 0) {
      const msg =
        state.actions.length === 0
          ? "No actions yet. Interact with the proxied app."
          : "No actions match the current filter.";
      actionListEl.appendChild(el("div", { className: "sidebar-empty", text: msg }));
      return;
    }

    for (let i = 0; i < filtered.length; i += 1) {
      const item = filtered[i];
      const isSelected = item.actionId === state.selectedActionId;
      const cls =
        "action-item" +
        (item.hasErrors ? " has-error" : "") +
        (isSelected ? " is-selected" : "");

      const primaryParts = [];
      if (item.component) {
        primaryParts.push(el("span", { className: "badge badge-component", text: item.component }));
      }
      const targetText = item.label
        ? (item.target ? item.target + ' "' + item.label + '"' : item.label)
        : item.target || item.route || item.actionType;
      primaryParts.push(el("span", { className: "action-target-text", text: targetText }));

      const statusBadge =
        item.maxHttpStatus !== undefined
          ? el("span", {
              className: statusBadgeClass(item.maxHttpStatus),
              text: item.maxHttpStatus > 0 ? String(item.maxHttpStatus) : "ERR",
            })
          : null;

      const errPill =
        item.errorCount > 0
          ? el("span", {
              className: "badge badge-err",
              text: item.errorCount + (item.errorCount === 1 ? " err" : " errs"),
            })
          : null;

      const secondaryText = item.failurePreview
        ? item.failurePreview
        : (item.route || "/") + " (" + item.stepCount + (item.stepCount === 1 ? " step)" : " steps)");

      const btn = el(
        "button",
        {
          type: "button",
          role: "option",
          "aria-selected": isSelected ? "true" : "false",
          className: cls,
          onClick: () => selectAction(item.actionId, true),
        },
        el(
          "div",
          { className: "action-row-top" },
          el(
            "div",
            { className: "action-row-left" },
            el("span", { className: "action-id", text: item.actionId }),
            statusBadge,
            errPill,
          ),
          el(
            "div",
            { className: "action-row-right" },
            el("span", {
              className: "age-text",
              dataset: { ts: String(item.startedAt) },
              text: formatRelTime(item.startedAt),
            }),
          ),
        ),
        el("div", { className: "action-primary" }, primaryParts),
        el("div", {
          className: item.failurePreview ? "action-secondary is-error" : "action-secondary",
          text: secondaryText,
        }),
      );

      actionListEl.appendChild(btn);
    }
  }

  function renderHeadersTable(headers) {
    const keys = headers ? Object.keys(headers) : [];
    if (keys.length === 0) return null;
    const rows = keys.map((k) => {
      const val = String(headers[k]);
      const redacted = val.includes("[REDACTED]");
      return el(
        "tr",
        null,
        el("td", { className: "kv-key", text: k }),
        el("td", { className: redacted ? "kv-val is-redacted" : "kv-val", text: val }),
      );
    });
    return el("table", { className: "kv-table" }, el("tbody", null, rows));
  }

  function renderFramesBlock(frames) {
    if (!Array.isArray(frames) || frames.length === 0) return null;
    const visibleCount = state.fullDetails ? frames.length : Math.min(3, frames.length);
    const visible = frames.slice(0, visibleCount);
    const extra = frames.slice(visibleCount);

    const container = el(
      "div",
      null,
      el(
        "div",
        { className: "frames-list" },
        visible.map((line) => el("div", { className: "frame-line", text: line })),
      ),
    );

    if (extra.length > 0) {
      container.appendChild(
        el(
          "details",
          { className: "disclosure" },
          el("summary", { text: "Show all " + frames.length + " stack frames" }),
          el(
            "div",
            { className: "frames-list" },
            frames.map((line) => el("div", { className: "frame-line", text: line })),
          ),
        ),
      );
    }
    return container;
  }

  function renderStepCard(step) {
    const ev = step.event;
    const isErr =
      (ev.kind === "http" && (ev.status >= 400 || ev.status === 0 || Boolean(ev.error))) ||
      (ev.kind === "db_query" && Boolean(ev.error)) ||
      (ev.kind === "server_log" && ev.level === "error") ||
      ev.kind === "console_error" ||
      ev.kind === "asset_error";

    const markerCls =
      "step-marker ch-" + step.channel + (isErr ? " is-error" : "");
    const stepCls = "step" + (isErr ? " is-error" : "");

    const headItems = [
      el("span", { className: categoryBadgeClass(step.channel), text: step.channel }),
    ];
    const bodyItems = [];

    if (ev.kind === "ui_action") {
      headItems.push(el("span", { className: "badge", text: ev.actionType }));
      if (ev.component) {
        headItems.push(el("span", { className: "badge badge-component", text: ev.component }));
      }
      const descParts = [];
      if (ev.target) descParts.push(ev.target);
      if (ev.label) descParts.push('"' + ev.label + '"');
      if (descParts.length > 0) {
        bodyItems.push(el("div", { className: "step-message", text: descParts.join(" ") }));
      }
      const metaChips = [];
      if (ev.route) {
        metaChips.push(el("span", { className: "badge badge-mono", text: ev.route }));
      }
      if (ev.componentFile) {
        metaChips.push(el("span", { className: "component-file", text: ev.componentFile }));
      }
      if (metaChips.length > 0) {
        bodyItems.push(el("div", { className: "chip-row" }, metaChips));
      }
    } else if (ev.kind === "http") {
      const statusText = ev.status > 0 ? String(ev.status) : "ERR";
      headItems.push(el("span", { className: "badge badge-mono", text: String(ev.method).toUpperCase() }));
      headItems.push(el("span", { className: statusBadgeClass(ev.status), text: statusText }));
      headItems.push(el("span", { className: "age-text", text: ev.durationMs + "ms" }));
      bodyItems.push(el("div", { className: "http-url", text: ev.url }));
      if (ev.error) {
        bodyItems.push(el("div", { className: "step-message is-error", text: ev.error }));
      }

      const redactedKeys = [];
      if (ev.reqHeaders) {
        for (const k of Object.keys(ev.reqHeaders)) {
          if (String(ev.reqHeaders[k]).includes("[REDACTED]")) {
            redactedKeys.push(k);
          }
        }
      }
      if (redactedKeys.length > 0) {
        bodyItems.push(
          el(
            "div",
            { className: "chip-row" },
            redactedKeys.map((k) =>
              el("span", { className: "badge badge-redacted", text: k + ": [REDACTED]" }),
            ),
          ),
        );
      }

      const openByDefault = isErr || state.fullDetails;
      if (ev.reqBody) {
        bodyItems.push(
          el(
            "details",
            { className: "disclosure", open: openByDefault },
            el("summary", { text: "Request body" }),
            el("pre", { className: "code-block", text: prettyBody(ev.reqBody) }),
          ),
        );
      }
      if (ev.resBody) {
        bodyItems.push(
          el(
            "details",
            { className: "disclosure", open: openByDefault },
            el("summary", { text: "Response body" }),
            el("pre", { className: "code-block", text: prettyBody(ev.resBody) }),
          ),
        );
      }
      const reqHeaderTable = renderHeadersTable(ev.reqHeaders);
      const resHeaderTable = renderHeadersTable(ev.resHeaders);
      if (reqHeaderTable) {
        bodyItems.push(
          el(
            "details",
            { className: "disclosure", open: state.fullDetails },
            el("summary", { text: "Request headers" }),
            reqHeaderTable,
          ),
        );
      }
      if (resHeaderTable) {
        bodyItems.push(
          el(
            "details",
            { className: "disclosure", open: state.fullDetails },
            el("summary", { text: "Response headers" }),
            resHeaderTable,
          ),
        );
      }
    } else if (ev.kind === "db_query") {
      headItems.push(el("span", { className: "badge badge-mono", text: ev.engine }));
      if (ev.model && ev.operation) {
        headItems.push(
          el("span", { className: "badge badge-component", text: ev.model + "." + ev.operation }),
        );
      }
      const dbStatusText = ev.error ? "ERROR" : ev.slow ? "SLOW" : "OK";
      const dbStatusClass = ev.error
        ? "badge badge-err badge-mono"
        : ev.slow
          ? "badge badge-warn badge-mono"
          : "badge badge-ok badge-mono";
      headItems.push(el("span", { className: dbStatusClass, text: dbStatusText }));
      if (ev.errorCode) {
        headItems.push(el("span", { className: "badge badge-err badge-mono", text: ev.errorCode }));
      }
      headItems.push(el("span", { className: "age-text", text: ev.durationMs + "ms" }));
      if (typeof ev.rowCount === "number" && !ev.error) {
        headItems.push(
          el("span", {
            className: "age-text",
            text: ev.rowCount + (ev.rowCount === 1 ? " row" : " rows"),
          }),
        );
      }
      if (Array.isArray(ev.paramTypes) && ev.paramTypes.length > 0) {
        const paramChips = [el("span", { className: "age-text", text: "params:" })];
        for (const t of ev.paramTypes) {
          paramChips.push(el("span", { className: "badge badge-mono", text: t }));
        }
        bodyItems.push(el("div", { className: "chip-row" }, paramChips));
      }
      bodyItems.push(el("pre", { className: "code-block", text: ev.sql }));
      if (ev.error) {
        bodyItems.push(el("div", { className: "step-message is-error", text: ev.error }));
      }
    } else if (ev.kind === "server_log") {
      headItems.push(el("span", { className: "badge badge-mono", text: ev.category }));
      headItems.push(el("span", { className: "badge badge-mono", text: ev.stream }));
      bodyItems.push(
        el("div", {
          className: ev.level === "error" ? "step-message is-error" : "step-message",
          text: ev.message,
        }),
      );
      const frames = renderFramesBlock(ev.frames);
      if (frames) bodyItems.push(frames);
    } else if (ev.kind === "console_error") {
      headItems.push(el("span", { className: "badge badge-mono", text: ev.source }));
      bodyItems.push(el("div", { className: "step-message is-error", text: ev.message }));
      const frames = renderFramesBlock(ev.stack);
      if (frames) bodyItems.push(frames);
    } else if (ev.kind === "asset_error") {
      if (ev.tagName) {
        headItems.push(el("span", { className: "badge badge-mono", text: ev.tagName }));
      }
      headItems.push(
        el("span", {
          className: "badge badge-err badge-mono",
          text: ev.status !== undefined ? String(ev.status) : "ERR",
        }),
      );
      bodyItems.push(el("div", { className: "step-message is-error", text: ev.url }));
    }

    if (step.timeCorrelated) {
      headItems.push(el("span", { className: "badge", text: "time-correlated" }));
    }

    headItems.push(el("span", { className: "step-spacer" }));
    headItems.push(
      el("span", {
        className: "age-text",
        dataset: { ts: String(step.ts) },
        text: formatRelTime(step.ts),
      }),
    );

    return el(
      "article",
      { className: stepCls },
      el("span", { className: markerCls, text: String(step.order) }),
      el("div", { className: "step-head" }, headItems),
      bodyItems,
    );
  }

  function renderShortcutsBar() {
    return el(
      "div",
      { className: "shortcuts-bar" },
      el("span", null, el("span", { className: "kbd", text: "j" }), " / ", el("span", { className: "kbd", text: "k" }), " navigate"),
      el("span", null, el("span", { className: "kbd", text: "c" }), " copy prompt"),
      el("span", null, el("span", { className: "kbd", text: "f" }), " full details"),
      el("span", null, el("span", { className: "kbd", text: "p" }), " preview prompt"),
      el("span", null, el("span", { className: "kbd", text: "e" }), " errors"),
      el("span", null, el("span", { className: "kbd", text: "/" }), " filter"),
    );
  }

  function renderTimelineView() {
    const data = state.traceData;
    if (!data || !data.trace) {
      const originLabel = targetOrigin || window.location.origin;
      detailPaneEl.appendChild(
        el(
          "section",
          { className: "empty-state" },
          el("h1", { className: "empty-title", text: "No actions recorded yet" }),
          el(
            "p",
            { className: "empty-body" },
            "Open your proxied app at ",
            el("span", { className: "inline-code", text: window.location.origin }),
            " (proxying ",
            el("span", { className: "inline-code", text: originLabel }),
            ") and click a button or submit a form. Steps appear here live.",
          ),
          el("a", {
            className: "btn btn-primary",
            href: "/",
            target: "_blank",
            rel: "noopener",
            text: "Open app",
          }),
        ),
      );
      detailPaneEl.appendChild(renderShortcutsBar());
      return;
    }

    const trace = data.trace;
    const action = trace.action;
    const headingParts = [];
    if (action) {
      headingParts.push(action.actionType);
      if (action.target) headingParts.push(action.target);
      if (action.label) headingParts.push('"' + action.label + '"');
    } else {
      headingParts.push("Action " + trace.actionId);
    }

    const metaRow = [];
    if (action && action.component) {
      metaRow.push(el("span", { className: "badge badge-component", text: action.component }));
    }
    if (action && action.componentFile) {
      metaRow.push(el("span", { className: "component-file", text: action.componentFile }));
    }
    if (action && action.route) {
      metaRow.push(el("span", { className: "badge badge-mono", text: action.route }));
    }
    metaRow.push(
      el("span", {
        className: "age-text",
        dataset: { ts: String(trace.startedAt) },
        text: formatRelTime(trace.startedAt),
      }),
    );

    const isCopied = state.copiedKey === "trace";
    const copyBtn = el("button", {
      type: "button",
      className: isCopied ? "btn btn-primary is-copied" : "btn btn-primary",
      text: isCopied ? "Copied" : "Copy repro prompt",
      onClick: () => void copyText(data.reproPrompt || "", "trace"),
    });

    const fullBtn = el("button", {
      type: "button",
      className: state.fullDetails ? "btn btn-toggle is-active" : "btn btn-toggle",
      text: "Full details",
      "aria-pressed": state.fullDetails ? "true" : "false",
      onClick: () => {
        state.fullDetails = !state.fullDetails;
        void fetchTrace(trace.actionId);
      },
    });

    const previewBtn = el("button", {
      type: "button",
      className: state.showPrompt ? "btn btn-toggle is-active" : "btn btn-toggle",
      text: "Preview prompt",
      "aria-pressed": state.showPrompt ? "true" : "false",
      onClick: () => {
        state.showPrompt = !state.showPrompt;
        renderDetail();
      },
    });

    detailPaneEl.appendChild(
      el(
        "header",
        { className: "detail-header" },
        el(
          "div",
          { className: "detail-title-row" },
          el("span", { className: "badge badge-ui badge-mono", text: trace.actionId }),
          el("h1", { className: "detail-heading", text: headingParts.join(" ") }),
        ),
        el("div", { className: "detail-meta-row" }, metaRow),
      ),
    );

    detailPaneEl.appendChild(el("div", { className: "toolbar" }, copyBtn, fullBtn, previewBtn));

    if (state.showPrompt) {
      detailPaneEl.appendChild(
        el(
          "section",
          { className: "prompt-tray" },
          el(
            "div",
            { className: "prompt-tray-header" },
            el("span", { text: "Repro prompt (Markdown)" }),
            el("button", {
              type: "button",
              className: "btn btn-sm",
              text: "Close",
              onClick: () => {
                state.showPrompt = false;
                renderDetail();
              },
            }),
          ),
          el("pre", { className: "code-block", text: data.reproPrompt || "" }),
        ),
      );
    }

    const spine = el(
      "section",
      { className: "spine", "aria-label": "Causal trace timeline" },
      trace.steps.map((step) => renderStepCard(step)),
    );
    detailPaneEl.appendChild(spine);
    detailPaneEl.appendChild(renderShortcutsBar());
  }

  function renderErrorsView() {
    const data = state.errorsData;
    const windowBtns = SINCE_OPTIONS.map((opt) =>
      el("button", {
        type: "button",
        className:
          state.sinceSeconds === opt.seconds
            ? "seg-btn seg-btn-compact is-active"
            : "seg-btn seg-btn-compact",
        text: opt.label,
        onClick: () => {
          state.sinceSeconds = opt.seconds;
          void fetchErrors();
        },
      }),
    );

    const isCopied = state.copiedKey === "errors";
    const copyBtn = el("button", {
      type: "button",
      className: isCopied ? "btn btn-primary is-copied" : "btn btn-primary",
      text: isCopied ? "Copied" : "Copy errors prompt",
      disabled: !data || data.groups.length === 0,
      onClick: () => void copyText(data.reproPrompt || "", "errors"),
    });

    const groupNoun = data.totalGroups === 1 ? "group" : "groups";
    detailPaneEl.appendChild(
      el(
        "div",
        { className: "errors-toolbar" },
        el(
          "div",
          { className: "errors-toolbar-left" },
          el("h1", { className: "detail-heading", text: "Errors" }),
          el("span", {
            className: "badge badge-mono",
            text: data.totalGroups + " unique " + groupNoun,
          }),
          el("div", { className: "segmented", "aria-label": "Lookback window" }, windowBtns),
        ),
        el("div", { className: "errors-toolbar-right" }, copyBtn),
      ),
    );

    if (!data.groups || data.groups.length === 0) {
      detailPaneEl.appendChild(
        el(
          "section",
          { className: "empty-state" },
          el("h2", { className: "empty-title", text: "Clean window" }),
          el("p", {
            className: "empty-body",
            text: "No runtime errors in the last " + formatWindowLabel(state.sinceSeconds) + ".",
          }),
        ),
      );
      detailPaneEl.appendChild(renderShortcutsBar());
      return;
    }

    const list = el("div", { className: "error-list" });
    for (let i = 0; i < data.groups.length; i += 1) {
      const group = data.groups[i];
      list.appendChild(
        el(
          "article",
          { className: "error-card" },
          el(
            "div",
            { className: "error-card-head" },
            el("span", { className: "badge badge-err badge-mono", text: "×" + group.count }),
            el("span", { className: categoryBadgeClass(group.category), text: group.category }),
            el("span", {
              className: "age-text",
              dataset: { ts: String(group.lastSeenTs) },
              text: formatRelTime(group.lastSeenTs),
            }),
          ),
          el("div", { className: "error-card-summary", text: group.summary }),
          el(
            "div",
            { className: "error-card-foot" },
            group.location
              ? el("span", { className: "component-file", text: group.location })
              : el("span"),
            group.latestActionId
              ? el("button", {
                  type: "button",
                  className: "btn btn-sm",
                  text: "Inspect action " + group.latestActionId,
                  onClick: () => selectAction(group.latestActionId, true),
                })
              : null,
          ),
        ),
      );
    }

    detailPaneEl.appendChild(list);
    detailPaneEl.appendChild(renderShortcutsBar());
  }

  function renderDetail() {
    clearNode(detailPaneEl);
    if (state.view === "errors") {
      renderErrorsView();
    } else {
      renderTimelineView();
    }
  }

  async function fetchActions() {
    const seq = ++actionsRequestSeq;
    try {
      const res = await fetch("/__xray/api/actions?limit=100", { cache: "no-store" });
      if (!res.ok) return;
      const payload = await res.json();
      if (seq !== actionsRequestSeq) return;

      const prevNewest = state.actions.length > 0 ? state.actions[0].actionId : null;
      state.actions = Array.isArray(payload.actions) ? payload.actions : [];
      if (payload.stats) state.stats = payload.stats;

      const nextNewest = state.actions.length > 0 ? state.actions[0].actionId : null;
      const stillExists = state.actions.some((a) => a.actionId === state.selectedActionId);

      if (!state.selectedActionId || !stillExists) {
        state.selectedActionId = nextNewest;
      } else if (state.followLive && nextNewest && nextNewest !== prevNewest) {
        state.selectedActionId = nextNewest;
      }

      renderHeader();
      renderSidebar();
      if (state.selectedActionId) {
        await fetchTrace(state.selectedActionId);
      } else {
        state.traceData = null;
        renderDetail();
      }
    } catch {
      // Transient fetch errors will recover on next SSE event or reconnect.
    }
  }

  async function fetchTrace(actionId) {
    const seq = ++traceRequestSeq;
    try {
      const params = new URLSearchParams();
      if (actionId) params.set("actionId", actionId);
      if (state.fullDetails) {
        params.set("full", "1");
        params.set("includeBodies", "1");
      }
      const res = await fetch("/__xray/api/trace?" + params.toString(), { cache: "no-store" });
      if (!res.ok) return;
      const payload = await res.json();
      if (seq !== traceRequestSeq) return;
      state.traceData = payload;
      if (state.view === "timeline") {
        renderDetail();
      }
    } catch {
      // Ignore transient error.
    }
  }

  async function fetchErrors() {
    const seq = ++errorsRequestSeq;
    try {
      const params = new URLSearchParams();
      params.set("since", String(state.sinceSeconds));
      params.set("limit", "25");
      const res = await fetch("/__xray/api/errors?" + params.toString(), { cache: "no-store" });
      if (!res.ok) return;
      const payload = await res.json();
      if (seq !== errorsRequestSeq) return;
      state.errorsData = payload;
      renderHeader();
      if (state.view === "errors") {
        renderDetail();
      }
    } catch {
      // Ignore transient error.
    }
  }

  async function performClear() {
    try {
      const res = await fetch("/__xray/api/clear", { method: "POST" });
      if (!res.ok) {
        showToast("Failed to clear store");
        return;
      }
      resetLocalData();
      showToast("Event store cleared");
    } catch {
      showToast("Failed to clear store");
    }
  }

  function resetLocalData() {
    state.actions = [];
    state.stats = { eventCount: 0, actionCount: 0, fileBytes: 0 };
    state.selectedActionId = null;
    state.traceData = null;
    state.errorsData = {
      sinceSeconds: state.sinceSeconds,
      totalGroups: 0,
      groups: [],
      formatted: "",
      reproPrompt: "",
    };
    renderHeader();
    renderSidebar();
    renderDetail();
  }

  function scheduleRefresh() {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      void fetchActions();
      void fetchErrors();
    }, 60);
  }

  function connectStream() {
    if (typeof EventSource === "undefined") {
      state.sseStatus = "offline";
      renderHeader();
      return;
    }
    try {
      if (eventSource) {
        eventSource.close();
      }
      eventSource = new EventSource("/__xray/api/stream");
      eventSource.addEventListener("ready", (ev) => {
        state.sseStatus = "live";
        try {
          const data = JSON.parse(ev.data);
          if (data && data.stats) state.stats = data.stats;
        } catch {
          // Ignore malformed ready payload.
        }
        renderHeader();
        renderSidebar();
      });
      eventSource.addEventListener("events", () => {
        scheduleRefresh();
      });
      eventSource.addEventListener("sync", () => {
        scheduleRefresh();
      });
      eventSource.addEventListener("cleared", () => {
        resetLocalData();
        showToast("Event store cleared");
      });
      eventSource.onerror = () => {
        state.sseStatus = "reconnecting";
        renderHeader();
      };
    } catch {
      state.sseStatus = "offline";
      renderHeader();
    }
  }

  function isEditableTarget(target) {
    if (!target || typeof target.tagName !== "string") return false;
    const tag = target.tagName.toLowerCase();
    return tag === "input" || tag === "textarea" || tag === "select" || Boolean(target.isContentEditable);
  }

  document.addEventListener("keydown", (ev) => {
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (ev.key === "Escape") {
      if (document.activeElement === filterInputEl) {
        filterInputEl.blur();
      } else if (state.showPrompt) {
        state.showPrompt = false;
        renderDetail();
      }
      return;
    }
    if (isEditableTarget(ev.target)) return;

    if (ev.key === "/") {
      ev.preventDefault();
      filterInputEl.focus();
      return;
    }
    if (ev.key === "j" || ev.key === "ArrowDown") {
      const filtered = getFilteredActions();
      if (filtered.length === 0) return;
      ev.preventDefault();
      const idx = filtered.findIndex((a) => a.actionId === state.selectedActionId);
      const nextIdx = idx < 0 ? 0 : Math.min(filtered.length - 1, idx + 1);
      selectAction(filtered[nextIdx].actionId, true);
      return;
    }
    if (ev.key === "k" || ev.key === "ArrowUp") {
      const filtered = getFilteredActions();
      if (filtered.length === 0) return;
      ev.preventDefault();
      const idx = filtered.findIndex((a) => a.actionId === state.selectedActionId);
      const prevIdx = idx <= 0 ? 0 : idx - 1;
      selectAction(filtered[prevIdx].actionId, true);
      return;
    }
    if (ev.key === "c") {
      if (state.view === "errors") {
        void copyText(state.errorsData ? state.errorsData.reproPrompt || "" : "", "errors");
      } else {
        void copyText(state.traceData ? state.traceData.reproPrompt || "" : "", "trace");
      }
      return;
    }
    if (ev.key === "f") {
      if (state.selectedActionId) {
        state.fullDetails = !state.fullDetails;
        void fetchTrace(state.selectedActionId);
      }
      return;
    }
    if (ev.key === "p") {
      state.showPrompt = !state.showPrompt;
      renderDetail();
      return;
    }
    if (ev.key === "e") {
      state.view = state.view === "errors" ? "timeline" : "errors";
      renderHeader();
      renderDetail();
    }
  });

  if (typeof setInterval === "function") {
    const relTimer = setInterval(() => {
      if (typeof document.querySelectorAll !== "function") return;
      const nodes = document.querySelectorAll("[data-ts]");
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        const ts = Number(node.getAttribute("data-ts"));
        if (Number.isFinite(ts) && ts > 0) {
          node.textContent = formatRelTime(ts);
        }
      }
    }, 10000);
    if (relTimer && typeof relTimer.unref === "function") {
      relTimer.unref();
    }
  }

  renderHeader();
  renderSidebarControls();
  renderSidebar();
  renderDetail();
  void fetchActions();
  void fetchErrors();
  connectStream();
})();
`;
}
