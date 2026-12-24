import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import {
  BADGE_CSS_PATH,
  BADGE_HOST_ID,
  BADGE_HOST_TAG,
  BADGE_JS_PATH,
  generateBadgeCss,
  generateBadgeScript,
} from "../src/client/badge.js";
import { startProxyServer, type ProxyServerHandle } from "../src/proxy/server.js";
import { RingBuffer } from "../src/store/ring-buffer.js";

interface FakeNode {
  tagName: string;
  id: string;
  className: string;
  type?: string;
  value?: string;
  hidden: boolean;
  textContent: string;
  attributes: Record<string, string>;
  children: FakeNode[];
  parentNode: FakeNode | null;
  shadowRoot?: FakeNode;
  listeners: Map<string, Array<(ev?: unknown) => void>>;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  appendChild(child: FakeNode): FakeNode;
  removeChild(child: FakeNode): FakeNode;
  get firstChild(): FakeNode | null;
  addEventListener(type: string, fn: (ev?: unknown) => void): void;
  dispatchEvent(type: string, ev?: unknown): void;
  attachShadow?(init: { mode: string }): FakeNode;
  focus?(): void;
  select?(): void;
}

function makeFakeNode(tagName: string): FakeNode {
  const node: FakeNode = {
    tagName: tagName.toUpperCase(),
    id: "",
    className: "",
    hidden: false,
    textContent: "",
    attributes: {},
    children: [],
    parentNode: null,
    listeners: new Map(),
    setAttribute(name: string, value: string) {
      this.attributes[name] = String(value);
      if (name === "id") {
        this.id = String(value);
      } else if (name === "class") {
        this.className = String(value);
      }
    },
    getAttribute(name: string) {
      return name in this.attributes ? (this.attributes[name] ?? null) : null;
    },
    appendChild(child: FakeNode) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    removeChild(child: FakeNode) {
      const idx = this.children.indexOf(child);
      if (idx !== -1) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    },
    get firstChild() {
      return this.children[0] ?? null;
    },
    addEventListener(type: string, fn: (ev?: unknown) => void) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    },
    dispatchEvent(type: string, ev?: unknown) {
      for (const fn of this.listeners.get(type) ?? []) {
        fn(ev);
      }
    },
    attachShadow() {
      const root = makeFakeNode("#shadow-root");
      this.shadowRoot = root;
      return root;
    },
    focus() {},
    select() {},
  };
  return node;
}

function findByRole(root: FakeNode, role: string): FakeNode | null {
  if (root.getAttribute("data-xray-role") === role) {
    return root;
  }
  for (const child of root.children) {
    const hit = findByRole(child, role);
    if (hit) return hit;
  }
  return null;
}

function findByClass(root: FakeNode, cls: string): FakeNode | null {
  const classes = root.className.split(/\s+/).filter(Boolean);
  if (classes.includes(cls)) {
    return root;
  }
  for (const child of root.children) {
    const hit = findByClass(child, cls);
    if (hit) return hit;
  }
  return null;
}

function findByTag(root: FakeNode, tagName: string): FakeNode | null {
  const target = tagName.toUpperCase();
  if (root.tagName === target) {
    return root;
  }
  for (const child of root.children) {
    const hit = findByTag(child, target);
    if (hit) return hit;
  }
  return null;
}

function collectText(node: FakeNode): string {
  let out = node.textContent;
  for (const child of node.children) {
    out += collectText(child);
  }
  return out;
}

interface FakeEventSourceInstance {
  url: string;
  closed: boolean;
  listeners: Map<string, Array<(ev?: unknown) => void>>;
  onerror: ((ev?: unknown) => void) | null;
  addEventListener(type: string, fn: (ev?: unknown) => void): void;
  emit(type: string, data?: unknown): void;
  close(): void;
}

function createBadgeHarness(options: {
  pathname?: string;
  inIframe?: boolean;
  clipboardAvailable?: boolean;
  execCommandResult?: boolean;
  initialCollapsed?: boolean;
  fetchHandler?: (url: string) => unknown;
} = {}) {
  const body = makeFakeNode("body");
  const documentElement = makeFakeNode("html");
  documentElement.appendChild(body);
  const byId = new Map<string, FakeNode>();
  const docListeners = new Map<string, Array<(ev?: unknown) => void>>();
  const winListeners = new Map<string, Array<(ev?: unknown) => void>>();
  const storage = new Map<string, string>();
  if (options.initialCollapsed) {
    storage.set("__xray_badge_collapsed", "1");
  }
  const copiedTexts: string[] = [];
  const execCommands: Array<{ cmd: string; bufferValue: string }> = [];
  const fetchUrls: string[] = [];
  const eventSources: FakeEventSourceInstance[] = [];
  const timers = new Map<number, () => void>();
  let nextTimerId = 1;

  const origAppend = body.appendChild.bind(body);
  body.appendChild = (child: FakeNode) => {
    if (child.id) {
      byId.set(child.id, child);
    }
    return origAppend(child);
  };

  const document: Record<string, unknown> = {
    readyState: "complete",
    visibilityState: "visible",
    body,
    documentElement,
    createElement: (tag: string) => makeFakeNode(tag),
    createElementNS: (_ns: string, tag: string) => makeFakeNode(tag),
    getElementById: (id: string) => byId.get(id) ?? null,
    addEventListener: (type: string, fn: (ev?: unknown) => void) => {
      const list = docListeners.get(type) ?? [];
      list.push(fn);
      docListeners.set(type, list);
    },
    execCommand: (cmd: string) => {
      const host = byId.get(BADGE_HOST_ID);
      const buf = host?.shadowRoot ? findByClass(host.shadowRoot, "xb-copy-buffer") : null;
      execCommands.push({ cmd, bufferValue: buf?.value ?? "" });
      return options.execCommandResult ?? true;
    },
  };

  class FakeEventSource implements FakeEventSourceInstance {
    url: string;
    closed = false;
    listeners = new Map<string, Array<(ev?: unknown) => void>>();
    onerror: ((ev?: unknown) => void) | null = null;
    constructor(url: string) {
      this.url = url;
      eventSources.push(this);
    }
    addEventListener(type: string, fn: (ev?: unknown) => void) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    emit(type: string, data?: unknown) {
      for (const fn of this.listeners.get(type) ?? []) {
        fn({ data: data !== undefined ? JSON.stringify(data) : "" });
      }
    }
    close() {
      this.closed = true;
    }
  }

  const location = {
    pathname: options.pathname ?? "/checkout",
    href: `http://127.0.0.1:4100${options.pathname ?? "/checkout"}`,
    origin: "http://127.0.0.1:4100",
  };

  const navigator: Record<string, unknown> =
    options.clipboardAvailable === false
      ? {}
      : {
          clipboard: {
            writeText: async (text: string) => {
              copiedTexts.push(text);
            },
          },
        };

  const sessionStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, v);
    },
  };

  const fetchImpl = async (url: string) => {
    fetchUrls.push(url);
    const data = options.fetchHandler ? options.fetchHandler(url) : null;
    if (data === null || data === undefined) {
      return { ok: false, status: 404, json: async () => ({}) };
    }
    return { ok: true, status: 200, json: async () => data };
  };

  const topSentinel = {};
  const win: Record<string, unknown> = {
    location,
    navigator,
    sessionStorage,
    fetch: fetchImpl,
    EventSource: FakeEventSource,
    addEventListener: (type: string, fn: (ev?: unknown) => void) => {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
  };
  win["self"] = win;
  win["top"] = options.inIframe ? topSentinel : win;

  const sandbox = {
    window: win,
    document,
    location,
    navigator,
    sessionStorage,
    EventSource: FakeEventSource,
    encodeURIComponent,
    setTimeout: (fn: () => void) => {
      const id = nextTimerId++;
      timers.set(id, fn);
      return id;
    },
    clearTimeout: (id: number) => {
      timers.delete(id);
    },
  };

  const script = generateBadgeScript();
  const run = () => {
    vm.runInNewContext(script, sandbox);
  };

  const flushTimers = () => {
    const entries = [...timers.entries()];
    timers.clear();
    for (const [, fn] of entries) {
      fn();
    }
  };

  const flushMicrotasks = async () => {
    for (let i = 0; i < 20; i += 1) {
      await Promise.resolve();
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
  };

  const dispatchDoc = (type: string, ev?: unknown) => {
    for (const fn of docListeners.get(type) ?? []) {
      fn(ev);
    }
  };

  const dispatchWin = (type: string, ev?: unknown) => {
    for (const fn of winListeners.get(type) ?? []) {
      fn(ev);
    }
  };

  const getHost = () => byId.get(BADGE_HOST_ID) ?? null;

  return {
    run,
    body,
    document,
    storage,
    copiedTexts,
    execCommands,
    fetchUrls,
    eventSources,
    flushTimers,
    flushMicrotasks,
    dispatchDoc,
    dispatchWin,
    getHost,
  };
}

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function rawRequest(
  url: string,
  options: { method?: string; headers?: http.OutgoingHttpHeaders } = {},
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      { method: options.method ?? "GET", headers: options.headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("corner badge static hygiene", () => {
  it("parses cleanly and avoids unsafe DOM, inline styles, and data URIs", () => {
    const js = generateBadgeScript();
    expect(() => new vm.Script(js)).not.toThrow();

    const forbidden = [
      "innerHTML",
      "outerHTML",
      "insertAdjacentHTML",
      "document.write",
      "eval(",
      "new Function",
      "<style",
      'setAttribute("style"',
      ".style.",
      "data:image/",
    ];
    for (const token of forbidden) {
      expect(js).not.toContain(token);
    }
  });

  it("includes required Shadow-DOM, accessibility, motion, and print CSS rules", () => {
    const css = generateBadgeCss();
    expect(css).toContain(":host");
    expect(css).toContain("position: fixed");
    expect(css).toContain("z-index: 2147483647");
    expect(css).toContain("prefers-reduced-motion");
    expect(css).toContain("@media print");
    expect(css).toContain(".xb-copy-buffer");
    expect(css).toContain(":active");
    expect(css).toContain("cubic-bezier(0.23, 1, 0.32, 1)");
    expect(css).not.toContain("transition: all");
  });
});

describe("corner badge Shadow-DOM runtime", () => {
  it("mounts Shadow DOM with external stylesheet, reveals on load, is idempotent, and skips internal/iframe pages", async () => {
    const h = createBadgeHarness({
      fetchHandler: () => ({ totalGroups: 0, groups: [], reproPrompt: "" }),
    });
    h.run();
    h.run(); // Idempotent second call.

    expect(h.body.children).toHaveLength(1);
    const host = h.getHost();
    expect(host).not.toBeNull();
    expect(host?.tagName).toBe(BADGE_HOST_TAG.toUpperCase());
    expect(host?.getAttribute("data-xray-internal")).toBe("true");
    expect(host?.shadowRoot).toBeDefined();

    const shadow = host!.shadowRoot!;
    const link = findByTag(shadow, "link");
    expect(link?.getAttribute("rel")).toBe("stylesheet");
    expect(link?.getAttribute("href")).toBe(BADGE_CSS_PATH);

    const shell = findByClass(shadow, "xb-shell");
    expect(shell?.hidden).toBe(true);
    link?.dispatchEvent("load");
    expect(shell?.hidden).toBe(false);

    const uiLink = findByRole(shadow, "ui");
    expect(uiLink?.getAttribute("href")).toBe("/__xray/ui");
    expect(uiLink?.getAttribute("target")).toBe("_blank");
    expect(uiLink?.getAttribute("rel")).toBe("noopener noreferrer");

    await h.flushMicrotasks();

    // Skips mounting on /__xray/* routes.
    const internal = createBadgeHarness({ pathname: "/__xray/ui" });
    internal.run();
    expect(internal.getHost()).toBeNull();

    // Skips mounting inside iframes.
    const iframe = createBadgeHarness({ inIframe: true });
    iframe.run();
    expect(iframe.getHost()).toBeNull();
  });

  it("tracks live error counts via SSE, toggles popover, closes on Escape, and persists collapse state", async () => {
    let errorCount = 2;
    let groups = [
      { category: "http", summary: "POST /api/pay -> 500", count: 3, location: "server.mjs:12" },
      { category: "console", summary: "TypeError: boom", count: 1 },
    ];

    const h = createBadgeHarness({
      fetchHandler: (url) => {
        if (url.startsWith("/__xray/api/errors")) {
          return { totalGroups: errorCount, groups, reproPrompt: "Fix these errors" };
        }
        return null;
      },
    });
    h.run();
    await h.flushMicrotasks();

    const shadow = h.getHost()!.shadowRoot!;
    const statusBtn = findByRole(shadow, "status")!;
    const popover = findByClass(shadow, "xb-popover")!;
    const countChip = findByClass(statusBtn, "xb-count")!;
    const bar = findByClass(shadow, "xb-bar")!;
    const collapseBtn = findByRole(shadow, "collapse")!;
    const expandBtn = findByRole(shadow, "expand")!;
    const pip = findByClass(expandBtn, "xb-pip")!;

    expect(countChip.textContent).toBe("2 errors");
    expect(bar.className).toContain("has-errors");
    expect(pip.textContent).toBe("2");
    expect(pip.hidden).toBe(false);

    // Toggle popover open and inspect content.
    statusBtn.dispatchEvent("click");
    expect(popover.hidden).toBe(false);
    expect(statusBtn.getAttribute("aria-expanded")).toBe("true");
    expect(collectText(popover)).toContain("POST /api/pay -> 500");
    expect(collectText(popover)).toContain("x3");
    expect(collectText(popover)).toContain("server.mjs:12");

    // Close popover with Escape.
    h.dispatchDoc("keydown", { key: "Escape" });
    expect(popover.hidden).toBe(true);
    expect(statusBtn.getAttribute("aria-expanded")).toBe("false");

    // Collapse & persist to sessionStorage.
    collapseBtn.dispatchEvent("click");
    expect(bar.hidden).toBe(true);
    expect(expandBtn.hidden).toBe(false);
    expect(h.storage.get("__xray_badge_collapsed")).toBe("1");

    // Expand again.
    expandBtn.dispatchEvent("click");
    expect(bar.hidden).toBe(false);
    expect(expandBtn.hidden).toBe(true);
    expect(h.storage.get("__xray_badge_collapsed")).toBe("0");

    // SSE events update count.
    errorCount = 1;
    groups = [{ category: "asset", summary: "404 logo.svg", count: 1 }];
    h.eventSources[0]!.emit("events", { count: 1 });
    h.flushTimers();
    await h.flushMicrotasks();
    expect(countChip.textContent).toBe("1 error");

    // SSE cleared resets count to 0.
    h.eventSources[0]!.emit("cleared", {});
    expect(countChip.textContent).toBe("0");
    expect(pip.hidden).toBe(true);
    expect(bar.className).not.toContain("has-errors");

    // Closes EventSource on visibility hidden and reconnects on visible.
    expect(h.eventSources).toHaveLength(1);
    h.document["visibilityState"] = "hidden";
    h.dispatchDoc("visibilitychange");
    expect(h.eventSources[0]!.closed).toBe(true);

    h.document["visibilityState"] = "visible";
    h.dispatchDoc("visibilitychange");
    expect(h.eventSources).toHaveLength(2);
    expect(h.eventSources[1]!.closed).toBe(false);

    // Closes EventSource on pagehide.
    h.dispatchWin("pagehide");
    expect(h.eventSources[1]!.closed).toBe(true);
  });

  it("handles one-click Copy Repro across failing trace, top error actionId, errors-only, empty, and execCommand fallback", async () => {
    // 1. Failing latest action trace.
    const failing = createBadgeHarness({
      fetchHandler: (url) => {
        if (url.startsWith("/__xray/api/errors")) {
          return { totalGroups: 1, groups: [{ category: "http", summary: "500" }], reproPrompt: "ERR_PROMPT" };
        }
        if (url === "/__xray/api/trace") {
          return {
            actionId: "a2",
            trace: {
              actionId: "a2",
              steps: [{ event: { kind: "http", status: 500 } }],
            },
            reproPrompt: "TRACE_PROMPT_A2",
          };
        }
        return null;
      },
    });
    failing.run();
    await failing.flushMicrotasks();
    const failCopy = findByRole(failing.getHost()!.shadowRoot!, "copy")!;
    failCopy.dispatchEvent("click");
    await failing.flushMicrotasks();
    expect(failing.copiedTexts).toEqual(["TRACE_PROMPT_A2"]);
    expect(collectText(failCopy)).toContain("Copied");

    // 2. Clean latest action, but top error group references latestActionId a1.
    const fallbackAction = createBadgeHarness({
      fetchHandler: (url) => {
        if (url.startsWith("/__xray/api/errors")) {
          return {
            totalGroups: 1,
            groups: [{ category: "console", summary: "TypeError", latestActionId: "a1" }],
            reproPrompt: "ERR_PROMPT",
          };
        }
        if (url === "/__xray/api/trace") {
          return {
            actionId: "a2",
            trace: {
              actionId: "a2",
              steps: [{ event: { kind: "http", status: 200 } }],
            },
            reproPrompt: "CLEAN_PROMPT",
          };
        }
        if (url === "/__xray/api/trace?actionId=a1") {
          return {
            actionId: "a1",
            trace: {
              actionId: "a1",
              steps: [{ event: { kind: "console_error", message: "boom" } }],
            },
            reproPrompt: "FAILING_A1_PROMPT",
          };
        }
        return null;
      },
    });
    fallbackAction.run();
    await fallbackAction.flushMicrotasks();
    findByRole(fallbackAction.getHost()!.shadowRoot!, "copy")!.dispatchEvent("click");
    await fallbackAction.flushMicrotasks();
    expect(fallbackAction.copiedTexts).toEqual(["FAILING_A1_PROMPT"]);

    // 3. No actions (trace: null) with errors -> copies errors repro prompt.
    const errorsOnly = createBadgeHarness({
      fetchHandler: (url) => {
        if (url.startsWith("/__xray/api/errors")) {
          return {
            totalGroups: 1,
            groups: [{ category: "server", summary: "DB crashed" }],
            reproPrompt: "ERRORS_ONLY_PROMPT",
          };
        }
        if (url === "/__xray/api/trace") {
          return { actionId: null, trace: null, reproPrompt: "" };
        }
        return null;
      },
    });
    errorsOnly.run();
    await errorsOnly.flushMicrotasks();
    findByRole(errorsOnly.getHost()!.shadowRoot!, "copy")!.dispatchEvent("click");
    await errorsOnly.flushMicrotasks();
    expect(errorsOnly.copiedTexts).toEqual(["ERRORS_ONLY_PROMPT"]);

    // 4. Empty store (0 actions, 0 errors) -> does NOT touch clipboard.
    const empty = createBadgeHarness({
      fetchHandler: (url) => {
        if (url.startsWith("/__xray/api/errors")) {
          return { totalGroups: 0, groups: [], reproPrompt: "" };
        }
        if (url === "/__xray/api/trace") {
          return { actionId: null, trace: null, reproPrompt: "" };
        }
        return null;
      },
    });
    empty.run();
    await empty.flushMicrotasks();
    const emptyCopy = findByRole(empty.getHost()!.shadowRoot!, "copy")!;
    emptyCopy.dispatchEvent("click");
    await empty.flushMicrotasks();
    expect(empty.copiedTexts).toEqual([]);
    expect(collectText(emptyCopy)).toContain("No trace yet");

    // 5. execCommand fallback when navigator.clipboard is unavailable.
    const fallbackClip = createBadgeHarness({
      clipboardAvailable: false,
      execCommandResult: true,
      fetchHandler: (url) => {
        if (url.startsWith("/__xray/api/errors")) {
          return { totalGroups: 0, groups: [], reproPrompt: "" };
        }
        if (url === "/__xray/api/trace") {
          return {
            actionId: "a3",
            trace: {
              actionId: "a3",
              steps: [{ event: { kind: "http", status: 500 } }],
            },
            reproPrompt: "FALLBACK_CLIP_PROMPT",
          };
        }
        return null;
      },
    });
    fallbackClip.run();
    await fallbackClip.flushMicrotasks();
    const fallbackCopyBtn = findByRole(fallbackClip.getHost()!.shadowRoot!, "copy")!;
    fallbackCopyBtn.dispatchEvent("click");
    await fallbackClip.flushMicrotasks();
    expect(fallbackClip.execCommands).toEqual([
      { cmd: "copy", bufferValue: "FALLBACK_CLIP_PROMPT" },
    ]);
    expect(collectText(fallbackCopyBtn)).toContain("Copied");
  });
});

describe("corner badge proxy integration", () => {
  let upstream: http.Server | null = null;
  let proxy: ProxyServerHandle | null = null;
  let tmpDir = "";
  let upstreamHits = 0;

  afterEach(async () => {
    if (proxy) {
      await proxy.close();
      proxy = null;
    }
    if (upstream) {
      upstream.closeAllConnections?.();
      await new Promise<void>((resolve) => upstream!.close(() => resolve()));
      upstream = null;
    }
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      tmpDir = "";
    }
  });

  async function startFixture(badge: boolean) {
    upstreamHits = 0;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "xray-badge-test-"));
    const store = new RingBuffer({ dir: tmpDir });

    upstream = http.createServer((_req, res) => {
      upstreamHits += 1;
      const html = "<!doctype html><html><head><title>App</title></head><body>Hello</body></html>";
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; script-src 'nonce-abc123'",
      });
      res.end(html);
    });

    await new Promise<void>((resolve) => upstream!.listen(0, "127.0.0.1", resolve));
    const addr = upstream.address();
    const upstreamPort = typeof addr === "object" && addr ? addr.port : 0;

    proxy = await startProxyServer({
      target: `http://127.0.0.1:${upstreamPort}`,
      host: "127.0.0.1",
      port: 0,
      store,
      badge,
    });
    return { store, proxy };
  }

  it("keeps badge disabled and returns 404 for badge assets by default", async () => {
    const { store, proxy: p } = await startFixture(false);

    const page = await rawRequest(`${p.url}/`, { headers: { Accept: "text/html" } });
    expect(page.status).toBe(200);
    const html = page.body.toString("utf8");
    expect(html).toContain('<script src="/__xray/client.js" nonce="abc123"></script>');
    expect(html).not.toContain(BADGE_JS_PATH);
    expect(String(page.headers["content-security-policy"])).not.toContain("style-src");

    const jsRes = await rawRequest(`${p.url}${BADGE_JS_PATH}`);
    const cssRes = await rawRequest(`${p.url}${BADGE_CSS_PATH}`);
    expect(jsRes.status).toBe(404);
    expect(cssRes.status).toBe(404);
    expect(store.readAll()).toHaveLength(1); // Only the proxied HTML request.
  });

  it("injects deferred badge script, relaxes style-src 'self', and serves badge assets when enabled", async () => {
    const { store, proxy: p } = await startFixture(true);

    // Asset routes produce 0 upstream hits and 0 recorded events.
    const jsGet = await rawRequest(`${p.url}${BADGE_JS_PATH}`);
    expect(jsGet.status).toBe(200);
    expect(String(jsGet.headers["content-type"])).toContain("application/javascript");
    expect(jsGet.headers["cache-control"]).toBe("no-store");
    expect(jsGet.headers["x-content-type-options"]).toBe("nosniff");
    expect(Number(jsGet.headers["content-length"])).toBe(jsGet.body.byteLength);

    const jsHead = await rawRequest(`${p.url}${BADGE_JS_PATH}`, { method: "HEAD" });
    expect(jsHead.status).toBe(200);
    expect(jsHead.body.byteLength).toBe(0);

    const cssGet = await rawRequest(`${p.url}${BADGE_CSS_PATH}`);
    expect(cssGet.status).toBe(200);
    expect(String(cssGet.headers["content-type"])).toContain("text/css");
    expect(cssGet.headers["cache-control"]).toBe("no-store");
    expect(cssGet.headers["x-content-type-options"]).toBe("nosniff");
    expect(Number(cssGet.headers["content-length"])).toBe(cssGet.body.byteLength);

    const cssHead = await rawRequest(`${p.url}${BADGE_CSS_PATH}`, { method: "HEAD" });
    expect(cssHead.status).toBe(200);
    expect(cssHead.body.byteLength).toBe(0);

    const jsPost = await rawRequest(`${p.url}${BADGE_JS_PATH}`, { method: "POST" });
    const cssPost = await rawRequest(`${p.url}${BADGE_CSS_PATH}`, { method: "POST" });
    expect(jsPost.status).toBe(405);
    expect(cssPost.status).toBe(405);
    expect(upstreamHits).toBe(0);
    expect(store.readAll()).toHaveLength(0);

    const page = await rawRequest(`${p.url}/`, { headers: { Accept: "text/html" } });
    expect(page.status).toBe(200);
    expect(Number(page.headers["content-length"])).toBe(page.body.byteLength);
    const html = page.body.toString("utf8");
    expect(html).toContain('<script src="/__xray/client.js" nonce="abc123"></script>');
    expect(html).toContain(
      `<script src="${BADGE_JS_PATH}" nonce="abc123" defer></script>`,
    );
    const csp = String(page.headers["content-security-policy"]);
    expect(csp).toContain("style-src 'self'");
    expect(csp).not.toContain("unsafe-inline");
    expect(cssGet.body.toString("utf8")).toContain(".xb-cat-db");
    expect(jsGet.body.toString("utf8")).toContain('ev.kind === "db_query"');
    expect(jsGet.body.toString("utf8")).toContain('if (category === "db") return "xb-cat xb-cat-db"');
  });
});
