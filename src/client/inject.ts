export const DEFAULT_ACTION_WINDOW_MS = 2000;
export const DEFAULT_INGEST_PATH = "/__xray/ingest";

export interface ClientScriptOptions {
  allowHeaderOrigins?: string[];
  actionWindowMs?: number;
  ingestPath?: string;
}

function normalizeOrigins(origins: string[] | undefined): string[] {
  if (!origins || origins.length === 0) {
    return [];
  }

  const normalized = new Set<string>();
  for (const raw of origins) {
    try {
      const parsed = new URL(raw);
      if (parsed.origin && parsed.origin !== "null") {
        normalized.add(parsed.origin);
      }
    } catch {
      // Skip invalid origin entries.
    }
  }
  return Array.from(normalized);
}

export function generateClientScript(options: ClientScriptOptions = {}): string {
  const allowOrigins = normalizeOrigins(options.allowHeaderOrigins);
  const actionWindowMs =
    typeof options.actionWindowMs === "number" &&
    Number.isFinite(options.actionWindowMs) &&
    options.actionWindowMs >= 0
      ? Math.floor(options.actionWindowMs)
      : DEFAULT_ACTION_WINDOW_MS;
  const ingestPath = options.ingestPath || DEFAULT_INGEST_PATH;

  return `(() => {
  "use strict";
  if (typeof window === "undefined" || window.__XRAY_INSTALLED__) return;
  window.__XRAY_INSTALLED__ = true;

  const ALLOW_ORIGINS = ${JSON.stringify(allowOrigins)};
  const ACTION_WINDOW_MS = ${JSON.stringify(actionWindowMs)};
  const INGEST_PATH = ${JSON.stringify(ingestPath)};
  const SEQ_KEY = "__xray_action_seq";
  const MAX_STACK_FRAMES = 20;
  const MAX_VALUE_CHARS = 1000;
  const MAX_SELECTOR_CHARS = 100;
  const MAX_LABEL_CHARS = 60;
  const FLUSH_DELAY_MS = 25;
  const FLUSH_BATCH_SIZE = 20;

  let memSeq = 0;
  let currentActionId;
  let currentActionTs = 0;
  let inConsoleHook = false;
  let queue = [];
  let flushTimer = null;

  const origFetch = typeof window.fetch === "function" ? window.fetch.bind(window) : null;

  function nextSeq() {
    try {
      if (typeof sessionStorage !== "undefined") {
        const prev = Number(sessionStorage.getItem(SEQ_KEY) || "0");
        const next = Number.isFinite(prev) && prev > memSeq ? Math.floor(prev) + 1 : memSeq + 1;
        memSeq = next;
        sessionStorage.setItem(SEQ_KEY, String(next));
        return next;
      }
    } catch {
      // Fall back to in-memory counter when sessionStorage is unavailable.
    }
    memSeq += 1;
    return memSeq;
  }

  function mintActionId() {
    const id = "a" + nextSeq();
    currentActionId = id;
    currentActionTs = Date.now();
    return id;
  }

  function activeActionId() {
    if (currentActionId && Date.now() - currentActionTs <= ACTION_WINDOW_MS) {
      return currentActionId;
    }
    return undefined;
  }

  function refreshAction(aid) {
    if (aid && currentActionId === aid) {
      currentActionTs = Date.now();
    }
  }

  function makeEventId(prefix) {
    return prefix + "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
  }

  function collapseWhitespace(str, maxLen) {
    if (typeof str !== "string") return "";
    const out = str.replace(/\\s+/g, " ").trim();
    if (!out) return "";
    return out.length > maxLen ? out.slice(0, maxLen) : out;
  }

  function currentRoute() {
    try {
      return (location.pathname || "/") + (location.search || "") + (location.hash || "");
    } catch {
      return "/";
    }
  }

  function routeKey() {
    try {
      return (location.pathname || "/") + (location.search || "");
    } catch {
      return "/";
    }
  }

  let lastRoute = routeKey();

  function getAttr(el, name) {
    try {
      if (el && typeof el.getAttribute === "function") {
        const val = el.getAttribute(name);
        return typeof val === "string" && val ? val : "";
      }
    } catch {
      // Ignore attribute access errors.
    }
    return "";
  }

  function findInteractive(el) {
    if (!el || el.nodeType !== 1) return el;
    try {
      if (typeof el.closest === "function") {
        const hit = el.closest(
          "button, a, [role='button'], input[type='submit'], input[type='button'], [data-testid]"
        );
        if (hit) return hit;
      }
    } catch {
      // Ignore selector errors on non-standard elements.
    }
    return el;
  }

  function buildTargetSelector(el) {
    const node = findInteractive(el);
    if (!node || typeof node.tagName !== "string") return undefined;
    const tag = node.tagName.toLowerCase();
    let sel = tag;

    const id = typeof node.id === "string" && node.id ? node.id : getAttr(node, "id");
    const testId = getAttr(node, "data-testid");
    const name = getAttr(node, "name");

    if (id) {
      sel += "#" + id;
    } else if (testId) {
      sel += '[data-testid="' + testId + '"]';
    } else if (name) {
      sel += '[name="' + name + '"]';
    } else {
      const clsRaw =
        typeof node.className === "string"
          ? node.className
          : getAttr(node, "class");
      if (clsRaw) {
        const classes = clsRaw
          .split(/\\s+/)
          .filter(Boolean)
          .slice(0, 2);
        if (classes.length > 0) {
          sel += "." + classes.join(".");
        }
      }
    }

    return sel.length > MAX_SELECTOR_CHARS ? sel.slice(0, MAX_SELECTOR_CHARS) : sel;
  }

  function extractLabel(el) {
    const node = findInteractive(el);
    if (!node || typeof node.tagName !== "string") return undefined;
    const tag = node.tagName.toLowerCase();

    const aria = collapseWhitespace(getAttr(node, "aria-label"), MAX_LABEL_CHARS);
    if (aria) return aria;

    if (tag === "input") {
      const inputType = (getAttr(node, "type") || (typeof node.type === "string" ? node.type : "")).toLowerCase();
      if (inputType === "submit" || inputType === "button" || inputType === "reset") {
        const btnVal = collapseWhitespace(typeof node.value === "string" ? node.value : getAttr(node, "value"), MAX_LABEL_CHARS);
        if (btnVal) return btnVal;
      }
      const inputMeta = collapseWhitespace(getAttr(node, "title") || getAttr(node, "alt"), MAX_LABEL_CHARS);
      return inputMeta || undefined;
    }

    if (tag === "textarea") {
      const areaMeta = collapseWhitespace(getAttr(node, "title") || getAttr(node, "alt"), MAX_LABEL_CHARS);
      return areaMeta || undefined;
    }

    const text = collapseWhitespace(
      typeof node.innerText === "string" && node.innerText
        ? node.innerText
        : typeof node.textContent === "string"
          ? node.textContent
          : "",
      MAX_LABEL_CHARS
    );
    if (text) return text;

    const meta = collapseWhitespace(getAttr(node, "title") || getAttr(node, "alt"), MAX_LABEL_CHARS);
    return meta || undefined;
  }

  function resolveUrl(raw) {
    try {
      return new URL(String(raw), location.href);
    } catch {
      return null;
    }
  }

  function isXrayInternal(raw) {
    const parsed = resolveUrl(raw);
    if (!parsed) return false;
    return parsed.origin === location.origin && parsed.pathname.indexOf("/__xray/") === 0;
  }

  function shouldStampHeader(raw) {
    if (isXrayInternal(raw)) return false;
    const parsed = resolveUrl(raw);
    if (!parsed) return false;
    if (parsed.origin === location.origin) return true;
    return ALLOW_ORIGINS.indexOf(parsed.origin) !== -1;
  }

  function safeStringify(value) {
    if (typeof value === "string") {
      return value.length > MAX_VALUE_CHARS ? value.slice(0, MAX_VALUE_CHARS) : value;
    }
    if (value instanceof Error) {
      const msg = value.message || String(value);
      return msg.length > MAX_VALUE_CHARS ? msg.slice(0, MAX_VALUE_CHARS) : msg;
    }
    if (value === null || value === undefined || typeof value === "number" || typeof value === "boolean") {
      return String(value);
    }
    try {
      const seen = typeof WeakSet !== "undefined" ? new WeakSet() : null;
      const serialized = JSON.stringify(value, (_k, v) => {
        if (typeof v === "object" && v !== null) {
          if (seen) {
            if (seen.has(v)) return "[Circular]";
            seen.add(v);
          }
        }
        return v;
      });
      if (typeof serialized === "string") {
        return serialized.length > MAX_VALUE_CHARS ? serialized.slice(0, MAX_VALUE_CHARS) : serialized;
      }
    } catch {
      // Fall back to String coercion.
    }
    try {
      const str = String(value);
      return str.length > MAX_VALUE_CHARS ? str.slice(0, MAX_VALUE_CHARS) : str;
    } catch {
      return "[Unserializable]";
    }
  }

  function formatErrorMessage(err) {
    if (!(err instanceof Error)) return "";
    const msg = typeof err.message === "string" ? err.message : "";
    const name = typeof err.name === "string" ? err.name : "";
    if (name && msg) {
      return msg.indexOf(name + ":") === 0 ? msg : name + ": " + msg;
    }
    return msg || name;
  }

  function parseStack(stack) {
    if (typeof stack !== "string" || !stack) return undefined;
    const lines = stack
      .split(/\\r?\\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length === 0) return undefined;
    const atLines = lines.filter((line) => line.indexOf("at ") === 0);
    const chosen = atLines.length > 0 ? atLines : lines;
    return chosen.slice(0, MAX_STACK_FRAMES);
  }

  function enqueue(event) {
    queue.push(event);
    if (queue.length >= FLUSH_BATCH_SIZE) {
      flush(false);
      return;
    }
    if (flushTimer === null) {
      flushTimer = setTimeout(() => {
        flushTimer = null;
        flush(false);
      }, FLUSH_DELAY_MS);
    }
  }

  function sendWithBeacon(payload) {
    try {
      if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
        const body =
          typeof Blob !== "undefined"
            ? new Blob([payload], { type: "application/json" })
            : payload;
        return navigator.sendBeacon(INGEST_PATH, body);
      }
    } catch {
      // Ignore beacon errors.
    }
    return false;
  }

  function flush(preferBeacon) {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (queue.length === 0) return;

    const batch = queue;
    queue = [];
    let payload;
    try {
      payload = JSON.stringify({ events: batch });
    } catch {
      return;
    }

    if (preferBeacon && sendWithBeacon(payload)) {
      return;
    }

    if (origFetch) {
      try {
        const p = origFetch(INGEST_PATH, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payload,
          keepalive: true,
        });
        if (p && typeof p.catch === "function") {
          p.catch(() => {});
        }
        return;
      } catch {
        // Fall through to beacon fallback.
      }
    }

    sendWithBeacon(payload);
  }

  function emitUiAction(actionType, el, submitter) {
    const aid = mintActionId();
    const targetEl = el || null;
    const labelEl = submitter || targetEl;
    const target = targetEl ? buildTargetSelector(targetEl) : undefined;
    let label = labelEl ? extractLabel(labelEl) : undefined;
    if (!label && actionType === "submit" && targetEl) {
      const formName = getAttr(targetEl, "name") || getAttr(targetEl, "id");
      if (formName) label = collapseWhitespace(formName, MAX_LABEL_CHARS) || undefined;
    }

    const ev = {
      id: makeEventId("ui"),
      kind: "ui_action",
      ts: Date.now(),
      actionId: aid,
      actionType,
      route: currentRoute(),
    };
    if (target) ev.target = target;
    if (label) ev.label = label;
    enqueue(ev);
  }

  function maybeEmitRouteChange() {
    const next = routeKey();
    if (next === lastRoute) return;
    lastRoute = next;
    emitUiAction("route", null, null);
  }

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener(
      "click",
      (ev) => {
        try {
          const target = ev && ev.target && ev.target.nodeType === 1 ? ev.target : null;
          emitUiAction("click", target, null);
        } catch {
          // Never break user click handlers.
        }
      },
      true
    );

    document.addEventListener(
      "submit",
      (ev) => {
        try {
          const target = ev && ev.target && ev.target.nodeType === 1 ? ev.target : null;
          const submitter = ev && ev.submitter && ev.submitter.nodeType === 1 ? ev.submitter : null;
          emitUiAction("submit", target, submitter);
        } catch {
          // Never break user submit handlers.
        }
      },
      true
    );

    document.addEventListener("visibilitychange", () => {
      try {
        if (document.visibilityState === "hidden") {
          flush(true);
        }
      } catch {
        // Ignore visibility errors.
      }
    });
  }

  if (typeof window.addEventListener === "function") {
    window.addEventListener("popstate", () => {
      try {
        maybeEmitRouteChange();
      } catch {
        // Ignore route errors.
      }
    });

    window.addEventListener("pagehide", () => {
      try {
        flush(true);
      } catch {
        // Ignore unload flush errors.
      }
    });

    window.addEventListener(
      "error",
      (ev) => {
        try {
          const isRuntimeError =
            ev &&
            (ev.target === window ||
              ("message" in ev && Boolean(ev.message)) ||
              ("error" in ev && Boolean(ev.error)));

          if (isRuntimeError) {
            const errObj = ev.error;
            const message =
              errObj instanceof Error
                ? formatErrorMessage(errObj)
                : typeof ev.message === "string" && ev.message
                  ? ev.message
                  : safeStringify(errObj || "Script error");
            let stack = errObj instanceof Error ? parseStack(errObj.stack) : undefined;
            if (!stack && (ev.filename || ev.lineno || ev.colno)) {
              stack = [String(ev.filename || "") + ":" + String(ev.lineno || 0) + ":" + String(ev.colno || 0)];
            }
            const aid = activeActionId();
            const record = {
              id: makeEventId("ce"),
              kind: "console_error",
              ts: Date.now(),
              source: "window.onerror",
              route: currentRoute(),
              message: safeStringify(message),
            };
            if (aid) record.actionId = aid;
            if (stack && stack.length > 0) record.stack = stack;
            enqueue(record);
            return;
          }

          const target = ev && ev.target ? ev.target : null;
          if (target && typeof target.tagName === "string") {
            const rawSrc = target.currentSrc || target.src || target.href || "";
            if (!rawSrc || isXrayInternal(rawSrc)) return;
            const aid = activeActionId();
            const record = {
              id: makeEventId("ae"),
              kind: "asset_error",
              ts: Date.now(),
              route: currentRoute(),
              url: String(rawSrc),
              tagName: target.tagName.toLowerCase(),
            };
            if (aid) record.actionId = aid;
            enqueue(record);
          }
        } catch {
          // Never throw from global error hook.
        }
      },
      true
    );

    window.addEventListener("unhandledrejection", (ev) => {
      try {
        const reason = ev ? ev.reason : undefined;
        const message =
          reason instanceof Error
            ? formatErrorMessage(reason)
            : safeStringify(reason !== undefined ? reason : "Unhandled promise rejection");
        const stack = reason instanceof Error ? parseStack(reason.stack) : undefined;
        const aid = activeActionId();
        const record = {
          id: makeEventId("ce"),
          kind: "console_error",
          ts: Date.now(),
          source: "unhandledrejection",
          route: currentRoute(),
          message: safeStringify(message),
        };
        if (aid) record.actionId = aid;
        if (stack && stack.length > 0) record.stack = stack;
        enqueue(record);
      } catch {
        // Never throw from unhandledrejection hook.
      }
    });
  }

  if (typeof history !== "undefined" && typeof history.pushState === "function") {
    const origPushState = history.pushState;
    history.pushState = function pushState() {
      const result = origPushState.apply(this, arguments);
      try {
        maybeEmitRouteChange();
      } catch {
        // Ignore route hook errors.
      }
      return result;
    };
  }

  if (origFetch) {
    window.fetch = function fetch(input, init) {
      let urlStr = "";
      try {
        if (typeof input === "string") {
          urlStr = input;
        } else if (input && typeof input.url === "string") {
          urlStr = input.url;
        } else {
          urlStr = String(input);
        }
      } catch {
        urlStr = "";
      }

      if (urlStr && isXrayInternal(urlStr)) {
        return origFetch(input, init);
      }

      const aid = activeActionId();
      if (!aid || !urlStr || !shouldStampHeader(urlStr)) {
        return origFetch(input, init);
      }

      let nextInit = init;
      try {
        const baseHeaders =
          init && init.headers !== undefined
            ? init.headers
            : typeof Request !== "undefined" && input instanceof Request
              ? input.headers
              : undefined;
        const headers = new Headers(baseHeaders);
        if (!headers.has("X-Xray-Action")) {
          headers.set("X-Xray-Action", aid);
        }
        nextInit = Object.assign({}, init || {}, { headers });
      } catch {
        nextInit = init;
      }

      return origFetch(input, nextInit).then(
        (res) => {
          refreshAction(aid);
          return res;
        },
        (err) => {
          refreshAction(aid);
          throw err;
        }
      );
    };
  }

  if (typeof XMLHttpRequest !== "undefined" && XMLHttpRequest.prototype) {
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function open(_method, url) {
      try {
        this.__xrayUrl = typeof url === "string" ? url : String(url);
      } catch {
        this.__xrayUrl = "";
      }
      return origOpen.apply(this, arguments);
    };

    XMLHttpRequest.prototype.send = function send() {
      const aid = activeActionId();
      const targetUrl = this.__xrayUrl;
      if (aid && targetUrl && shouldStampHeader(targetUrl)) {
        try {
          this.setRequestHeader("X-Xray-Action", aid);
        } catch {
          // Ignore header injection failures.
        }
        try {
          if (typeof this.addEventListener === "function") {
            let done = false;
            this.addEventListener("loadend", () => {
              if (done) return;
              done = true;
              refreshAction(aid);
            });
          }
        } catch {
          // Ignore listener failures.
        }
      }
      return origSend.apply(this, arguments);
    };
  }

  if (typeof console !== "undefined" && typeof console.error === "function") {
    const origConsoleError = console.error.bind(console);
    console.error = function error() {
      const args = Array.prototype.slice.call(arguments);
      if (!inConsoleHook) {
        inConsoleHook = true;
        try {
          let stack;
          const parts = [];
          for (let i = 0; i < args.length; i += 1) {
            const arg = args[i];
            if (arg instanceof Error) {
              if (!stack) stack = parseStack(arg.stack);
              parts.push(arg.name ? arg.name + ": " + arg.message : arg.message);
            } else {
              parts.push(safeStringify(arg));
            }
          }
          const aid = activeActionId();
          const record = {
            id: makeEventId("ce"),
            kind: "console_error",
            ts: Date.now(),
            source: "console.error",
            route: currentRoute(),
            message: safeStringify(parts.join(" ")),
          };
          if (aid) record.actionId = aid;
          if (stack && stack.length > 0) record.stack = stack;
          enqueue(record);
        } catch {
          // Never break console.error.
        } finally {
          inConsoleHook = false;
        }
      }
      return origConsoleError.apply(console, args);
    };
  }
})();
`;
}
