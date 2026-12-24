import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { DEFAULT_SINCE_SECONDS, groupErrors } from "../correlate/dedupe.js";
import { correlateAction, listActionSummaries } from "../correlate/timeline.js";
import { formatCausalTrace, formatErrorGroups } from "../format/compact.js";
import { formatReproPrompt } from "../format/repro.js";
import type { RingBuffer, RingBufferStats } from "../store/ring-buffer.js";
import type { XrayEvent } from "../types.js";
import {
  UI_CSS_PATH,
  UI_HTML_PATH,
  UI_JS_PATH,
  generateUiCss,
  generateUiHtml,
  generateUiScript,
} from "./assets.js";

export const UI_API_PREFIX = "/__xray/api/";

const DEFAULT_HEARTBEAT_MS = 15_000;
const DEFAULT_WATCH_POLL_MS = 2_000;
const DEFAULT_MAX_SSE_CLIENTS = 20;
const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

const UI_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

export interface UiRouteHandlerOptions {
  store: RingBuffer;
  targetUrl: URL;
  getTargetUrl?: () => URL | null;
  onError?: (err: Error) => void;
  heartbeatMs?: number;
  watchPollMs?: number;
  maxSseClients?: number;
}

export interface UiRouteHandler {
  handleRequest: (
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
    rawUrl: string,
  ) => boolean;
  close: () => void;
  getClientCount: () => number;
}

function readFileSignature(filePath: string): string {
  try {
    const stat = fs.statSync(filePath);
    return `${stat.size}:${stat.mtimeMs}`;
  } catch (err) {
    if (
      err !== null &&
      typeof err === "object" &&
      "code" in err &&
      (err as { code?: unknown }).code === "ENOENT"
    ) {
      return "missing";
    }
    return "unknown";
  }
}

function readFileBytes(filePath: string): number {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

function computeStats(events: readonly XrayEvent[], filePath: string): RingBufferStats {
  const actionIds = new Set<string>();
  for (const ev of events) {
    if (ev.actionId !== undefined) {
      actionIds.add(ev.actionId);
    }
  }
  return {
    eventCount: events.length,
    actionCount: actionIds.size,
    fileBytes: readFileBytes(filePath),
  };
}

function parseIntParam(
  raw: string | null,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === null || raw.trim() === "") {
    return fallback;
  }
  const num = Number.parseInt(raw, 10);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, num));
}

function parseBoolParam(raw: string | null): boolean | undefined {
  if (raw === null) {
    return undefined;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "1" || normalized === "true") {
    return true;
  }
  if (normalized === "0" || normalized === "false") {
    return false;
  }
  return undefined;
}

function parseHostHeader(hostHeader: string | undefined): {
  hostname: string;
  port: string;
} | null {
  if (!hostHeader) {
    return null;
  }
  try {
    const parsed = new URL(`http://${hostHeader}`);
    return {
      hostname: parsed.hostname.toLowerCase(),
      port: parsed.port || "80",
    };
  } catch {
    return null;
  }
}

function isSameOriginMutation(req: IncomingMessage): boolean {
  const fetchSite = req.headers["sec-fetch-site"];
  if (
    typeof fetchSite === "string" &&
    fetchSite.toLowerCase() === "cross-site"
  ) {
    return false;
  }

  const originHeader = req.headers.origin;
  if (originHeader === undefined) {
    return true;
  }
  if (typeof originHeader !== "string" || originHeader.trim() === "") {
    return false;
  }

  let originUrl: URL;
  try {
    originUrl = new URL(originHeader);
  } catch {
    return false;
  }

  if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") {
    return false;
  }

  const rawHost =
    typeof req.headers.host === "string" ? req.headers.host : undefined;
  if (!rawHost) {
    return false;
  }

  if (originUrl.host.toLowerCase() === rawHost.toLowerCase()) {
    return true;
  }

  const hostParts = parseHostHeader(rawHost);
  if (!hostParts) {
    return false;
  }

  const originHost = originUrl.hostname.toLowerCase();
  const originPort =
    originUrl.port || (originUrl.protocol === "https:" ? "443" : "80");

  return (
    LOOPBACK_HOSTNAMES.has(originHost) &&
    LOOPBACK_HOSTNAMES.has(hostParts.hostname) &&
    originPort === hostParts.port
  );
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const buffer = Buffer.from(JSON.stringify(body), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(buffer.byteLength),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(buffer);
}

function sendMethodNotAllowed(res: ServerResponse, allow: string): void {
  const body = Buffer.from("Method Not Allowed", "utf8");
  res.writeHead(405, {
    Allow: allow,
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": String(body.byteLength),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function sendBuffer(
  res: ServerResponse,
  method: string,
  buffer: Buffer,
  headers: Record<string, string>,
): void {
  res.writeHead(200, {
    ...headers,
    "Content-Length": String(buffer.byteLength),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(method === "HEAD" ? undefined : buffer);
}

function formatSseFrame(eventName: string, data: unknown): string {
  return `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
}

function isFailingEvent(ev: XrayEvent): boolean {
  switch (ev.kind) {
    case "http":
      return ev.status >= 400 || ev.status === 0 || Boolean(ev.error);
    case "db_query":
      return Boolean(ev.error);
    case "server_log":
      return ev.level === "error";
    case "console_error":
    case "asset_error":
      return true;
    case "ui_action":
      return false;
  }
}

export function createUiRouteHandler(
  options: UiRouteHandlerOptions,
): UiRouteHandler {
  const { store, targetUrl, getTargetUrl } = options;
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const watchPollMs = options.watchPollMs ?? DEFAULT_WATCH_POLL_MS;
  const maxSseClients = options.maxSseClients ?? DEFAULT_MAX_SSE_CLIENTS;

  const resolveTargetOrigin = (): string => {
    if (getTargetUrl) {
      return getTargetUrl()?.origin ?? "(starting...)";
    }
    return targetUrl.origin;
  };

  let cachedOrigin = resolveTargetOrigin();
  let htmlBuffer = Buffer.from(
    generateUiHtml({ targetOrigin: cachedOrigin }),
    "utf8",
  );
  const getHtmlBuffer = (): Buffer => {
    const currentOrigin = resolveTargetOrigin();
    if (currentOrigin !== cachedOrigin) {
      cachedOrigin = currentOrigin;
      htmlBuffer = Buffer.from(
        generateUiHtml({ targetOrigin: cachedOrigin }),
        "utf8",
      );
    }
    return htmlBuffer;
  };
  const cssBuffer = Buffer.from(generateUiCss(), "utf8");
  const jsBuffer = Buffer.from(generateUiScript(), "utf8");

  const sseClients = new Set<ServerResponse>();
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let watchTimer: ReturnType<typeof setInterval> | null = null;
  let lastFileSig = readFileSignature(store.filePath);
  let closed = false;

  const writeSse = (res: ServerResponse, frame: string): void => {
    if (res.writableEnded || res.destroyed) {
      sseClients.delete(res);
      return;
    }
    try {
      res.write(frame);
    } catch {
      sseClients.delete(res);
      try {
        res.end();
      } catch {
        // Ignore teardown error.
      }
    }
  };

  const broadcast = (eventName: string, data: unknown): void => {
    if (sseClients.size === 0) {
      return;
    }
    const frame = formatSseFrame(eventName, data);
    for (const client of [...sseClients]) {
      writeSse(client, frame);
    }
    if (sseClients.size === 0) {
      stopTimers();
    }
  };

  const stopTimers = (): void => {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (watchTimer !== null) {
      clearInterval(watchTimer);
      watchTimer = null;
    }
  };

  const startTimers = (): void => {
    if (closed) {
      return;
    }
    if (heartbeatTimer === null) {
      heartbeatTimer = setInterval(() => {
        for (const client of [...sseClients]) {
          writeSse(client, ": ping\n\n");
        }
        if (sseClients.size === 0) {
          stopTimers();
        }
      }, heartbeatMs);
      heartbeatTimer.unref?.();
    }
    if (watchTimer === null) {
      lastFileSig = readFileSignature(store.filePath);
      watchTimer = setInterval(() => {
        if (sseClients.size === 0) {
          stopTimers();
          return;
        }
        const nextSig = readFileSignature(store.filePath);
        if (nextSig === lastFileSig) {
          return;
        }
        lastFileSig = nextSig;
        if (nextSig === "missing") {
          broadcast("cleared", { ts: Date.now() });
        } else {
          const stats = computeStats(store.readAll(), store.filePath);
          broadcast("sync", { ts: Date.now(), stats });
        }
      }, watchPollMs);
      watchTimer.unref?.();
    }
  };

  const unsubscribe = store.subscribe((change) => {
    lastFileSig = readFileSignature(store.filePath);
    if (sseClients.size === 0) {
      return;
    }
    if (change.type === "clear") {
      broadcast("cleared", { ts: Date.now() });
      return;
    }
    const actionIds = new Set<string>();
    const kinds = new Set<string>();
    let latestTs = 0;
    let hasError = false;
    for (const ev of change.events) {
      if (ev.actionId !== undefined) {
        actionIds.add(ev.actionId);
      }
      kinds.add(ev.kind);
      if (ev.ts > latestTs) {
        latestTs = ev.ts;
      }
      if (isFailingEvent(ev)) {
        hasError = true;
      }
    }
    const stats = computeStats(store.readAll(), store.filePath);
    broadcast("events", {
      count: change.events.length,
      latestTs,
      actionIds: [...actionIds],
      kinds: [...kinds],
      hasError,
      stats,
    });
  });

  const handleRequest = (
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
    rawUrl: string,
  ): boolean => {
    const method = (req.method ?? "GET").toUpperCase();

    if (pathname === UI_HTML_PATH || pathname === `${UI_HTML_PATH}/`) {
      if (method !== "GET" && method !== "HEAD") {
        sendMethodNotAllowed(res, "GET, HEAD");
        return true;
      }
      sendBuffer(res, method, getHtmlBuffer(), {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": UI_CSP,
      });
      return true;
    }

    if (pathname === UI_CSS_PATH) {
      if (method !== "GET" && method !== "HEAD") {
        sendMethodNotAllowed(res, "GET, HEAD");
        return true;
      }
      sendBuffer(res, method, cssBuffer, {
        "Content-Type": "text/css; charset=utf-8",
      });
      return true;
    }

    if (pathname === UI_JS_PATH) {
      if (method !== "GET" && method !== "HEAD") {
        sendMethodNotAllowed(res, "GET, HEAD");
        return true;
      }
      sendBuffer(res, method, jsBuffer, {
        "Content-Type": "application/javascript; charset=utf-8",
      });
      return true;
    }

    if (pathname === `${UI_API_PREFIX}actions`) {
      if (method !== "GET") {
        sendMethodNotAllowed(res, "GET");
        return true;
      }
      try {
        const parsedUrl = new URL(rawUrl, "http://127.0.0.1");
        const limit = parseIntParam(parsedUrl.searchParams.get("limit"), 50, 1, 200);
        const events = store.readAll();
        const now = Date.now();
        const stats = computeStats(events, store.filePath);
        const actions = listActionSummaries(events, { limit });
        sendJson(res, 200, {
          now,
          targetOrigin: resolveTargetOrigin(),
          stats,
          actions,
        });
      } catch (err) {
        options.onError?.(err instanceof Error ? err : new Error(String(err)));
        sendJson(res, 500, { error: "Failed to load actions" });
      }
      return true;
    }

    if (pathname === `${UI_API_PREFIX}trace`) {
      if (method !== "GET") {
        sendMethodNotAllowed(res, "GET");
        return true;
      }
      try {
        const parsedUrl = new URL(rawUrl, "http://127.0.0.1");
        const rawActionId = parsedUrl.searchParams.get("actionId")?.trim();
        const actionId =
          rawActionId && rawActionId.length > 0
            ? rawActionId.slice(0, 128)
            : undefined;
        const full = parseBoolParam(parsedUrl.searchParams.get("full")) ?? false;
        const includeBodiesParam = parseBoolParam(
          parsedUrl.searchParams.get("includeBodies"),
        );
        const maxLinesParam = parsedUrl.searchParams.get("maxLines");
        const maxLines =
          maxLinesParam !== null && maxLinesParam.trim() !== ""
            ? parseIntParam(maxLinesParam, 40, 10, 500)
            : undefined;

        const events = store.readAll();
        const now = Date.now();
        const trace = correlateAction(
          events,
          actionId !== undefined ? { actionId } : {},
        );
        const formatted =
          trace === null && actionId !== undefined
            ? `No action found with actionId "${actionId}".`
            : formatCausalTrace(trace, {
                now,
                full,
                includeBodies: includeBodiesParam ?? full,
                ...(maxLines !== undefined ? { maxLines } : {}),
              });
        const reproPrompt = formatReproPrompt(trace, {
          now,
          full,
          includeBodies: includeBodiesParam ?? true,
          ...(maxLines !== undefined ? { maxLines } : {}),
          ...(trace === null && actionId === undefined
            ? { errors: groupErrors(events, { now }) }
            : {}),
        });

        sendJson(res, 200, {
          now,
          actionId: trace?.actionId ?? actionId ?? null,
          trace,
          formatted,
          reproPrompt,
        });
      } catch (err) {
        options.onError?.(err instanceof Error ? err : new Error(String(err)));
        sendJson(res, 500, { error: "Failed to load trace" });
      }
      return true;
    }

    if (pathname === `${UI_API_PREFIX}errors`) {
      if (method !== "GET") {
        sendMethodNotAllowed(res, "GET");
        return true;
      }
      try {
        const parsedUrl = new URL(rawUrl, "http://127.0.0.1");
        const sinceSeconds = parseIntParam(
          parsedUrl.searchParams.get("since"),
          DEFAULT_SINCE_SECONDS,
          0,
          86_400,
        );
        const limit = parseIntParam(parsedUrl.searchParams.get("limit"), 20, 1, 100);
        const events = store.readAll();
        const now = Date.now();
        const result = groupErrors(events, { now, sinceSeconds, limit });
        const formatted = formatErrorGroups(result, { now });
        const reproPrompt = formatReproPrompt(null, { now, errors: result });
        sendJson(res, 200, {
          now,
          sinceSeconds: result.sinceSeconds,
          totalGroups: result.totalGroups,
          groups: result.groups,
          formatted,
          reproPrompt,
        });
      } catch (err) {
        options.onError?.(err instanceof Error ? err : new Error(String(err)));
        sendJson(res, 500, { error: "Failed to load errors" });
      }
      return true;
    }

    if (pathname === `${UI_API_PREFIX}clear`) {
      if (method !== "POST") {
        sendMethodNotAllowed(res, "POST");
        return true;
      }
      if (!isSameOriginMutation(req)) {
        sendJson(res, 403, { error: "Forbidden" });
        return true;
      }
      try {
        store.clear();
        lastFileSig = readFileSignature(store.filePath);
        sendJson(res, 200, {
          ok: true,
          stats: { eventCount: 0, actionCount: 0, fileBytes: 0 },
        });
      } catch (err) {
        options.onError?.(err instanceof Error ? err : new Error(String(err)));
        sendJson(res, 500, { error: "Failed to clear store" });
      }
      return true;
    }

    if (pathname === `${UI_API_PREFIX}stream`) {
      if (method !== "GET") {
        sendMethodNotAllowed(res, "GET");
        return true;
      }
      if (sseClients.size >= maxSseClients) {
        const body = Buffer.from("Too many SSE clients", "utf8");
        res.writeHead(503, {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Length": String(body.byteLength),
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(body);
        return true;
      }

      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
        "X-Content-Type-Options": "nosniff",
      });
      res.flushHeaders?.();

      sseClients.add(res);
      startTimers();

      const cleanup = (): void => {
        sseClients.delete(res);
        if (sseClients.size === 0) {
          stopTimers();
        }
      };
      req.once("close", cleanup);
      res.once("close", cleanup);
      res.once("error", cleanup);

      const stats = computeStats(store.readAll(), store.filePath);
      writeSse(res, formatSseFrame("ready", { ts: Date.now(), stats }));
      return true;
    }

    return false;
  };

  const close = (): void => {
    if (closed) {
      return;
    }
    closed = true;
    unsubscribe();
    stopTimers();
    for (const client of [...sseClients]) {
      try {
        client.end();
      } catch {
        // Ignore teardown errors.
      }
    }
    sseClients.clear();
  };

  return {
    handleRequest,
    close,
    getClientCount: () => sseClients.size,
  };
}
