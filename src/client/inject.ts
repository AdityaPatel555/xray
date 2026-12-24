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
  const MAX_COMPONENT_CHARS = 80;
  const MAX_COMPONENT_FILE_CHARS = 180;
  const MAX_DOM_ANCESTORS = 12;
  const MAX_FIBER_HOPS = 50;
  const MAX_VUE_HOPS = 30;
  const FLUSH_DELAY_MS = 25;
  const FLUSH_BATCH_SIZE = 20;

  const REACT_SKIP_NAMES = {
    Fragment: true,
    Suspense: true,
    StrictMode: true,
    Profiler: true,
    Offscreen: true,
    Provider: true,
    Consumer: true,
    ContextProvider: true,
    ContextConsumer: true,
    Anonymous: true,
    _default: true,
    ForwardRef: true,
    Memo: true,
  };

  const VUE_SKIP_NAMES = {
    Transition: true,
    TransitionGroup: true,
    KeepAlive: true,
    Teleport: true,
    Suspense: true,
    BaseTransition: true,
    RouterView: true,
    RouterLink: true,
  };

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

  function isXrayBadgeEl(el) {
    if (!el || el.nodeType !== 1) return false;
    try {
      if (typeof el.tagName === "string" && el.tagName.toLowerCase() === "xray-badge") {
        return true;
      }
      if (el.id === "__xray-badge-host") {
        return true;
      }
      if (getAttr(el, "data-xray-internal") === "true") {
        return true;
      }
    } catch {
      // Ignore element inspection errors.
    }
    return false;
  }

  function isXrayBadgeNode(node) {
    let cur = node;
    for (let i = 0; i < MAX_DOM_ANCESTORS && cur; i += 1) {
      if (isXrayBadgeEl(cur)) return true;
      try {
        if (cur.parentElement) {
          cur = cur.parentElement;
        } else if (typeof cur.getRootNode === "function") {
          const root = cur.getRootNode();
          cur = root && root.host ? root.host : null;
        } else {
          cur = null;
        }
      } catch {
        cur = null;
      }
    }
    return false;
  }

  function isXrayBadgeEvent(ev) {
    try {
      if (ev && typeof ev.composedPath === "function") {
        const path = ev.composedPath();
        if (Array.isArray(path)) {
          for (let i = 0; i < path.length; i += 1) {
            if (isXrayBadgeEl(path[i])) return true;
          }
        }
      }
    } catch {
      // Fall back to target ancestry check.
    }
    return ev ? isXrayBadgeNode(ev.target) : false;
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

  function cleanComponentFile(rawFile, lineNumber) {
    if (typeof rawFile !== "string" || !rawFile) return undefined;
    let file = rawFile.trim().replace(/\\\\/g, "/");
    file = file.replace(/^file:\\/\\/\\//i, "");
    file = file.replace(/^file:\\/\\//i, "");
    file = file.replace(/^https?:\\/\\/[^/]+\\//i, "");
    file = file.replace(/\\?[^#:\\s]*(:\\d+(?::\\d+)?)$/, "$1");
    file = file.replace(/[?#].*$/, "");
    file = file.replace(/^[A-Za-z]:\\//, "");

    const match =
      file.match(/(?:^|\\/)((?:src)\\/.+)$/) ||
      file.match(
        /(?:^|\\/)((?:app|pages|lib|components|routes|views|features|modules|test)\\/.+)$/
      ) ||
      file.match(/(?:^|\\/)((?:client|web|frontend)\\/.+)$/);
    if (match && match[1]) {
      file = match[1];
    } else {
      const parts = file.split("/").filter(Boolean);
      if (parts.length > 3) {
        file = parts.slice(-3).join("/");
      } else {
        file = parts.join("/");
      }
    }

    if (!file) return undefined;
    if (
      typeof lineNumber === "number" &&
      Number.isFinite(lineNumber) &&
      lineNumber > 0 &&
      !/:\\d+(?::\\d+)?$/.test(file)
    ) {
      file += ":" + Math.floor(lineNumber);
    }

    return file.length > MAX_COMPONENT_FILE_CHARS
      ? file.slice(0, MAX_COMPONENT_FILE_CHARS)
      : file;
  }

  function deriveNameFromFile(rawFile) {
    const cleaned = cleanComponentFile(rawFile);
    if (!cleaned) return undefined;
    const withoutLine = cleaned.replace(/:\\d+(?::\\d+)?$/, "");
    const parts = withoutLine.split("/").filter(Boolean);
    if (parts.length === 0) return undefined;
    const base = parts[parts.length - 1].replace(
      /\\.(?:vue|svelte|tsx|jsx|ts|js|mjs)$/i,
      ""
    );
    if (!base) return undefined;
    if ((base === "index" || base.charAt(0) === "+") && parts.length >= 2) {
      const combined = parts[parts.length - 2] + "/" + base;
      return combined.trim() || undefined;
    }
    return base.trim() || undefined;
  }

  function resolveReactTypeName(type, depth) {
    if (!type || depth > 3) return undefined;
    if (typeof type === "function") {
      if (typeof type.displayName === "string" && type.displayName.trim()) {
        return type.displayName.trim();
      }
      if (typeof type.name === "string" && type.name.trim()) {
        return type.name.trim();
      }
      return undefined;
    }
    if (typeof type === "object") {
      if (typeof type.displayName === "string" && type.displayName.trim()) {
        return type.displayName.trim();
      }
      if (typeof type.render === "function") {
        if (typeof type.render.displayName === "string" && type.render.displayName.trim()) {
          return type.render.displayName.trim();
        }
        if (typeof type.render.name === "string" && type.render.name.trim()) {
          return type.render.name.trim();
        }
      }
      if (type.type) {
        return resolveReactTypeName(type.type, depth + 1);
      }
    }
    return undefined;
  }

  function extractFileFromDebugStack(debugStack) {
    if (!debugStack || typeof debugStack.stack !== "string") return undefined;
    const lines = debugStack.stack.split(/\\r?\\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (
        !line ||
        line.indexOf("node_modules") !== -1 ||
        line.indexOf("node:") !== -1 ||
        line.indexOf("internal/") !== -1 ||
        line.indexOf("<anonymous>") !== -1 ||
        line.indexOf("/__xray/") !== -1
      ) {
        continue;
      }
      const paren = line.match(/\\(([^()]+?:\\d+(?::\\d+)?)\\)/);
      const bare = line.match(/^at\\s+(?:async\\s+)?(.+?:\\d+(?::\\d+)?)\\s*$/);
      const loc = (paren && paren[1]) || (bare && bare[1]);
      if (loc) {
        const cleaned = cleanComponentFile(loc);
        if (cleaned) return cleaned;
      }
    }
    return undefined;
  }

  function resolveReactComponent(startEl) {
    let cur = startEl;
    let hostFiber = null;
    for (let i = 0; i < MAX_DOM_ANCESTORS && cur; i += 1) {
      try {
        const keys = Object.keys(cur);
        for (let k = 0; k < keys.length; k += 1) {
          const key = keys[k];
          if (
            key.indexOf("__reactFiber$") === 0 ||
            key.indexOf("__reactInternalInstance$") === 0
          ) {
            const candidate = cur[key];
            if (candidate && typeof candidate === "object") {
              hostFiber = candidate;
              break;
            }
          }
        }
      } catch {
        // Ignore inaccessible host properties.
      }
      if (hostFiber) break;
      cur = cur.parentElement;
    }

    if (!hostFiber) return null;
    const hostSource =
      hostFiber._debugSource && typeof hostFiber._debugSource === "object"
        ? hostFiber._debugSource
        : null;

    let fiber = hostFiber.return;
    for (let hop = 0; hop < MAX_FIBER_HOPS && fiber; hop += 1) {
      const name = resolveReactTypeName(fiber.type, 0);
      if (name && !REACT_SKIP_NAMES[name]) {
        const src =
          hostSource ||
          (fiber._debugSource && typeof fiber._debugSource === "object"
            ? fiber._debugSource
            : null) ||
          (fiber._debugOwner &&
          fiber._debugOwner._debugSource &&
          typeof fiber._debugOwner._debugSource === "object"
            ? fiber._debugOwner._debugSource
            : null);

        let componentFile;
        if (src && typeof src.fileName === "string") {
          componentFile = cleanComponentFile(src.fileName, src.lineNumber);
        } else if (fiber._debugStack) {
          componentFile = extractFileFromDebugStack(fiber._debugStack);
        }
        return componentFile ? { component: name, componentFile } : { component: name };
      }
      fiber = fiber.return;
    }

    return null;
  }

  function resolveVueComponent(startEl) {
    let cur = startEl;
    for (let i = 0; i < MAX_DOM_ANCESTORS && cur; i += 1) {
      let vue3 = null;
      try {
        vue3 =
          cur.__vueParentComponent ||
          (cur._vnode && cur._vnode.component ? cur._vnode.component : null);
      } catch {
        vue3 = null;
      }

      if (vue3 && typeof vue3 === "object") {
        let comp = vue3;
        for (let hop = 0; hop < MAX_VUE_HOPS && comp; hop += 1) {
          const type =
            comp.type && (typeof comp.type === "object" || typeof comp.type === "function")
              ? comp.type
              : null;
          if (type) {
            const rawName =
              (typeof type.name === "string" && type.name.trim()) ||
              (typeof type.__name === "string" && type.__name.trim()) ||
              (typeof type.displayName === "string" && type.displayName.trim()) ||
              deriveNameFromFile(type.__file);
            if (rawName && !VUE_SKIP_NAMES[rawName]) {
              const componentFile = cleanComponentFile(type.__file);
              return componentFile
                ? { component: rawName, componentFile }
                : { component: rawName };
            }
          }
          comp = comp.parent;
        }
      }

      let vue2 = null;
      try {
        vue2 = cur.__vue__ || null;
      } catch {
        vue2 = null;
      }

      if (vue2 && typeof vue2 === "object") {
        const opts = vue2.$options && typeof vue2.$options === "object" ? vue2.$options : {};
        const rawName =
          (typeof opts.name === "string" && opts.name.trim()) ||
          (typeof opts._componentTag === "string" && opts._componentTag.trim()) ||
          deriveNameFromFile(opts.__file);
        if (rawName && !VUE_SKIP_NAMES[rawName]) {
          const componentFile = cleanComponentFile(opts.__file);
          return componentFile
            ? { component: rawName, componentFile }
            : { component: rawName };
        }
      }

      cur = cur.parentElement;
    }

    return null;
  }

  function resolveSvelteComponent(startEl) {
    let cur = startEl;
    for (let i = 0; i < MAX_DOM_ANCESTORS && cur; i += 1) {
      let loc = null;
      try {
        if (
          cur.__svelte_meta &&
          cur.__svelte_meta.loc &&
          typeof cur.__svelte_meta.loc.file === "string"
        ) {
          loc = cur.__svelte_meta.loc;
        }
      } catch {
        loc = null;
      }

      if (loc) {
        const componentFile = cleanComponentFile(loc.file, loc.line);
        const component = deriveNameFromFile(loc.file);
        if (component || componentFile) {
          const out = {};
          if (component) out.component = component;
          if (componentFile) out.componentFile = componentFile;
          return out;
        }
      }

      cur = cur.parentElement;
    }

    return null;
  }

  function capComponentInfo(info) {
    if (!info) return null;
    const out = {};
    if (typeof info.component === "string" && info.component.trim()) {
      const name = info.component.trim();
      out.component =
        name.length > MAX_COMPONENT_CHARS ? name.slice(0, MAX_COMPONENT_CHARS) : name;
    }
    if (typeof info.componentFile === "string" && info.componentFile.trim()) {
      const file = info.componentFile.trim();
      out.componentFile =
        file.length > MAX_COMPONENT_FILE_CHARS
          ? file.slice(0, MAX_COMPONENT_FILE_CHARS)
          : file;
    }
    return out.component || out.componentFile ? out : null;
  }

  function resolveComponentInfoFromNode(el) {
    if (!el || el.nodeType !== 1) return null;
    return (
      resolveReactComponent(el) ||
      resolveVueComponent(el) ||
      resolveSvelteComponent(el)
    );
  }

  function resolveComponentInfo(el) {
    if (!el || el.nodeType !== 1) return null;
    try {
      const interactive = findInteractive(el);
      let info = resolveComponentInfoFromNode(interactive);
      if (!info && interactive !== el) {
        info = resolveComponentInfoFromNode(el);
      }
      return capComponentInfo(info);
    } catch {
      return null;
    }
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
    if (actionType !== "route") {
      const compInfo =
        resolveComponentInfo(submitter || targetEl) ||
        (submitter && targetEl && submitter !== targetEl
          ? resolveComponentInfo(targetEl)
          : null);
      if (compInfo && compInfo.component) ev.component = compInfo.component;
      if (compInfo && compInfo.componentFile) ev.componentFile = compInfo.componentFile;
    }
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
          if (isXrayBadgeEvent(ev)) return;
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
          if (isXrayBadgeEvent(ev)) return;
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
