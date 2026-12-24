import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  startProxyServer,
  type ProxyServerHandle,
} from "../src/proxy/server.js";
import { RingBuffer } from "../src/store/ring-buffer.js";
import { generateUiScript } from "../src/ui/assets.js";

interface HttpResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function httpRequest(
  url: string,
  options: { method?: string; headers?: http.OutgoingHttpHeaders } = {},
): Promise<HttpResponse> {
  const parsed = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: `${parsed.pathname}${parsed.search}`,
        method: options.method ?? "GET",
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

interface SseMessage {
  event: string;
  data: string;
}

function openSseStream(url: string): Promise<{
  nextEvent: (timeoutMs?: number) => Promise<SseMessage>;
  close: () => void;
}> {
  const parsed = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.get(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: `${parsed.pathname}${parsed.search}`,
        headers: { Accept: "text/event-stream" },
      },
      (res) => {
        let buffer = "";
        const queue: SseMessage[] = [];
        const waiters: Array<{
          resolve: (msg: SseMessage) => void;
          reject: (err: Error) => void;
          timer: ReturnType<typeof setTimeout>;
        }> = [];

        const flush = (): void => {
          while (true) {
            const boundary = buffer.indexOf("\n\n");
            if (boundary === -1) {
              break;
            }
            const chunk = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            let eventName = "message";
            const dataLines: string[] = [];
            for (const line of chunk.split(/\r?\n/)) {
              if (!line || line.startsWith(":")) {
                continue;
              }
              if (line.startsWith("event:")) {
                eventName = line.slice(6).trim();
              } else if (line.startsWith("data:")) {
                dataLines.push(line.slice(5).trim());
              }
            }
            if (dataLines.length === 0) {
              continue;
            }
            const msg: SseMessage = { event: eventName, data: dataLines.join("\n") };
            const waiter = waiters.shift();
            if (waiter) {
              clearTimeout(waiter.timer);
              waiter.resolve(msg);
            } else {
              queue.push(msg);
            }
          }
        };

        res.on("data", (chunk: Buffer) => {
          buffer += chunk.toString("utf8");
          flush();
        });

        resolve({
          nextEvent: (timeoutMs = 2000) => {
            const queued = queue.shift();
            if (queued) {
              return Promise.resolve(queued);
            }
            return new Promise((resMsg, rejMsg) => {
              const timer = setTimeout(() => {
                const idx = waiters.findIndex((w) => w.resolve === resMsg);
                if (idx >= 0) {
                  waiters.splice(idx, 1);
                }
                rejMsg(new Error(`Timed out waiting for SSE event (${timeoutMs}ms)`));
              }, timeoutMs);
              waiters.push({ resolve: resMsg, reject: rejMsg, timer });
            });
          },
          close: () => {
            for (const w of waiters) {
              clearTimeout(w.timer);
              w.reject(new Error("SSE stream closed"));
            }
            waiters.length = 0;
            res.destroy();
            req.destroy();
          },
        });
      },
    );
    req.on("error", reject);
  });
}

describe("local timeline viewer UI and APIs", () => {
  let tmpDir: string;
  let store: RingBuffer;
  let upstream: http.Server;
  let upstreamPort: number;
  let proxy: ProxyServerHandle | null = null;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "xray-ui-test-"));
    store = new RingBuffer({ dir: path.join(tmpDir, ".xray") });

    upstream = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("upstream-ok");
    });

    await new Promise<void>((resolve) => {
      upstream.listen(0, "127.0.0.1", () => {
        upstreamPort = (upstream.address() as AddressInfo).port;
        resolve();
      });
    });

    proxy = await startProxyServer({
      target: `http://127.0.0.1:${upstreamPort}`,
      port: 0,
      host: "127.0.0.1",
      store,
    });
  });

  afterEach(async () => {
    if (proxy) {
      await proxy.close();
      proxy = null;
    }
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("serves static UI assets with strict CSP, handles HEAD, enforces methods, and keeps store clean", async () => {
    const htmlRes = await httpRequest(`${proxy!.url}/__xray/ui`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers["content-type"]).toContain("text/html");
    expect(htmlRes.headers["x-content-type-options"]).toBe("nosniff");
    expect(htmlRes.headers["access-control-allow-origin"]).toBeUndefined();
    const csp = String(htmlRes.headers["content-security-policy"] ?? "");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).not.toContain("'unsafe-inline'");
    expect(htmlRes.body).toContain('href="/__xray/ui.css"');
    expect(htmlRes.body).toContain('src="/__xray/ui.js"');
    expect(htmlRes.body).not.toContain("style=");
    expect(htmlRes.body).toContain(`data-target-origin="http://127.0.0.1:${upstreamPort}"`);

    const slashRes = await httpRequest(`${proxy!.url}/__xray/ui/`);
    expect(slashRes.status).toBe(200);

    const headRes = await httpRequest(`${proxy!.url}/__xray/ui`, { method: "HEAD" });
    expect(headRes.status).toBe(200);
    expect(headRes.body).toBe("");

    const cssRes = await httpRequest(`${proxy!.url}/__xray/ui.css`);
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers["content-type"]).toContain("text/css");
    expect(cssRes.body).toContain("--bg-canvas");

    const jsRes = await httpRequest(`${proxy!.url}/__xray/ui.js`);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers["content-type"]).toContain("application/javascript");
    expect(() => new vm.Script(jsRes.body)).not.toThrow();
    expect(jsRes.body).not.toMatch(/\binnerHTML\b|\bouterHTML\b|document\.write\b/);

    const methodRes = await httpRequest(`${proxy!.url}/__xray/api/actions`, {
      method: "POST",
    });
    expect(methodRes.status).toBe(405);
    expect(methodRes.headers["allow"]).toBe("GET");

    const unknownRes = await httpRequest(`${proxy!.url}/__xray/unknown`);
    expect(unknownRes.status).toBe(404);

    // Ensure none of the UI or API calls were persisted to RingBuffer.
    expect(store.readAll()).toEqual([]);
  });

  it("serves actions, trace with reproPrompt, errors, and same-origin guarded clear", async () => {
    const now = Date.now();
    store.appendMany([
      {
        id: "ui-1",
        kind: "ui_action",
        ts: now - 5000,
        actionId: "a1",
        actionType: "click",
        route: "/home",
        target: "button#ok",
        label: "OK",
      },
      {
        id: "ui-2",
        kind: "ui_action",
        ts: now - 2000,
        actionId: "a2",
        actionType: "click",
        route: "/checkout",
        target: "button#pay-btn",
        label: "Pay $49",
        component: "CheckoutButton",
        componentFile: "src/CheckoutButton.tsx:14",
      },
      {
        id: "http-2",
        kind: "http",
        ts: now - 1900,
        startTs: now - 1980,
        endTs: now - 1900,
        durationMs: 80,
        actionId: "a2",
        method: "POST",
        url: "/api/pay",
        status: 500,
        reqBody: '{"plan":"pro","password":"secret-value"}',
        resBody: '{"error":"boom"}',
      },
      {
        id: "srv-2",
        kind: "server_log",
        ts: now - 1950,
        stream: "stderr",
        level: "error",
        category: "sql_error",
        message: 'ERROR: column "stripe_customer_id" does not exist',
        frames: ["at pay (src/pay.ts:12:5)"],
      },
    ]);

    const actionsRes = await httpRequest(`${proxy!.url}/__xray/api/actions?limit=1`);
    expect(actionsRes.status).toBe(200);
    const actionsJson = JSON.parse(actionsRes.body) as {
      targetOrigin: string;
      stats: { eventCount: number; actionCount: number };
      actions: Array<{
        actionId: string;
        component?: string;
        hasErrors: boolean;
        errorCount: number;
      }>;
    };
    expect(actionsJson.targetOrigin).toBe(`http://127.0.0.1:${upstreamPort}`);
    expect(actionsJson.stats.eventCount).toBe(4);
    expect(actionsJson.stats.actionCount).toBe(2);
    expect(actionsJson.actions).toHaveLength(1);
    expect(actionsJson.actions[0]).toMatchObject({
      actionId: "a2",
      component: "CheckoutButton",
      hasErrors: true,
      errorCount: 2,
    });

    const traceRes = await httpRequest(
      `${proxy!.url}/__xray/api/trace?actionId=a2&full=1&includeBodies=1`,
    );
    expect(traceRes.status).toBe(200);
    const traceJson = JSON.parse(traceRes.body) as {
      actionId: string;
      trace: { steps: unknown[] } | null;
      formatted: string;
      reproPrompt: string;
    };
    expect(traceJson.actionId).toBe("a2");
    expect(traceJson.trace?.steps).toHaveLength(3);
    expect(traceJson.formatted).toContain("CheckoutButton");
    expect(traceJson.reproPrompt).toContain("CheckoutButton");
    expect(traceJson.reproPrompt).toContain("[REDACTED]");
    expect(traceJson.reproPrompt).not.toContain("secret-value");

    const missingTraceRes = await httpRequest(
      `${proxy!.url}/__xray/api/trace?actionId=does-not-exist`,
    );
    expect(missingTraceRes.status).toBe(200);
    const missingJson = JSON.parse(missingTraceRes.body) as {
      trace: null;
      formatted: string;
    };
    expect(missingJson.trace).toBeNull();
    expect(missingJson.formatted).toContain("does-not-exist");

    const errorsRes = await httpRequest(
      `${proxy!.url}/__xray/api/errors?since=300&limit=10`,
    );
    expect(errorsRes.status).toBe(200);
    const errorsJson = JSON.parse(errorsRes.body) as {
      totalGroups: number;
      groups: Array<{ category: string }>;
      formatted: string;
      reproPrompt: string;
    };
    expect(errorsJson.totalGroups).toBeGreaterThanOrEqual(1);
    expect(errorsJson.formatted).toContain("ERRORS");
    expect(errorsJson.reproPrompt).toContain("Recent Errors");

    // Reject cross-origin clear.
    const crossOriginClear = await httpRequest(`${proxy!.url}/__xray/api/clear`, {
      method: "POST",
      headers: { Origin: "https://evil.example" },
    });
    expect(crossOriginClear.status).toBe(403);
    expect(store.readAll()).toHaveLength(4);

    // Allow same-origin clear.
    const okClear = await httpRequest(`${proxy!.url}/__xray/api/clear`, {
      method: "POST",
      headers: { Origin: proxy!.url },
    });
    expect(okClear.status).toBe(200);
    expect(store.readAll()).toEqual([]);

    // Allow headerless clear (CLI/Node).
    store.append({
      id: "ui-3",
      kind: "ui_action",
      ts: Date.now(),
      actionId: "a3",
      actionType: "click",
      route: "/",
    });
    const cliClear = await httpRequest(`${proxy!.url}/__xray/api/clear`, {
      method: "POST",
    });
    expect(cliClear.status).toBe(200);
    expect(store.readAll()).toEqual([]);
  });

  it("streams ready, events, and cleared over SSE and closes cleanly", async () => {
    const sse = await openSseStream(`${proxy!.url}/__xray/api/stream`);
    try {
      const ready = await sse.nextEvent();
      expect(ready.event).toBe("ready");
      const readyPayload = JSON.parse(ready.data) as {
        stats: { eventCount: number };
      };
      expect(readyPayload.stats.eventCount).toBe(0);

      const now = Date.now();
      store.appendMany([
        {
          id: "ui-live",
          kind: "ui_action",
          ts: now,
          actionId: "a9",
          actionType: "click",
          route: "/live",
        },
        {
          id: "http-live",
          kind: "http",
          ts: now + 1,
          startTs: now,
          endTs: now + 1,
          durationMs: 1,
          actionId: "a9",
          method: "POST",
          url: "/api/boom",
          status: 500,
        },
      ]);

      const evMsg = await sse.nextEvent();
      expect(evMsg.event).toBe("events");
      const evPayload = JSON.parse(evMsg.data) as {
        count: number;
        hasError: boolean;
        actionIds: string[];
      };
      expect(evPayload.count).toBe(2);
      expect(evPayload.hasError).toBe(true);
      expect(evPayload.actionIds).toContain("a9");

      const clearRes = await httpRequest(`${proxy!.url}/__xray/api/clear`, {
        method: "POST",
      });
      expect(clearRes.status).toBe(200);

      const clearedMsg = await sse.nextEvent();
      expect(clearedMsg.event).toBe("cleared");
    } finally {
      // Intentionally close proxy while SSE client may still be connected in teardown check.
      await proxy!.close();
      proxy = null;
      sse.close();
    }
  });

  it("renders untrusted event payloads via textContent without creating injected elements", async () => {
    const xssPayload = '<img src=x onerror=alert(1)>';
    const createdTags: string[] = [];
    const textContents: string[] = [];

    class FakeElement {
      tagName: string;
      className = "";
      hidden = false;
      children: FakeElement[] = [];
      attributes = new Map<string, string>();
      dataset: Record<string, string> = {};
      firstChild: FakeElement | null = null;
      private _text = "";
      classList = {
        add: () => {},
        remove: () => {},
      };

      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
        createdTags.push(tag.toLowerCase());
      }
      get textContent(): string {
        return this._text;
      }
      set textContent(val: string) {
        this._text = String(val);
        textContents.push(this._text);
      }
      setAttribute(name: string, value: string): void {
        this.attributes.set(name, value);
      }
      getAttribute(name: string): string | null {
        return this.attributes.get(name) ?? null;
      }
      appendChild(child: FakeElement): FakeElement {
        this.children.push(child);
        if (!this.firstChild) this.firstChild = child;
        return child;
      }
      removeChild(child: FakeElement): void {
        const idx = this.children.indexOf(child);
        if (idx >= 0) this.children.splice(idx, 1);
        this.firstChild = this.children[0] ?? null;
      }
      addEventListener(): void {}
      focus(): void {}
      blur(): void {}
    }

    const rootEl = new FakeElement("div");
    const bodyEl = new FakeElement("body");
    bodyEl.setAttribute("data-target-origin", "http://127.0.0.1:3000");

    const now = Date.now();
    const fakeFetch = async (url: string) => {
      if (url.startsWith("/__xray/api/actions")) {
        return {
          ok: true,
          json: async () => ({
            now,
            targetOrigin: "http://127.0.0.1:3000",
            stats: { eventCount: 2, actionCount: 1, fileBytes: 128 },
            actions: [
              {
                actionId: "a1",
                actionType: "click",
                startedAt: now,
                lastEventTs: now,
                route: xssPayload,
                target: `button${xssPayload}`,
                label: xssPayload,
                component: xssPayload,
                stepCount: 2,
                httpCount: 0,
                errorCount: 1,
                hasErrors: true,
                failurePreview: `Console: ${xssPayload}`,
              },
            ],
          }),
        };
      }
      if (url.startsWith("/__xray/api/trace")) {
        return {
          ok: true,
          json: async () => ({
            now,
            actionId: "a1",
            trace: {
              actionId: "a1",
              startedAt: now,
              action: {
                id: "ui-1",
                kind: "ui_action",
                ts: now,
                actionId: "a1",
                actionType: "click",
                route: xssPayload,
                target: xssPayload,
                label: xssPayload,
                component: xssPayload,
                componentFile: xssPayload,
              },
              steps: [
                {
                  order: 1,
                  channel: "console",
                  ts: now,
                  event: {
                    id: "ce-1",
                    kind: "console_error",
                    ts: now,
                    source: "console.error",
                    message: xssPayload,
                  },
                },
              ],
            },
            formatted: xssPayload,
            reproPrompt: xssPayload,
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          now,
          sinceSeconds: 300,
          totalGroups: 1,
          groups: [
            {
              fingerprint: "fp1",
              category: "console",
              summary: xssPayload,
              count: 1,
              lastSeenTs: now,
              latestActionId: "a1",
            },
          ],
          formatted: xssPayload,
          reproPrompt: xssPayload,
        }),
      };
    };

    const fakeDocument = {
      body: bodyEl,
      activeElement: null,
      getElementById: (id: string) => (id === "xray-app" ? rootEl : null),
      createElement: (tag: string) => new FakeElement(tag),
      createTextNode: (text: string) => {
        textContents.push(String(text));
        return new FakeElement("#text");
      },
      querySelectorAll: () => [],
      addEventListener: () => {},
    };

    const sandbox = {
      document: fakeDocument,
      window: { location: { origin: "http://127.0.0.1:4100" } },
      fetch: fakeFetch,
      URLSearchParams,
      Date,
      Math,
      JSON,
      Array,
      Object,
      String,
      Number,
      Boolean,
      setTimeout,
      clearTimeout,
      setInterval: () => ({ unref: () => {} }),
    };

    vm.runInNewContext(generateUiScript(), sandbox);
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(createdTags).not.toContain("img");
    expect(textContents.some((t) => t.includes(xssPayload))).toBe(true);
  });

  it("includes db_query rendering rules and classifies failing db_query events without innerHTML", async () => {
    const uiRes = await fetch(`${proxy!.url}/__xray/ui.js`);
    expect(uiRes.status).toBe(200);
    const js = await uiRes.text();
    expect(js).toContain('ev.kind === "db_query"');
    expect(js).toContain('if (category === "db") return "badge badge-db"');
    expect(js).not.toContain("innerHTML");

    const cssRes = await fetch(`${proxy!.url}/__xray/ui.css`);
    expect(cssRes.status).toBe(200);
    const css = await cssRes.text();
    expect(css).toContain("--ch-db: #2dd4bf;");
    expect(css).toContain(".step-marker.ch-db");
  });
});
