import vm from "node:vm";
import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { generateClientScript } from "../src/client/inject.js";
import {
  DEFAULT_CLIENT_SCRIPT_SRC,
  extractScriptNonce,
  injectScriptIntoHtml,
  isHtmlContentType,
  isHtmlLikelyRequest,
  prepareInjectedHtmlResponse,
  relaxCspForXray,
} from "../src/proxy/html-inject.js";

describe("html-inject", () => {
  it("detects HTML content types and likely HTML requests", () => {
    expect(isHtmlContentType("text/html; charset=utf-8")).toBe(true);
    expect(isHtmlContentType("application/xhtml+xml")).toBe(true);
    expect(isHtmlContentType("application/json")).toBe(false);
    expect(isHtmlContentType(undefined)).toBe(false);

    expect(isHtmlLikelyRequest({ accept: "text/html,application/xhtml+xml" }, "GET")).toBe(true);
    expect(isHtmlLikelyRequest({ "sec-fetch-dest": "document" }, "HEAD")).toBe(true);
    expect(isHtmlLikelyRequest({ "sec-fetch-mode": "navigate" }, "GET")).toBe(true);
    expect(isHtmlLikelyRequest({ accept: "text/html" }, "POST")).toBe(false);
    expect(isHtmlLikelyRequest({ accept: "application/json" }, "GET")).toBe(false);
  });

  it("injects script tag with priority order, idempotency, and optional nonce", () => {
    const withHead = injectScriptIntoHtml("<!doctype html><HEAD lang=\"en\"><title>T</title></head><body></body>");
    expect(withHead.injected).toBe(true);
    expect(withHead.html).toContain(`<HEAD lang="en"><script src="${DEFAULT_CLIENT_SCRIPT_SRC}"></script>`);

    const secondPass = injectScriptIntoHtml(withHead.html);
    expect(secondPass.injected).toBe(false);
    expect(secondPass.html).toBe(withHead.html);

    const bodyOnly = injectScriptIntoHtml("<body><main>hi</main></body>");
    expect(bodyOnly.injected).toBe(true);
    expect(bodyOnly.html).toBe(`<body><script src="${DEFAULT_CLIENT_SCRIPT_SRC}"></script><main>hi</main></body>`);

    const doctypeOnly = injectScriptIntoHtml("<!doctype html><p>$&</p>");
    expect(doctypeOnly.injected).toBe(true);
    expect(doctypeOnly.html).toBe(`<!doctype html><script src="${DEFAULT_CLIENT_SCRIPT_SRC}"></script><p>$&</p>`);

    const fragment = injectScriptIntoHtml("<div>fragment</div>", "/__xray/client.js", "abc123");
    expect(fragment.injected).toBe(true);
    expect(fragment.html).toBe(`<script src="/__xray/client.js" nonce="abc123"></script><div>fragment</div>`);
  });

  it("relaxes strict CSP headers and extracts nonces", () => {
    expect(
      relaxCspForXray("default-src 'none'; script-src https://cdn.example.com 'nonce-xyz123'; img-src https:"),
    ).toBe(
      "default-src 'none'; script-src https://cdn.example.com 'nonce-xyz123' 'self'; img-src https:; connect-src 'self'",
    );

    expect(extractScriptNonce("default-src 'none'; script-src 'nonce-xyz123' https://cdn.example.com")).toBe(
      "xyz123",
    );

    expect(relaxCspForXray("script-src 'none'; connect-src 'none'")).toBe(
      "script-src 'self'; connect-src 'self'",
    );

    const permissive = "default-src 'self'; script-src 'self' https://cdn.example.com; connect-src *";
    expect(relaxCspForXray(permissive)).toBe(permissive);

    expect(
      relaxCspForXray([
        "default-src 'none'",
        "script-src https://a.example.com",
      ]),
    ).toEqual([
      "default-src 'none'; script-src 'self'; connect-src 'self'",
      "script-src https://a.example.com 'self'",
    ]);
  });

  it("decompresses gzip, deflate, and brotli UTF-8 HTML and updates Content-Length", () => {
    const html = "<!doctype html><html><head><title>Café — €99</title></head><body>Hi 🚀</body></html>";
    const rawBuf = Buffer.from(html, "utf8");

    const cases: Array<{ encoding: string; encoded: Buffer }> = [
      { encoding: "gzip", encoded: zlib.gzipSync(rawBuf) },
      { encoding: "deflate", encoded: zlib.deflateSync(rawBuf) },
      { encoding: "br", encoded: zlib.brotliCompressSync(rawBuf) },
    ];

    for (const { encoding, encoded } of cases) {
      const result = prepareInjectedHtmlResponse(encoded, {
        "content-type": "text/html; charset=utf-8",
        "content-encoding": encoding,
        "transfer-encoding": "chunked",
        "content-length": String(encoded.byteLength),
        etag: '"abc"',
        "content-security-policy": "default-src 'none'; script-src 'nonce-n1'",
      });

      expect(result.injected).toBe(true);
      expect(result.headers["content-encoding"]).toBeUndefined();
      expect(result.headers["transfer-encoding"]).toBeUndefined();
      expect(result.headers["etag"]).toBeUndefined();
      expect(Number(result.headers["content-length"])).toBe(result.body.byteLength);
      const outHtml = result.body.toString("utf8");
      expect(outHtml).toContain('<script src="/__xray/client.js" nonce="n1"></script>');
      expect(outHtml).toContain("Café — €99");
      expect(outHtml).toContain("🚀");
      expect(String(result.headers["content-security-policy"])).toContain("connect-src 'self'");
    }

    const corrupt = Buffer.from("not-valid-gzip");
    const passthrough = prepareInjectedHtmlResponse(corrupt, {
      "content-type": "text/html",
      "content-encoding": "gzip",
    });
    expect(passthrough.injected).toBe(false);
    expect(passthrough.body).toEqual(corrupt);
    expect(passthrough.headers["content-encoding"]).toBe("gzip");

    const unknown = prepareInjectedHtmlResponse(rawBuf, {
      "content-type": "text/html",
      "content-encoding": "zstd",
    });
    expect(unknown.injected).toBe(false);
    expect(unknown.body).toEqual(rawBuf);
  });
});

interface RecordedFetchCall {
  url: string;
  headers: Record<string, string>;
  body?: string;
}

function createBrowserHarness(options: { allowHeaderOrigins?: string[] } = {}) {
  const docListeners = new Map<string, Array<(ev: unknown) => void>>();
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  const fetchCalls: RecordedFetchCall[] = [];
  const ingestPayloads: Array<{ events: Array<Record<string, unknown>> }> = [];
  const xhrHeaders: Array<{ url: string; headers: Record<string, string> }> = [];
  const storage = new Map<string, string>();
  const consoleCalls: unknown[][] = [];

  const location = {
    origin: "http://127.0.0.1:4100",
    href: "http://127.0.0.1:4100/checkout?step=1",
    pathname: "/checkout",
    search: "?step=1",
    hash: "",
  };

  const addListener = (
    map: Map<string, Array<(ev: unknown) => void>>,
    type: string,
    fn: (ev: unknown) => void,
  ) => {
    const list = map.get(type) ?? [];
    list.push(fn);
    map.set(type, list);
  };

  const dispatch = (
    map: Map<string, Array<(ev: unknown) => void>>,
    type: string,
    ev: unknown,
  ) => {
    for (const fn of map.get(type) ?? []) {
      fn(ev);
    }
  };

  function FakeXHR(this: {
    __method?: string;
    __url?: string;
    __headers?: Record<string, string>;
    __listeners?: Record<string, Array<() => void>>;
  }) {
    this.__headers = {};
    this.__listeners = {};
  }
  FakeXHR.prototype.open = function (method: string, url: string) {
    this.__method = method;
    this.__url = url;
  };
  FakeXHR.prototype.setRequestHeader = function (name: string, value: string) {
    this.__headers[name] = value;
  };
  FakeXHR.prototype.addEventListener = function (type: string, fn: () => void) {
    this.__listeners[type] = this.__listeners[type] ?? [];
    this.__listeners[type].push(fn);
  };
  FakeXHR.prototype.send = function () {
    xhrHeaders.push({ url: this.__url ?? "", headers: { ...this.__headers } });
    for (const fn of this.__listeners?.["loadend"] ?? []) {
      fn();
    }
  };

  const fakeFetch = async (input: unknown, init?: { headers?: unknown; body?: string }) => {
    const url =
      typeof input === "string"
        ? input
        : input && typeof (input as { url?: unknown }).url === "string"
          ? (input as { url: string }).url
          : String(input);
    const headersObj: Record<string, string> = {};
    if (init?.headers) {
      const h = new Headers(init.headers as ConstructorParameters<typeof Headers>[0]);
      h.forEach((v, k) => {
        headersObj[k] = v;
      });
    }
    if (url === "/__xray/ingest" && typeof init?.body === "string") {
      ingestPayloads.push(JSON.parse(init.body));
    } else {
      fetchCalls.push({
        url,
        headers: headersObj,
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
      });
    }
    return { status: 200, ok: true };
  };

  const document = {
    visibilityState: "visible",
    addEventListener: (type: string, fn: (ev: unknown) => void) =>
      addListener(docListeners, type, fn),
  };

  const history = {
    pushState: (_state: unknown, _title: string, nextUrl?: string) => {
      if (nextUrl) {
        const parsed = new URL(nextUrl, location.href);
        location.href = parsed.href;
        location.pathname = parsed.pathname;
        location.search = parsed.search;
        location.hash = parsed.hash;
      }
    },
  };

  const sessionStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, v);
    },
  };

  const navigator = {
    sendBeacon: (url: string, body: unknown) => {
      if (url === "/__xray/ingest" && typeof body === "string") {
        ingestPayloads.push(JSON.parse(body));
      }
      return true;
    },
  };

  const consoleStub = {
    error: (...args: unknown[]) => {
      consoleCalls.push(args);
    },
  };

  const windowObj: Record<string, unknown> = {
    fetch: fakeFetch,
    addEventListener: (type: string, fn: (ev: unknown) => void) =>
      addListener(winListeners, type, fn),
    document,
    location,
    history,
    sessionStorage,
    navigator,
    console: consoleStub,
  };

  const sandbox: Record<string, unknown> = {
    window: windowObj,
    document,
    location,
    history,
    sessionStorage,
    navigator,
    console: consoleStub,
    URL,
    Headers,
    Request,
    XMLHttpRequest: FakeXHR,
    setTimeout,
    clearTimeout,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    WeakSet,
  };

  const context = vm.createContext(sandbox);
  const script = generateClientScript(options);
  new vm.Script(script).runInContext(context);

  const flushNow = () => {
    dispatch(winListeners, "pagehide", {});
  };

  return {
    script,
    context,
    windowObj,
    fetchCalls,
    xhrHeaders,
    ingestPayloads,
    consoleCalls,
    emitDoc: (type: string, ev: unknown) => dispatch(docListeners, type, ev),
    emitWin: (type: string, ev: unknown) => dispatch(winListeners, type, ev),
    runScriptAgain: () => new vm.Script(script).runInContext(context),
    flushNow,
    getEvents: () => ingestPayloads.flatMap((p) => p.events),
  };
}

describe("client/inject", () => {
  it("runs cleanly, is idempotent, stamps X-Xray-Action selectively, and skips /__xray/ingest", async () => {
    const h = createBrowserHarness({
      allowHeaderOrigins: ["https://api.allowed.test"],
    });

    // Running twice must not double-install listeners.
    h.runScriptAgain();

    h.emitDoc("click", {
      target: {
        nodeType: 1,
        tagName: "BUTTON",
        id: "pay-btn",
        innerText: "Pay $49",
        getAttribute: () => null,
        closest: function () {
          return this;
        },
      },
    });

    const winFetch = h.windowObj["fetch"] as (u: string, i?: unknown) => Promise<unknown>;
    await winFetch("/api/pay", { method: "POST" });
    await winFetch("https://other.example.com/analytics", { method: "POST" });
    await winFetch("https://api.allowed.test/v1/charge", { method: "POST" });
    await winFetch("/__xray/ingest", { method: "POST", body: '{"events":[]}' });

    vm.runInContext(
      `
      var x1 = new XMLHttpRequest(); x1.open("POST", "/api/xhr"); x1.send();
      var x2 = new XMLHttpRequest(); x2.open("POST", "https://blocked.example.com/x"); x2.send();
      `,
      h.context,
    );

    expect(h.fetchCalls[0]?.headers["x-xray-action"]).toBe("a1");
    expect(h.fetchCalls[1]?.headers["x-xray-action"]).toBeUndefined();
    expect(h.fetchCalls[2]?.headers["x-xray-action"]).toBe("a1");
    expect(h.xhrHeaders[0]?.headers["X-Xray-Action"]).toBe("a1");
    expect(h.xhrHeaders[1]?.headers["X-Xray-Action"]).toBeUndefined();

    h.flushNow();
    const uiEvents = h.getEvents().filter((e) => e["kind"] === "ui_action");
    expect(uiEvents).toHaveLength(1);
    expect(uiEvents[0]?.["actionId"]).toBe("a1");
    expect(uiEvents[0]?.["target"]).toBe("button#pay-btn");
    expect(uiEvents[0]?.["label"]).toBe("Pay $49");
  });

  it("captures console.error, window.onerror, unhandledrejection, and asset errors without leaking password values", () => {
    const h = createBrowserHarness();

    h.emitDoc("click", {
      target: {
        nodeType: 1,
        tagName: "INPUT",
        type: "password",
        id: "pw",
        value: "super-secret-input",
        getAttribute: (name: string) => (name === "type" ? "password" : null),
        closest: function () {
          return this;
        },
      },
    });

    vm.runInContext(
      `console.error("fail", new TypeError("bad state"));`,
      h.context,
    );
    const runtimeErr = vm.runInContext(
      `new TypeError("Cannot read properties of undefined")`,
      h.context,
    );
    h.emitWin("error", {
      target: h.windowObj,
      message: "Cannot read properties of undefined",
      error: runtimeErr,
      filename: "checkout.tsx",
      lineno: 62,
      colno: 31,
    });
    const rejErr = vm.runInContext(`new Error("promise exploded")`, h.context);
    h.emitWin("unhandledrejection", { reason: rejErr });
    const rejTypeErr = vm.runInContext(
      `new TypeError("Cannot read properties of undefined (reading 'url')")`,
      h.context,
    );
    h.emitWin("unhandledrejection", { reason: rejTypeErr });
    h.emitWin("error", {
      target: {
        tagName: "IMG",
        currentSrc: "http://127.0.0.1:4100/icons/missing.svg",
      },
    });

    h.flushNow();
    const events = h.getEvents();

    const ui = events.find((e) => e["kind"] === "ui_action");
    expect(ui?.["label"]).toBeUndefined();
    expect(JSON.stringify(events)).not.toContain("super-secret-input");

    expect(
      events.some(
        (e) =>
          e["kind"] === "console_error" &&
          e["source"] === "console.error" &&
          e["actionId"] === "a1",
      ),
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e["kind"] === "console_error" &&
          e["source"] === "window.onerror" &&
          String(e["message"]).includes("TypeError: Cannot read properties of undefined"),
      ),
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e["kind"] === "console_error" &&
          e["source"] === "unhandledrejection" &&
          String(e["message"]).includes("Error: promise exploded"),
      ),
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e["kind"] === "console_error" &&
          e["source"] === "unhandledrejection" &&
          String(e["message"]).includes("TypeError: Cannot read properties of undefined (reading 'url')"),
      ),
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e["kind"] === "asset_error" &&
          e["tagName"] === "img" &&
          String(e["url"]).includes("missing.svg"),
      ),
    ).toBe(true);
    expect(h.consoleCalls).toHaveLength(1);
  });

  it("ignores click and submit events originating from the corner badge", () => {
    const h = createBrowserHarness();

    const hostEl = {
      nodeType: 1,
      tagName: "XRAY-BADGE",
      id: "__xray-badge-host",
      getAttribute: (name: string) => (name === "data-xray-internal" ? "true" : null),
      parentElement: null,
    };

    const shadowBtn = {
      nodeType: 1,
      tagName: "BUTTON",
      id: "",
      getAttribute: () => null,
      parentElement: null,
      getRootNode: () => ({ host: hostEl }),
    };

    const bareBadgeChild = {
      nodeType: 1,
      tagName: "SPAN",
      id: "",
      getAttribute: () => null,
      parentElement: {
        nodeType: 1,
        tagName: "DIV",
        id: "__xray-badge-host",
        getAttribute: () => null,
        parentElement: null,
      },
    };

    // Via composedPath crossing Shadow DOM boundary
    h.emitDoc("click", {
      target: shadowBtn,
      composedPath: () => [shadowBtn, hostEl],
    });
    // Via getRootNode().host fallback
    h.emitDoc("click", { target: shadowBtn });
    // Via parentElement with id="__xray-badge-host"
    h.emitDoc("click", { target: bareBadgeChild });
    // Submit event inside data-xray-internal="true"
    h.emitDoc("submit", {
      target: shadowBtn,
      composedPath: () => [shadowBtn, hostEl],
    });

    // Normal app button should still record
    h.emitDoc("click", {
      target: {
        nodeType: 1,
        tagName: "BUTTON",
        id: "pay-btn",
        innerText: "Pay now",
        getAttribute: () => null,
        parentElement: null,
      },
    });

    h.flushNow();
    const events = h.getEvents();
    const uiEvents = events.filter((e) => e["kind"] === "ui_action");
    expect(uiEvents).toHaveLength(1);
    expect(uiEvents[0]?.["target"]).toBe("button#pay-btn");
  });
});

describe("html-inject badge mode", () => {
  it("relaxes style-src with 'self' only when includeStyleSrc is true and never adds 'unsafe-inline'", () => {
    const strictDefault = "default-src 'none'; script-src 'nonce-n1'";
    expect(relaxCspForXray(strictDefault)).not.toContain("style-src");
    expect(relaxCspForXray(strictDefault, { includeStyleSrc: true })).toBe(
      "default-src 'none'; script-src 'nonce-n1' 'self'; connect-src 'self'; style-src 'self'",
    );

    const existingStyleSrc = "style-src https://fonts.example.com";
    expect(relaxCspForXray(existingStyleSrc, { includeStyleSrc: true })).toBe(
      "style-src https://fonts.example.com 'self'",
    );

    const styleNone = "style-src 'none'; style-src-elem 'none'";
    expect(relaxCspForXray(styleNone, { includeStyleSrc: true })).toBe(
      "style-src 'self'; style-src-elem 'self'",
    );

    const styleElemOnly = "default-src 'none'; style-src-elem https://styles.example.com";
    const relaxedElem = relaxCspForXray(styleElemOnly, { includeStyleSrc: true }) as string;
    expect(relaxedElem).toContain("style-src-elem https://styles.example.com 'self'");
    expect(relaxedElem).not.toContain("; style-src 'self'");
    expect(relaxedElem).not.toContain("unsafe-inline");

    const arr = relaxCspForXray(
      ["default-src 'none'", "style-src https://cdn.example.com"],
      { includeStyleSrc: true },
    ) as string[];
    expect(arr).toEqual([
      "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'",
      "style-src https://cdn.example.com 'self'",
    ]);
    for (const policy of arr) {
      expect(policy).not.toContain("unsafe-inline");
    }
  });

  it("injects deferred badge script with nonce, idempotency, and updated Content-Length", () => {
    const html = "<!doctype html><html><head><title>App</title></head><body>Hi</body></html>";
    const first = injectScriptIntoHtml(html, DEFAULT_CLIENT_SCRIPT_SRC, "n1", {
      badge: true,
    });
    expect(first.injected).toBe(true);
    expect(first.html).toContain('<script src="/__xray/client.js" nonce="n1"></script>');
    expect(first.html).toContain('<script src="/__xray/badge.js" nonce="n1" defer></script>');

    const second = injectScriptIntoHtml(first.html, DEFAULT_CLIENT_SCRIPT_SRC, "n1", {
      badge: true,
    });
    expect(second.injected).toBe(false);
    expect(second.html).toBe(first.html);

    const prep = prepareInjectedHtmlResponse(
      Buffer.from(html, "utf8"),
      {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": "default-src 'none'; script-src 'nonce-xyz'",
      },
      DEFAULT_CLIENT_SCRIPT_SRC,
      { badge: true },
    );
    expect(prep.injected).toBe(true);
    expect(Number(prep.headers["content-length"])).toBe(prep.body.byteLength);
    expect(String(prep.headers["content-security-policy"])).toContain("style-src 'self'");
    expect(String(prep.headers["content-security-policy"])).not.toContain("unsafe-inline");
    expect(prep.body.toString("utf8")).toContain(
      '<script src="/__xray/badge.js" nonce="xyz" defer></script>',
    );
  });
});
