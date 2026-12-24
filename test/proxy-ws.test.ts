import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { startProxyServer, type ProxyServerHandle } from "../src/proxy/server.js";
import { REDACTED } from "../src/store/redact.js";
import { RingBuffer } from "../src/store/ring-buffer.js";
import type { HttpEvent } from "../src/types.js";

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function rawRequest(
  url: string,
  options: {
    method?: string;
    headers?: http.OutgoingHttpHeaders;
    body?: string | Buffer;
  } = {},
): Promise<RawResponse> {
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
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

function waitFor(
  predicate: () => boolean,
  timeoutMs = 2000,
): Promise<void> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (predicate()) {
        resolve();
        return;
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error("Timed out waiting for condition"));
        return;
      }
      setTimeout(tick, 15);
    };
    tick();
  });
}

describe("proxy server and WebSocket pass-through", () => {
  let tmpDir: string;
  let store: RingBuffer;
  let upstream: http.Server;
  let upstreamPort: number;
  let proxy: ProxyServerHandle | null = null;
  let wss: WebSocketServer | null = null;
  let lastUpstreamAcceptEncoding: string | undefined;
  let upstreamHits = 0;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "xray-proxy-test-"));
    store = new RingBuffer({ dir: path.join(tmpDir, ".xray") });
    lastUpstreamAcceptEncoding = undefined;
    upstreamHits = 0;

    upstream = http.createServer((req, res) => {
      upstreamHits += 1;
      lastUpstreamAcceptEncoding = req.headers["accept-encoding"];
      const url = req.url ?? "/";

      if (url === "/plain") {
        const body = "<!doctype html><html><head><title>Plain</title></head><body>OK</body></html>";
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": String(Buffer.byteLength(body)),
          "Content-Security-Policy":
            "default-src 'none'; script-src https://cdn.example.com",
        });
        res.end(req.method === "HEAD" ? undefined : body);
        return;
      }

      if (url === "/gzip") {
        const raw = Buffer.from(
          "<!doctype html><html><head><title>Gzip</title></head><body>Zipped</body></html>",
          "utf8",
        );
        const compressed = zlib.gzipSync(raw);
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Encoding": "gzip",
          "Content-Length": String(compressed.byteLength),
        });
        res.end(compressed);
        return;
      }

      if (url === "/br") {
        const raw = Buffer.from(
          "<!doctype html><html><head><title>Brotli</title></head><body>BR</body></html>",
          "utf8",
        );
        const compressed = zlib.brotliCompressSync(raw);
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Encoding": "br",
          "Content-Length": String(compressed.byteLength),
        });
        res.end(compressed);
        return;
      }

      if (url === "/api/pay" && req.method === "POST") {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const payload = JSON.stringify({ error: "Internal server error" });
          res.writeHead(500, {
            "Content-Type": "application/json",
            "Content-Length": String(Buffer.byteLength(payload)),
          });
          res.end(payload);
        });
        return;
      }

      if (url === "/redirect") {
        res.writeHead(302, {
          Location: `http://127.0.0.1:${upstreamPort}/next?ok=1`,
        });
        res.end();
        return;
      }

      if (url === "/sse") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        res.write("data: first\n\n");
        const timer = setTimeout(() => {
          res.end("data: second\n\n");
        }, 200);
        req.on("close", () => clearTimeout(timer));
        return;
      }

      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("not found");
    });

    wss = new WebSocketServer({ noServer: true });
    upstream.on("upgrade", (req, socket, head) => {
      if ((req.url ?? "/").startsWith("/ws")) {
        wss?.handleUpgrade(req, socket, head, (ws) => {
          ws.on("message", (data, isBinary) => {
            ws.send(data, { binary: isBinary });
          });
        });
        return;
      }
      socket.destroy();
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
    if (wss) {
      for (const client of wss.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve) => wss?.close(() => resolve()));
      wss = null;
    }
    upstream.closeAllConnections?.();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("injects client script, sets Accept-Encoding: identity, relaxes CSP, and updates Content-Length", async () => {
    const res = await rawRequest(`${proxy!.url}/plain`, {
      headers: {
        Accept: "text/html",
        "Accept-Encoding": "gzip, br",
      },
    });

    expect(res.status).toBe(200);
    expect(lastUpstreamAcceptEncoding).toBe("identity");
    expect(Number(res.headers["content-length"])).toBe(res.body.byteLength);
    expect(res.body.toString("utf8")).toContain('<script src="/__xray/client.js"></script>');
    expect(String(res.headers["content-security-policy"])).toContain(
      "script-src https://cdn.example.com 'self'",
    );
    expect(String(res.headers["content-security-policy"])).toContain(
      "connect-src 'self'",
    );

    const headRes = await rawRequest(`${proxy!.url}/plain`, {
      method: "HEAD",
      headers: { Accept: "text/html" },
    });
    expect(headRes.status).toBe(200);
    expect(headRes.body.byteLength).toBe(0);
  });

  it("handles gzip and brotli compressed HTML even if upstream ignores identity", async () => {
    for (const p of ["/gzip", "/br"]) {
      const res = await rawRequest(`${proxy!.url}${p}`, {
        headers: { Accept: "text/html" },
      });
      expect(res.status).toBe(200);
      expect(res.headers["content-encoding"]).toBeUndefined();
      expect(Number(res.headers["content-length"])).toBe(res.body.byteLength);
      expect(res.body.toString("utf8")).toContain('<script src="/__xray/client.js"></script>');
    }
  });

  it("serves /__xray/client.js, 404s unknown /__xray/* paths, and ingests redacted events", async () => {
    const clientRes = await rawRequest(`${proxy!.url}/__xray/client.js`);
    expect(clientRes.status).toBe(200);
    expect(clientRes.headers["cache-control"]).toBe("no-store");
    expect(String(clientRes.headers["content-type"])).toContain("application/javascript");
    expect(upstreamHits).toBe(0);
    expect(store.readAll()).toHaveLength(0);

    const unknownRes = await rawRequest(`${proxy!.url}/__xray/unknown`);
    expect(unknownRes.status).toBe(404);

    const ingestRes = await rawRequest(`${proxy!.url}/__xray/ingest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        events: [
          {
            kind: "ui_action",
            actionId: "a1",
            actionType: "click",
            route: "/checkout?token=ingest-secret",
            target: "button#pay-btn",
            label: "Pay",
            component: "PayButton",
            componentFile: "C:\\Users\\alice\\proj\\src\\PayButton.tsx:12",
          },
          {
            kind: "console_error",
            actionId: "a1",
            source: "console.error",
            message: "Bearer ingest-bearer-token",
          },
          {
            kind: "asset_error",
            actionId: "a1",
            url: "/icons/card.svg",
            tagName: "img",
          },
        ],
      }),
    });
    expect(ingestRes.status).toBe(204);

    const events = store.readAll();
    expect(events.map((e) => e.kind)).toEqual([
      "ui_action",
      "console_error",
      "asset_error",
    ]);
    const uiEv = events[0];
    expect(uiEv?.kind).toBe("ui_action");
    if (uiEv?.kind === "ui_action") {
      expect(uiEv.component).toBe("PayButton");
      expect(uiEv.componentFile).toBe("src/PayButton.tsx:12");
    }
    const rawDisk = fs.readFileSync(store.filePath, "utf8");
    expect(rawDisk).not.toContain("ingest-secret");
    expect(rawDisk).not.toContain("ingest-bearer-token");
    expect(rawDisk).not.toContain("C:\\\\Users\\\\alice");
    expect(rawDisk).toContain(REDACTED);
  });

  it("records correlated HTTP 500 events with pre-disk secret redaction", async () => {
    const res = await rawRequest(`${proxy!.url}/api/pay`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Xray-Action": "a7",
        Authorization: "Bearer secret-test-token",
      },
      body: JSON.stringify({ plan: "pro", password: "my-plain-password" }),
    });

    expect(res.status).toBe(500);
    await waitFor(() => store.readAll().some((e) => e.kind === "http"));

    const httpEvent = store.readAll().find((e): e is HttpEvent => e.kind === "http");
    expect(httpEvent?.actionId).toBe("a7");
    expect(httpEvent?.status).toBe(500);
    expect(httpEvent?.resBody).toContain("Internal server error");
    expect(httpEvent?.reqHeaders?.["authorization"]).toBe(REDACTED);

    const rawDisk = fs.readFileSync(store.filePath, "utf8");
    expect(rawDisk).not.toContain("secret-test-token");
    expect(rawDisk).not.toContain("my-plain-password");
  });

  it("rewrites loopback Location redirects and streams SSE without buffering", async () => {
    const redir = await rawRequest(`${proxy!.url}/redirect`);
    expect(redir.status).toBe(302);
    expect(redir.headers["location"]).toBe(
      `http://127.0.0.1:${proxy!.port}/next?ok=1`,
    );

    const sseTiming = await new Promise<{ firstChunkAt: number; endAt: number; text: string }>(
      (resolve, reject) => {
        const parsed = new URL(`${proxy!.url}/sse`);
        let firstChunkAt = 0;
        const chunks: Buffer[] = [];
        const req = http.request(
          {
            hostname: parsed.hostname,
            port: parsed.port,
            path: "/sse",
            method: "GET",
          },
          (res) => {
            res.on("data", (chunk: Buffer) => {
              if (!firstChunkAt) {
                firstChunkAt = Date.now();
              }
              chunks.push(chunk);
            });
            res.on("end", () => {
              resolve({
                firstChunkAt,
                endAt: Date.now(),
                text: Buffer.concat(chunks).toString("utf8"),
              });
            });
          },
        );
        req.on("error", reject);
        req.end();
      },
    );

    expect(sseTiming.text).toContain("data: first");
    expect(sseTiming.text).toContain("data: second");
    expect(sseTiming.endAt - sseTiming.firstChunkAt).toBeGreaterThanOrEqual(120);
  });

  it("tunnels WebSocket text/binary frames with subprotocol and handles /__xray WS rejection", async () => {
    const wsUrl = `ws://127.0.0.1:${proxy!.port}/ws`;
    const client = new WebSocket(wsUrl, "vite-hmr");

    await new Promise<void>((resolve, reject) => {
      client.once("open", () => resolve());
      client.once("error", reject);
    });
    expect(client.protocol).toBe("vite-hmr");

    const textEcho = new Promise<string>((resolve) => {
      client.once("message", (data) => resolve(data.toString("utf8")));
    });
    client.send("hello hmr");
    expect(await textEcho).toBe("hello hmr");

    const payload = Buffer.from([1, 2, 3, 254, 255]);
    const binEcho = new Promise<Buffer>((resolve) => {
      client.once("message", (data) => resolve(Buffer.from(data as Buffer)));
    });
    client.send(payload);
    expect(await binEcho).toEqual(payload);

    client.terminate();

    // Reject WS upgrade to internal /__xray/* path with 404.
    const internalStatus = await new Promise<number | undefined>((resolve) => {
      const badWs = new WebSocket(`ws://127.0.0.1:${proxy!.port}/__xray/foo`);
      badWs.once("unexpected-response", (_req, res) => {
        resolve(res.statusCode);
        badWs.terminate();
      });
      badWs.once("error", () => {});
    });
    expect(internalStatus).toBe(404);

    // Proxy stays healthy after abrupt WS disconnect and 404 upgrade.
    const health = await rawRequest(`${proxy!.url}/plain`);
    expect(health.status).toBe(200);
  });

  it("returns 502 cleanly for HTTP and WebSocket when upstream is unreachable", async () => {
    await new Promise<void>((resolve) => {
      const deadServer = http.createServer();
      deadServer.listen(0, "127.0.0.1", async () => {
        const deadPort = (deadServer.address() as AddressInfo).port;
        deadServer.close(async () => {
          const deadStore = new RingBuffer({ dir: path.join(tmpDir, ".dead-xray") });
          const deadProxy = await startProxyServer({
            target: `http://127.0.0.1:${deadPort}`,
            port: 0,
            host: "127.0.0.1",
            store: deadStore,
          });

          try {
            const httpRes = await rawRequest(`${deadProxy.url}/api/down`);
            expect(httpRes.status).toBe(502);
            const ev = deadStore.readAll().find((e): e is HttpEvent => e.kind === "http");
            expect(ev?.status).toBe(502);
            expect(ev?.error).toBeTruthy();

            const wsStatus = await new Promise<number | undefined>((resStatus) => {
              const ws = new WebSocket(`ws://127.0.0.1:${deadProxy.port}/ws`);
              ws.once("unexpected-response", (_req, res) => {
                resStatus(res.statusCode);
                ws.terminate();
              });
              ws.once("error", () => {});
            });
            expect(wsStatus).toBe(502);
          } finally {
            await deadProxy.close();
          }
          resolve();
        });
      });
    });
  });
});
