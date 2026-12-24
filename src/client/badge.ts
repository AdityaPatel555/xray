export const BADGE_JS_PATH = "/__xray/badge.js";
export const BADGE_CSS_PATH = "/__xray/badge.css";
export const BADGE_HOST_TAG = "xray-badge";
export const BADGE_HOST_ID = "__xray-badge-host";

const DEFAULT_UI_PATH = "/__xray/ui";
const DEFAULT_API_PREFIX = "/__xray/api/";
const DEFAULT_SINCE_SECONDS = 300;

export interface BadgeScriptOptions {
  uiPath?: string;
  cssPath?: string;
  apiPrefix?: string;
  sinceSeconds?: number;
}

export function generateBadgeCss(): string {
  return `:host {
  all: initial !important;
  --xb-bg: #151b23;
  --xb-bg-raised: #1b232e;
  --xb-bg-hover: #232e3d;
  --xb-border: #2b384a;
  --xb-border-strong: #3a4b63;
  --xb-text: #e6edf5;
  --xb-text-muted: #8e9eb3;
  --xb-text-dim: #66778d;
  --xb-accent: #38bdf8;
  --xb-ok: #34d399;
  --xb-warn: #fbbf24;
  --xb-err: #f87171;
  --xb-err-text: #fca5a5;
  --xb-err-soft: rgba(248, 113, 113, 0.16);
  --xb-err-border: rgba(248, 113, 113, 0.42);
  --xb-ok-soft: rgba(52, 211, 153, 0.14);
  --xb-warn-soft: rgba(251, 191, 36, 0.14);
  --xb-server: #c084fc;
  --xb-server-soft: rgba(192, 132, 252, 0.14);
  --xb-db: #2dd4bf;
  --xb-db-soft: rgba(45, 212, 191, 0.14);
  --xb-asset: #fb923c;
  --xb-asset-soft: rgba(251, 146, 60, 0.14);
  --xb-ease-out: cubic-bezier(0.23, 1, 0.32, 1);
  --xb-font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  --xb-font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  position: fixed !important;
  right: 16px !important;
  bottom: 16px !important;
  right: max(16px, env(safe-area-inset-right)) !important;
  bottom: max(16px, env(safe-area-inset-bottom)) !important;
  z-index: 2147483647 !important;
  display: block !important;
  pointer-events: none !important;
  color-scheme: dark;
  font-family: var(--xb-font-sans);
  font-size: 12px;
  line-height: 1.4;
  color: var(--xb-text);
  -webkit-font-smoothing: antialiased;
}

@media print {
  :host {
    display: none !important;
  }
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

[hidden] {
  display: none !important;
}

button,
a {
  font: inherit;
  color: inherit;
  text-decoration: none;
}

button:focus-visible,
a:focus-visible {
  outline: 2px solid var(--xb-accent);
  outline-offset: 2px;
}

.xb-shell {
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
}

.xb-sr-only {
  position: fixed;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}

.xb-copy-buffer {
  position: fixed;
  left: -9999px;
  top: 0;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}

.xb-bar {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 4px;
  background: var(--xb-bg);
  border: 1px solid var(--xb-border);
  border-radius: 10px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.38), 0 1px 2px rgba(0, 0, 0, 0.25);
  transition: border-color 140ms ease;
}

.xb-bar.has-errors {
  border-color: var(--xb-err-border);
}

.xb-sep {
  width: 1px;
  height: 18px;
  margin: 0 2px;
  background: var(--xb-border);
  flex-shrink: 0;
}

.xb-status-btn,
.xb-action-btn,
.xb-icon-btn,
.xb-collapsed-btn,
.xb-popover-copy,
.xb-popover-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--xb-text);
  border-radius: 7px;
  cursor: pointer;
  white-space: nowrap;
  user-select: none;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease, transform 120ms var(--xb-ease-out);
}

.xb-status-btn {
  height: 28px;
  padding: 0 8px;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.xb-action-btn {
  height: 28px;
  padding: 0 8px;
  font-size: 12px;
  font-weight: 500;
  color: var(--xb-text-muted);
}

.xb-copy-btn.is-copied {
  color: var(--xb-ok);
  background: var(--xb-ok-soft);
}

.xb-copy-btn.is-empty {
  color: var(--xb-warn);
  background: var(--xb-warn-soft);
}

.xb-copy-btn.is-error {
  color: var(--xb-err-text);
  background: var(--xb-err-soft);
}

.xb-icon-btn {
  width: 26px;
  height: 26px;
  padding: 0;
  color: var(--xb-text-muted);
}

.xb-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.xb-brand-icon {
  color: var(--xb-accent);
}

.xb-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--xb-text-dim);
  flex-shrink: 0;
}

.xb-dot.is-ok {
  background: var(--xb-ok);
}

.xb-dot.is-warn {
  background: var(--xb-warn);
}

.xb-dot.is-err {
  background: var(--xb-err);
}

.xb-dot.is-offline {
  background: var(--xb-text-dim);
}

.xb-count {
  font-family: var(--xb-font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  font-weight: 500;
  padding: 1px 6px;
  border-radius: 999px;
  color: var(--xb-text-muted);
  background: var(--xb-bg-raised);
  border: 1px solid var(--xb-border);
}

.xb-count.has-errors {
  color: var(--xb-err-text);
  background: var(--xb-err-soft);
  border-color: var(--xb-err-border);
}

.xb-collapsed-btn {
  position: relative;
  width: 36px;
  height: 36px;
  padding: 0;
  background: var(--xb-bg);
  border: 1px solid var(--xb-border);
  border-radius: 10px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.38), 0 1px 2px rgba(0, 0, 0, 0.25);
}

.xb-collapsed-btn.has-errors {
  border-color: var(--xb-err-border);
}

.xb-pip {
  position: absolute;
  top: -5px;
  right: -5px;
  min-width: 17px;
  height: 17px;
  padding: 0 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  font-family: var(--xb-font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 10px;
  font-weight: 600;
  line-height: 1;
  color: #120808;
  background: var(--xb-err);
  border: 1.5px solid var(--xb-bg);
}

.xb-popover {
  width: 320px;
  max-width: calc(100vw - 32px);
  background: var(--xb-bg);
  border: 1px solid var(--xb-border-strong);
  border-radius: 10px;
  box-shadow: 0 16px 38px rgba(0, 0, 0, 0.5), 0 2px 6px rgba(0, 0, 0, 0.28);
  overflow: hidden;
  transform-origin: bottom right;
  opacity: 0;
  transform: translateY(4px) scale(0.96);
  pointer-events: none;
  transition: opacity 160ms var(--xb-ease-out), transform 160ms var(--xb-ease-out);
}

.xb-popover.is-open {
  opacity: 1;
  transform: translateY(0) scale(1);
  pointer-events: auto;
}

.xb-popover-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 10px;
  background: var(--xb-bg-raised);
  border-bottom: 1px solid var(--xb-border);
}

.xb-popover-title-wrap {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.xb-popover-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--xb-text);
  white-space: nowrap;
}

.xb-popover-body {
  max-height: 240px;
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.xb-empty {
  padding: 14px 8px;
  text-align: center;
  color: var(--xb-text-muted);
  font-size: 12px;
}

.xb-err-item {
  padding: 7px 8px;
  border-radius: 7px;
  background: var(--xb-bg-raised);
  border: 1px solid var(--xb-border);
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.xb-err-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.xb-cat {
  font-family: var(--xb-font-mono);
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 5px;
  border-radius: 4px;
  color: var(--xb-text-muted);
  background: var(--xb-bg-hover);
}

.xb-cat-http {
  color: var(--xb-err-text);
  background: var(--xb-err-soft);
}

.xb-cat-server {
  color: var(--xb-server);
  background: var(--xb-server-soft);
}

.xb-cat-db {
  color: var(--xb-db);
  background: var(--xb-db-soft);
}

.xb-cat-console {
  color: var(--xb-err-text);
  background: var(--xb-err-soft);
}

.xb-cat-asset {
  color: var(--xb-asset);
  background: var(--xb-asset-soft);
}

.xb-err-repeat {
  font-family: var(--xb-font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 10.5px;
  color: var(--xb-text-muted);
}

.xb-err-summary {
  font-size: 11.5px;
  color: var(--xb-text);
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.xb-err-loc {
  font-family: var(--xb-font-mono);
  font-size: 10.5px;
  color: var(--xb-text-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.xb-popover-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  background: var(--xb-bg-raised);
  border-top: 1px solid var(--xb-border);
}

.xb-popover-copy {
  height: 28px;
  padding: 0 10px;
  font-size: 11.5px;
  font-weight: 500;
  background: var(--xb-bg);
  border: 1px solid var(--xb-border-strong);
  color: var(--xb-text);
}

.xb-popover-copy.is-copied {
  color: var(--xb-ok);
  border-color: rgba(52, 211, 153, 0.45);
  background: var(--xb-ok-soft);
}

.xb-popover-copy.is-empty {
  color: var(--xb-warn);
  border-color: rgba(251, 191, 36, 0.45);
  background: var(--xb-warn-soft);
}

.xb-popover-copy.is-error {
  color: var(--xb-err-text);
  border-color: var(--xb-err-border);
  background: var(--xb-err-soft);
}

.xb-popover-link {
  height: 28px;
  padding: 0 9px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--xb-accent);
  border: 1px solid transparent;
}

@media (hover: hover) and (pointer: fine) {
  .xb-status-btn:hover,
  .xb-action-btn:hover,
  .xb-icon-btn:hover,
  .xb-collapsed-btn:hover,
  .xb-popover-copy:hover,
  .xb-popover-link:hover {
    background: var(--xb-bg-hover);
    color: var(--xb-text);
  }

  .xb-copy-btn.is-copied:hover,
  .xb-popover-copy.is-copied:hover {
    background: var(--xb-ok-soft);
    color: var(--xb-ok);
  }

  .xb-popover-link:hover {
    color: var(--xb-accent);
  }
}

.xb-status-btn:active,
.xb-action-btn:active,
.xb-icon-btn:active,
.xb-collapsed-btn:active,
.xb-popover-copy:active,
.xb-popover-link:active {
  transform: scale(0.97);
}

@media (prefers-reduced-motion: reduce) {
  .xb-bar,
  .xb-status-btn,
  .xb-action-btn,
  .xb-icon-btn,
  .xb-collapsed-btn,
  .xb-popover,
  .xb-popover-copy,
  .xb-popover-link {
    transition: none;
  }
}
`;
}

export function generateBadgeScript(options: BadgeScriptOptions = {}): string {
  const uiPath = options.uiPath || DEFAULT_UI_PATH;
  const cssPath = options.cssPath || BADGE_CSS_PATH;
  const apiPrefix = options.apiPrefix || DEFAULT_API_PREFIX;
  const sinceSeconds =
    typeof options.sinceSeconds === "number" &&
    Number.isFinite(options.sinceSeconds) &&
    options.sinceSeconds > 0
      ? Math.floor(options.sinceSeconds)
      : DEFAULT_SINCE_SECONDS;

  return `(() => {
  "use strict";
  if (typeof window === "undefined" || window.__XRAY_BADGE_INSTALLED__) return;
  try {
    if (typeof location !== "undefined" && typeof location.pathname === "string" && location.pathname.indexOf("/__xray/") === 0) {
      return;
    }
  } catch {
    return;
  }
  try {
    if (window.self !== window.top) {
      return;
    }
  } catch {
    return;
  }
  window.__XRAY_BADGE_INSTALLED__ = true;

  const UI_PATH = ${JSON.stringify(uiPath)};
  const CSS_PATH = ${JSON.stringify(cssPath)};
  const API_PREFIX = ${JSON.stringify(apiPrefix)};
  const SINCE_SECONDS = ${JSON.stringify(sinceSeconds)};
  const HOST_TAG = ${JSON.stringify(BADGE_HOST_TAG)};
  const HOST_ID = ${JSON.stringify(BADGE_HOST_ID)};
  const STORAGE_KEY = "__xray_badge_collapsed";
  const SVG_NS = "http://www.w3.org/2000/svg";

  function readCollapsed() {
    try {
      if (typeof sessionStorage !== "undefined") {
        return sessionStorage.getItem(STORAGE_KEY) === "1";
      }
    } catch {
      // Ignore storage access failures.
    }
    return false;
  }

  function writeCollapsed(value) {
    try {
      if (typeof sessionStorage !== "undefined") {
        sessionStorage.setItem(STORAGE_KEY, value ? "1" : "0");
      }
    } catch {
      // Ignore storage access failures.
    }
  }

  function createSvg(className, viewBox, shapes) {
    const svg =
      typeof document.createElementNS === "function"
        ? document.createElementNS(SVG_NS, "svg")
        : document.createElement("svg");
    svg.setAttribute("class", className);
    svg.setAttribute("viewBox", viewBox);
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.9");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    for (let i = 0; i < shapes.length; i += 1) {
      const spec = shapes[i];
      const node =
        typeof document.createElementNS === "function"
          ? document.createElementNS(SVG_NS, spec.tag)
          : document.createElement(spec.tag);
      const attrs = spec.attrs;
      const keys = Object.keys(attrs);
      for (let j = 0; j < keys.length; j += 1) {
        node.setAttribute(keys[j], attrs[keys[j]]);
      }
      svg.appendChild(node);
    }
    return svg;
  }

  function reticleIcon() {
    return createSvg("xb-icon xb-brand-icon", "0 0 24 24", [
      { tag: "circle", attrs: { cx: "12", cy: "12", r: "7" } },
      { tag: "line", attrs: { x1: "12", y1: "2", x2: "12", y2: "6" } },
      { tag: "line", attrs: { x1: "12", y1: "18", x2: "12", y2: "22" } },
      { tag: "line", attrs: { x1: "2", y1: "12", x2: "6", y2: "12" } },
      { tag: "line", attrs: { x1: "18", y1: "12", x2: "22", y2: "12" } },
      { tag: "circle", attrs: { cx: "12", cy: "12", r: "1.8", fill: "currentColor", stroke: "none" } },
    ]);
  }

  function copyIcon() {
    return createSvg("xb-icon", "0 0 24 24", [
      { tag: "rect", attrs: { x: "9", y: "9", width: "11", height: "11", rx: "2" } },
      { tag: "path", attrs: { d: "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" } },
    ]);
  }

  function checkIcon() {
    return createSvg("xb-icon", "0 0 24 24", [
      { tag: "polyline", attrs: { points: "20 6 9 17 4 12" } },
    ]);
  }

  function externalIcon() {
    return createSvg("xb-icon", "0 0 24 24", [
      { tag: "path", attrs: { d: "M15 3h6v6" } },
      { tag: "path", attrs: { d: "M10 14L21 3" } },
      { tag: "path", attrs: { d: "M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5" } },
    ]);
  }

  function minusIcon() {
    return createSvg("xb-icon", "0 0 24 24", [
      { tag: "line", attrs: { x1: "5", y1: "12", x2: "19", y2: "12" } },
    ]);
  }

  function closeIcon() {
    return createSvg("xb-icon", "0 0 24 24", [
      { tag: "line", attrs: { x1: "18", y1: "6", x2: "6", y2: "18" } },
      { tag: "line", attrs: { x1: "6", y1: "6", x2: "18", y2: "18" } },
    ]);
  }

  function clearChildren(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function traceHasFailure(trace) {
    if (!trace || !Array.isArray(trace.steps)) return false;
    for (let i = 0; i < trace.steps.length; i += 1) {
      const step = trace.steps[i];
      const ev = step && step.event;
      if (!ev) continue;
      if (ev.kind === "http" && (ev.status >= 400 || ev.status === 0 || Boolean(ev.error))) {
        return true;
      }
      if (ev.kind === "db_query" && Boolean(ev.error)) {
        return true;
      }
      if (ev.kind === "server_log" && ev.level === "error") {
        return true;
      }
      if (ev.kind === "console_error" || ev.kind === "asset_error") {
        return true;
      }
    }
    return false;
  }

  function clipText(value, maxLen) {
    const str = typeof value === "string" ? value.replace(/\\s+/g, " ").trim() : "";
    if (str.length <= maxLen) return str;
    return str.slice(0, Math.max(0, maxLen - 3)) + "...";
  }

  function categoryClass(category) {
    if (category === "http") return "xb-cat xb-cat-http";
    if (category === "db") return "xb-cat xb-cat-db";
    if (category === "server") return "xb-cat xb-cat-server";
    if (category === "console") return "xb-cat xb-cat-console";
    if (category === "asset") return "xb-cat xb-cat-asset";
    return "xb-cat";
  }

  function mount() {
    if (typeof document === "undefined") return;
    if (typeof document.getElementById === "function" && document.getElementById(HOST_ID)) {
      return;
    }

    const parent = document.body || document.documentElement;
    if (!parent || typeof parent.appendChild !== "function") return;

    let host = document.createElement(HOST_TAG);
    host.id = HOST_ID;
    host.setAttribute("data-xray-internal", "true");

    let shadow = null;
    if (typeof host.attachShadow === "function") {
      try {
        shadow = host.attachShadow({ mode: "open" });
      } catch {
        host = document.createElement("div");
        host.id = HOST_ID;
        host.setAttribute("data-xray-internal", "true");
        try {
          shadow = host.attachShadow({ mode: "open" });
        } catch {
          shadow = null;
        }
      }
    }
    if (!shadow) return;

    const state = {
      errorCount: 0,
      groups: [],
      errorsReproPrompt: "",
      sseStatus: "connecting",
      popoverOpen: false,
      collapsed: readCollapsed(),
      copyState: "idle",
      copyBusy: false,
    };

    let eventSource = null;
    let refreshTimer = null;
    let copyTimer = null;
    let revealTimer = null;
    let unmounted = false;

    const link = document.createElement("link");
    link.setAttribute("rel", "stylesheet");
    link.setAttribute("href", CSS_PATH);
    shadow.appendChild(link);

    const shell = document.createElement("div");
    shell.className = "xb-shell";
    shell.setAttribute("role", "region");
    shell.setAttribute("aria-label", "xray developer badge");
    shell.hidden = true;

    const liveEl = document.createElement("div");
    liveEl.className = "xb-sr-only";
    liveEl.setAttribute("aria-live", "polite");
    liveEl.setAttribute("aria-atomic", "true");
    shell.appendChild(liveEl);

    const copyBuffer = document.createElement("textarea");
    copyBuffer.className = "xb-copy-buffer";
    copyBuffer.setAttribute("readonly", "");
    copyBuffer.setAttribute("tabindex", "-1");
    copyBuffer.setAttribute("aria-hidden", "true");
    shell.appendChild(copyBuffer);

    // Mini summary popover
    const popover = document.createElement("div");
    popover.className = "xb-popover";
    popover.setAttribute("role", "dialog");
    popover.setAttribute("aria-label", "Recent runtime errors");
    popover.hidden = true;

    const popoverHeader = document.createElement("div");
    popoverHeader.className = "xb-popover-header";

    const popoverTitleWrap = document.createElement("div");
    popoverTitleWrap.className = "xb-popover-title-wrap";
    const popoverTitle = document.createElement("span");
    popoverTitle.className = "xb-popover-title";
    popoverTitle.textContent = "No runtime errors";
    const popoverCount = document.createElement("span");
    popoverCount.className = "xb-count";
    popoverCount.textContent = "0";
    popoverTitleWrap.appendChild(popoverTitle);
    popoverTitleWrap.appendChild(popoverCount);

    const popoverCloseBtn = document.createElement("button");
    popoverCloseBtn.type = "button";
    popoverCloseBtn.className = "xb-icon-btn";
    popoverCloseBtn.setAttribute("aria-label", "Close summary");
    popoverCloseBtn.setAttribute("data-xray-role", "close-popover");
    popoverCloseBtn.appendChild(closeIcon());

    popoverHeader.appendChild(popoverTitleWrap);
    popoverHeader.appendChild(popoverCloseBtn);

    const popoverBody = document.createElement("div");
    popoverBody.className = "xb-popover-body";

    const popoverFooter = document.createElement("div");
    popoverFooter.className = "xb-popover-footer";

    const popoverCopyBtn = document.createElement("button");
    popoverCopyBtn.type = "button";
    popoverCopyBtn.className = "xb-popover-copy";
    popoverCopyBtn.setAttribute("data-xray-role", "popover-copy");
    popoverCopyBtn.textContent = "Copy repro prompt";

    const popoverLink = document.createElement("a");
    popoverLink.className = "xb-popover-link";
    popoverLink.setAttribute("href", UI_PATH);
    popoverLink.setAttribute("target", "_blank");
    popoverLink.setAttribute("rel", "noopener noreferrer");
    popoverLink.textContent = "Open timeline";

    popoverFooter.appendChild(popoverCopyBtn);
    popoverFooter.appendChild(popoverLink);

    popover.appendChild(popoverHeader);
    popover.appendChild(popoverBody);
    popover.appendChild(popoverFooter);

    // Main bar
    const bar = document.createElement("div");
    bar.className = "xb-bar";

    const statusBtn = document.createElement("button");
    statusBtn.type = "button";
    statusBtn.className = "xb-status-btn";
    statusBtn.setAttribute("aria-expanded", "false");
    statusBtn.setAttribute("data-xray-role", "status");
    statusBtn.appendChild(reticleIcon());

    const brandText = document.createElement("span");
    brandText.textContent = "xray";
    statusBtn.appendChild(brandText);

    const statusDot = document.createElement("span");
    statusDot.className = "xb-dot";
    statusDot.setAttribute("aria-hidden", "true");
    statusBtn.appendChild(statusDot);

    const countChip = document.createElement("span");
    countChip.className = "xb-count";
    countChip.textContent = "0";
    statusBtn.appendChild(countChip);

    const sep = document.createElement("span");
    sep.className = "xb-sep";
    sep.setAttribute("aria-hidden", "true");

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "xb-action-btn xb-copy-btn";
    copyBtn.setAttribute("data-xray-role", "copy");
    const copyIconWrap = document.createElement("span");
    copyIconWrap.appendChild(copyIcon());
    const copyLabel = document.createElement("span");
    copyLabel.textContent = "Copy repro";
    copyBtn.appendChild(copyIconWrap);
    copyBtn.appendChild(copyLabel);

    const uiLink = document.createElement("a");
    uiLink.className = "xb-action-btn xb-ui-link";
    uiLink.setAttribute("href", UI_PATH);
    uiLink.setAttribute("target", "_blank");
    uiLink.setAttribute("rel", "noopener noreferrer");
    uiLink.setAttribute("data-xray-role", "ui");
    uiLink.appendChild(externalIcon());
    const uiLabel = document.createElement("span");
    uiLabel.textContent = "Timeline";
    uiLink.appendChild(uiLabel);

    const minBtn = document.createElement("button");
    minBtn.type = "button";
    minBtn.className = "xb-icon-btn xb-min-btn";
    minBtn.setAttribute("aria-label", "Minimize xray badge");
    minBtn.setAttribute("title", "Minimize");
    minBtn.setAttribute("data-xray-role", "collapse");
    minBtn.appendChild(minusIcon());

    bar.appendChild(statusBtn);
    bar.appendChild(sep);
    bar.appendChild(copyBtn);
    bar.appendChild(uiLink);
    bar.appendChild(minBtn);

    // Collapsed disc button
    const collapsedBtn = document.createElement("button");
    collapsedBtn.type = "button";
    collapsedBtn.className = "xb-collapsed-btn";
    collapsedBtn.setAttribute("aria-label", "Expand xray badge");
    collapsedBtn.setAttribute("title", "Expand xray badge");
    collapsedBtn.setAttribute("data-xray-role", "expand");
    collapsedBtn.hidden = true;
    collapsedBtn.appendChild(reticleIcon());
    const pip = document.createElement("span");
    pip.className = "xb-pip";
    pip.hidden = true;
    collapsedBtn.appendChild(pip);

    shell.appendChild(popover);
    shell.appendChild(bar);
    shell.appendChild(collapsedBtn);
    shadow.appendChild(shell);

    function revealShell() {
      if (revealTimer !== null) {
        clearTimeout(revealTimer);
        revealTimer = null;
      }
      shell.hidden = false;
    }

    if (typeof link.addEventListener === "function") {
      link.addEventListener("load", revealShell);
      link.addEventListener("error", revealShell);
      revealTimer = setTimeout(revealShell, 150);
    } else {
      revealShell();
    }

    function stopBubble(ev) {
      if (ev && typeof ev.stopPropagation === "function") {
        ev.stopPropagation();
      }
    }

    if (typeof shell.addEventListener === "function") {
      shell.addEventListener("click", stopBubble);
      shell.addEventListener("mousedown", stopBubble);
      shell.addEventListener("pointerdown", stopBubble);
    }

    function announce(message) {
      liveEl.textContent = message;
    }

    function renderPopoverList() {
      clearChildren(popoverBody);
      if (state.groups.length === 0) {
        const empty = document.createElement("div");
        empty.className = "xb-empty";
        empty.textContent = "No runtime errors captured in the last 5 minutes.";
        popoverBody.appendChild(empty);
        return;
      }
      const maxItems = Math.min(5, state.groups.length);
      for (let i = 0; i < maxItems; i += 1) {
        const group = state.groups[i];
        if (!group) continue;
        const item = document.createElement("div");
        item.className = "xb-err-item";

        const meta = document.createElement("div");
        meta.className = "xb-err-meta";

        const cat = document.createElement("span");
        cat.className = categoryClass(group.category);
        cat.textContent = typeof group.category === "string" ? group.category : "error";
        meta.appendChild(cat);

        if (typeof group.count === "number" && group.count > 1) {
          const repeat = document.createElement("span");
          repeat.className = "xb-err-repeat";
          repeat.textContent = "x" + group.count;
          meta.appendChild(repeat);
        }

        const summary = document.createElement("div");
        summary.className = "xb-err-summary";
        summary.textContent = clipText(group.summary || "Runtime error", 140);

        item.appendChild(meta);
        item.appendChild(summary);

        if (typeof group.location === "string" && group.location.trim()) {
          const loc = document.createElement("div");
          loc.className = "xb-err-loc";
          loc.textContent = clipText(group.location, 90);
          item.appendChild(loc);
        }

        popoverBody.appendChild(item);
      }
    }

    function render() {
      const hasErrors = state.errorCount > 0;
      bar.className = hasErrors ? "xb-bar has-errors" : "xb-bar";
      bar.hidden = state.collapsed;

      collapsedBtn.className = hasErrors ? "xb-collapsed-btn has-errors" : "xb-collapsed-btn";
      collapsedBtn.hidden = !state.collapsed;

      pip.hidden = !hasErrors;
      pip.textContent = state.errorCount > 99 ? "99+" : String(state.errorCount);

      if (hasErrors) {
        statusDot.className = "xb-dot is-err";
        countChip.className = "xb-count has-errors";
        countChip.textContent = state.errorCount === 1 ? "1 error" : state.errorCount + " errors";
        popoverTitle.textContent = "Recent errors";
        popoverCount.className = "xb-count has-errors";
        popoverCount.textContent = String(state.errorCount);
      } else {
        if (state.sseStatus === "live") {
          statusDot.className = "xb-dot is-ok";
        } else if (state.sseStatus === "reconnecting") {
          statusDot.className = "xb-dot is-warn";
        } else {
          statusDot.className = "xb-dot is-offline";
        }
        countChip.className = "xb-count";
        countChip.textContent = "0";
        popoverTitle.textContent = "No runtime errors";
        popoverCount.className = "xb-count";
        popoverCount.textContent = "0";
      }

      statusBtn.setAttribute("aria-expanded", state.popoverOpen && !state.collapsed ? "true" : "false");

      const showPopover = state.popoverOpen && !state.collapsed;
      if (showPopover) {
        popover.hidden = false;
        popover.className = "xb-popover is-open";
      } else {
        popover.hidden = true;
        popover.className = "xb-popover";
      }

      clearChildren(copyIconWrap);
      if (state.copyState === "copied") {
        copyBtn.className = "xb-action-btn xb-copy-btn is-copied";
        copyIconWrap.appendChild(checkIcon());
        copyLabel.textContent = "Copied";
        popoverCopyBtn.className = "xb-popover-copy is-copied";
        popoverCopyBtn.textContent = "Copied";
      } else if (state.copyState === "empty") {
        copyBtn.className = "xb-action-btn xb-copy-btn is-empty";
        copyIconWrap.appendChild(copyIcon());
        copyLabel.textContent = "No trace yet";
        popoverCopyBtn.className = "xb-popover-copy is-empty";
        popoverCopyBtn.textContent = "No trace yet";
      } else if (state.copyState === "error") {
        copyBtn.className = "xb-action-btn xb-copy-btn is-error";
        copyIconWrap.appendChild(copyIcon());
        copyLabel.textContent = "Copy failed";
        popoverCopyBtn.className = "xb-popover-copy is-error";
        popoverCopyBtn.textContent = "Copy failed";
      } else {
        copyBtn.className = "xb-action-btn xb-copy-btn";
        copyIconWrap.appendChild(copyIcon());
        copyLabel.textContent = "Copy repro";
        popoverCopyBtn.className = "xb-popover-copy";
        popoverCopyBtn.textContent = "Copy repro prompt";
      }

      renderPopoverList();
    }

    function setCopyFeedback(nextState, announcement, durationMs) {
      state.copyState = nextState;
      announce(announcement);
      render();
      if (copyTimer !== null) {
        clearTimeout(copyTimer);
      }
      copyTimer = setTimeout(() => {
        copyTimer = null;
        state.copyState = "idle";
        render();
      }, durationMs);
    }

    function writeWithFallback(text) {
      if (typeof document.execCommand !== "function") {
        return false;
      }
      try {
        copyBuffer.value = text;
        if (typeof copyBuffer.focus === "function") {
          copyBuffer.focus();
        }
        if (typeof copyBuffer.select === "function") {
          copyBuffer.select();
        }
        return Boolean(document.execCommand("copy"));
      } catch {
        return false;
      }
    }

    async function writeClipboard(text) {
      if (
        typeof navigator !== "undefined" &&
        navigator.clipboard &&
        typeof navigator.clipboard.writeText === "function"
      ) {
        try {
          await navigator.clipboard.writeText(text);
          return true;
        } catch {
          // Fall back to execCommand below.
        }
      }
      return writeWithFallback(text);
    }

    async function fetchJson(url) {
      if (typeof window.fetch !== "function") return null;
      try {
        const res = await window.fetch(url, { cache: "no-store" });
        if (!res || !res.ok) return null;
        return await res.json();
      } catch {
        return null;
      }
    }

    async function refreshErrors() {
      if (unmounted) return;
      const data = await fetchJson(API_PREFIX + "errors?since=" + SINCE_SECONDS + "&limit=5");
      if (!data || unmounted) return;
      const nextCount = typeof data.totalGroups === "number" && Number.isFinite(data.totalGroups)
        ? Math.max(0, Math.floor(data.totalGroups))
        : 0;
      const prevCount = state.errorCount;
      state.errorCount = nextCount;
      state.groups = Array.isArray(data.groups) ? data.groups : [];
      state.errorsReproPrompt = typeof data.reproPrompt === "string" ? data.reproPrompt : "";
      if (nextCount !== prevCount) {
        announce(nextCount === 0 ? "No runtime errors" : nextCount === 1 ? "1 error captured" : nextCount + " errors captured");
      }
      render();
    }

    function scheduleRefresh(delayMs) {
      if (unmounted) return;
      if (refreshTimer !== null) {
        clearTimeout(refreshTimer);
      }
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        void refreshErrors();
      }, delayMs);
    }

    async function resolveReproPrompt() {
      const traceData = await fetchJson(API_PREFIX + "trace");
      if (
        traceData &&
        traceData.trace &&
        traceHasFailure(traceData.trace) &&
        typeof traceData.reproPrompt === "string" &&
        traceData.reproPrompt
      ) {
        return traceData.reproPrompt;
      }

      if (state.groups.length > 0) {
        const topGroup = state.groups[0];
        const topActionId = topGroup && typeof topGroup.latestActionId === "string" ? topGroup.latestActionId : "";
        if (topActionId && (!traceData || topActionId !== traceData.actionId)) {
          const actionTraceData = await fetchJson(
            API_PREFIX + "trace?actionId=" + encodeURIComponent(topActionId)
          );
          if (
            actionTraceData &&
            actionTraceData.trace &&
            typeof actionTraceData.reproPrompt === "string" &&
            actionTraceData.reproPrompt
          ) {
            return actionTraceData.reproPrompt;
          }
        }
        if (state.errorsReproPrompt) {
          return state.errorsReproPrompt;
        }
        const errorsData = await fetchJson(API_PREFIX + "errors?since=" + SINCE_SECONDS + "&limit=10");
        if (
          errorsData &&
          typeof errorsData.totalGroups === "number" &&
          errorsData.totalGroups > 0 &&
          typeof errorsData.reproPrompt === "string" &&
          errorsData.reproPrompt
        ) {
          return errorsData.reproPrompt;
        }
      }

      if (
        traceData &&
        traceData.trace !== null &&
        typeof traceData.reproPrompt === "string" &&
        traceData.reproPrompt
      ) {
        return traceData.reproPrompt;
      }

      return "";
    }

    async function handleCopyRepro() {
      if (state.copyBusy) return;
      state.copyBusy = true;
      try {
        const prompt = await resolveReproPrompt();
        if (!prompt) {
          setCopyFeedback("empty", "No trace recorded yet", 1600);
          return;
        }
        const copied = await writeClipboard(prompt);
        if (copied) {
          setCopyFeedback("copied", "Copied repro prompt", 1800);
        } else {
          setCopyFeedback("error", "Clipboard copy failed", 1800);
        }
      } catch {
        setCopyFeedback("error", "Clipboard copy failed", 1800);
      } finally {
        state.copyBusy = false;
      }
    }

    function closeStream() {
      if (eventSource) {
        try {
          eventSource.close();
        } catch {
          // Ignore stream close errors.
        }
        eventSource = null;
      }
    }

    function connectStream() {
      if (unmounted) return;
      if (typeof EventSource === "undefined") {
        state.sseStatus = "offline";
        render();
        void refreshErrors();
        return;
      }
      try {
        closeStream();
        eventSource = new EventSource(API_PREFIX + "stream");
        eventSource.addEventListener("ready", () => {
          state.sseStatus = "live";
          render();
          scheduleRefresh(0);
        });
        eventSource.addEventListener("events", () => {
          scheduleRefresh(150);
        });
        eventSource.addEventListener("sync", () => {
          scheduleRefresh(150);
        });
        eventSource.addEventListener("cleared", () => {
          state.errorCount = 0;
          state.groups = [];
          state.errorsReproPrompt = "";
          announce("Event store cleared");
          render();
        });
        eventSource.onerror = () => {
          state.sseStatus = "reconnecting";
          render();
        };
      } catch {
        state.sseStatus = "offline";
        render();
        void refreshErrors();
      }
    }

    function cleanup() {
      unmounted = true;
      closeStream();
      if (refreshTimer !== null) {
        clearTimeout(refreshTimer);
        refreshTimer = null;
      }
      if (copyTimer !== null) {
        clearTimeout(copyTimer);
        copyTimer = null;
      }
      if (revealTimer !== null) {
        clearTimeout(revealTimer);
        revealTimer = null;
      }
    }

    statusBtn.addEventListener("click", () => {
      state.popoverOpen = !state.popoverOpen;
      render();
    });

    popoverCloseBtn.addEventListener("click", () => {
      state.popoverOpen = false;
      render();
    });

    copyBtn.addEventListener("click", () => {
      void handleCopyRepro();
    });

    popoverCopyBtn.addEventListener("click", () => {
      void handleCopyRepro();
    });

    minBtn.addEventListener("click", () => {
      state.collapsed = true;
      state.popoverOpen = false;
      writeCollapsed(true);
      render();
    });

    collapsedBtn.addEventListener("click", () => {
      state.collapsed = false;
      writeCollapsed(false);
      render();
    });

    if (typeof document.addEventListener === "function") {
      document.addEventListener("keydown", (ev) => {
        try {
          if (ev && ev.key === "Escape" && state.popoverOpen) {
            state.popoverOpen = false;
            render();
          }
        } catch {
          // Ignore keydown errors.
        }
      });

      document.addEventListener("visibilitychange", () => {
        try {
          if (document.visibilityState === "hidden") {
            closeStream();
          } else {
            connectStream();
            void refreshErrors();
          }
        } catch {
          // Ignore visibility errors.
        }
      });
    }

    if (typeof window.addEventListener === "function") {
      window.addEventListener("pagehide", cleanup);
    }

    render();
    parent.appendChild(host);
    void refreshErrors();
    connectStream();
  }

  try {
    if (
      typeof document !== "undefined" &&
      (document.readyState === "loading" || !document.body) &&
      typeof document.addEventListener === "function"
    ) {
      document.addEventListener("DOMContentLoaded", mount, { once: true });
    } else {
      mount();
    }
  } catch {
    // Never throw into the host application.
  }
})();
`;
}
