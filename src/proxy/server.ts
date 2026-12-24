import crypto from "node:crypto";
import http, {
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse,
} from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import {
  BADGE_CSS_PATH,
  BADGE_JS_PATH,
  generateBadgeCss,
  generateBadgeScript,
} from "../client/badge.js";
import { generateClientScript } from "../client/inject.js";
import { RingBuffer } from "../store/ring-buffer.js";
import type {
  AssetErrorEvent,
  ConsoleErrorEvent,
  DbEngine,
  DbQueryEvent,
  HttpEvent,
  UiActionEvent,
  XrayEvent,
} from "../types.js";
import {
  DEFAULT_CLIENT_SCRIPT_SRC,
  decompressBody,
  isHtmlContentType,
  isHtmlLikelyRequest,
  prepareInjectedHtmlResponse,
} from "./html-inject.js";
import { handleWebSocketUpgrade } from "./ws.js";
import { createUiRouteHandler } from "../ui/api.js";

export const DEFAULT_PROXY_PORT = 4100;
export const DEFAULT_PROXY_HOST = "127.0.0.1";
export const DEFAULT_MAX_BODY_CAPTURE_BYTES = 16_384;

const MAX_INGEST_BYTES = 256 * 1024;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const MAX_DB_SQL_LEN = 2000;
const MAX_DB_ERROR_LEN = 1000;
const MAX_DB_ERROR_CODE_LEN = 40;
const MAX_DB_META_LEN = 80;
const MAX_DB_PARAM_TYPES = 50;
const MAX_DB_PARAM_TAG_LEN = 48;

export interface ProxyServerOptions {
  target?: string;
  port?: number;
  host?: string;
  store?: RingBuffer;
  storeDir?: string;
  allowHeaderOrigins?: string[];
  actionWindowMs?: number;
  maxBodyCaptureBytes?: number;
  badge?: boolean;
  dbTap?: boolean;
  dbTapToken?: string;
  onEvent?: (event: XrayEvent) => void;
  onError?: (err: Error) => void;
}

export interface ProxyServerHandle {
  server: http.Server;
  port: number;
  host: string;
  url: string;
  readonly targetUrl: URL;
  readonly dbTapToken?: string;
  setTarget: (target: string) => void;
  store: RingBuffer;
  close: () => Promise<void>;
}

function parseValidatedTargetUrl(target: string): URL {
  const parsed = new URL(target);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Unsupported proxy target protocol: ${parsed.protocol} (expected http: or https:)`,
    );
  }
  return parsed;
}

function isValidDbTapToken(
  headerVal: string | string[] | undefined,
  expected: string,
): boolean {
  const raw = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  if (typeof raw !== "string") {
    return false;
  }
  const provided = raw.trim();
  if (provided.length === 0) {
    return false;
  }
  const providedDigest = crypto.createHash("sha256").update(provided).digest();
  const expectedDigest = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

function makeEventId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

function normalizeHeaders(
  headers: IncomingHttpHeaders,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) {
      continue;
    }
    out[key] = Array.isArray(value) ? value.join(", ") : value;
  }
  return out;
}

function copyOutgoingHeaders(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
  const out: OutgoingHttpHeaders = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined) {
      out[key] = Array.isArray(value) ? [...value] : value;
    }
  }
  return out;
}

function joinTargetPath(targetPathname: string, reqUrl: string): string {
  const normalizedBase =
    !targetPathname || targetPathname === "/"
      ? ""
      : targetPathname.replace(/\/+$/, "");
  if (!normalizedBase) {
    return reqUrl.startsWith("/") ? reqUrl : `/${reqUrl}`;
  }
  const suffix = reqUrl.startsWith("/") ? reqUrl : `/${reqUrl}`;
  return `${normalizedBase}${suffix}`;
}

function getPathname(rawUrl: string): string {
  const qIndex = rawUrl.indexOf("?");
  return qIndex === -1 ? rawUrl : rawUrl.slice(0, qIndex);
}

function extractActionId(headers: IncomingHttpHeaders): string | undefined {
  const raw = headers["x-xray-action"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function rewriteLocationHeader(
  location: string | string[] | undefined,
  targetUrl: URL,
  proxyHostHeader: string | undefined,
): string | undefined {
  if (location === undefined) {
    return undefined;
  }

  const raw = Array.isArray(location) ? location[0] : location;
  if (raw === undefined || !proxyHostHeader) {
    return raw;
  }

  try {
    const parsed = new URL(raw);
    const sameOrigin = parsed.origin === targetUrl.origin;
    const sameProtocolAndPort =
      parsed.protocol === targetUrl.protocol &&
      (parsed.port || (parsed.protocol === "https:" ? "443" : "80")) ===
        (targetUrl.port || (targetUrl.protocol === "https:" ? "443" : "80"));
    const bothLoopback =
      sameProtocolAndPort &&
      LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase()) &&
      LOOPBACK_HOSTS.has(targetUrl.hostname.toLowerCase());

    if (sameOrigin || bothLoopback) {
      return `http://${proxyHostHeader}${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
    return raw;
  } catch {
    return raw;
  }
}

function shouldCaptureResBody(
  contentType: string | string[] | undefined,
  statusCode: number,
): boolean {
  const raw = Array.isArray(contentType) ? contentType[0] : contentType;
  const mime = (raw?.split(";")[0] ?? "").trim().toLowerCase();

  if (mime === "text/event-stream") {
    return false;
  }

  if (
    mime.startsWith("image/") ||
    mime.startsWith("video/") ||
    mime.startsWith("audio/") ||
    mime.startsWith("font/") ||
    mime === "application/wasm" ||
    mime === "application/octet-stream"
  ) {
    return false;
  }

  if (
    mime.includes("json") ||
    mime === "text/plain" ||
    mime.includes("xml") ||
    mime === "application/x-www-form-urlencoded" ||
    mime === "application/graphql"
  ) {
    return true;
  }

  if (statusCode >= 400) {
    return !mime || mime.startsWith("text/");
  }

  return false;
}

class BodyTap {
  private chunks: Buffer[] = [];
  private byteCount = 0;
  private _truncated = false;

  constructor(private readonly maxBytes: number) {}

  push(chunk: Buffer): void {
    if (this.byteCount >= this.maxBytes) {
      this._truncated = true;
      return;
    }

    const remaining = this.maxBytes - this.byteCount;
    if (chunk.length > remaining) {
      this.chunks.push(chunk.subarray(0, remaining));
      this.byteCount += remaining;
      this._truncated = true;
      return;
    }

    this.chunks.push(chunk);
    this.byteCount += chunk.length;
  }

  get truncated(): boolean {
    return this._truncated;
  }

  toBuffer(): Buffer {
    return this.chunks.length === 0 ? Buffer.alloc(0) : Buffer.concat(this.chunks);
  }

  toUtf8(contentEncoding?: string | string[]): string | undefined {
    if (this.byteCount === 0) {
      return undefined;
    }

    const raw = this.toBuffer();
    const hasEncoding =
      contentEncoding !== undefined &&
      (Array.isArray(contentEncoding) ? contentEncoding.join(",") : contentEncoding)
        .split(",")
        .some((part) => {
          const trimmed = part.trim().toLowerCase();
          return trimmed.length > 0 && trimmed !== "identity";
        });

    if (hasEncoding) {
      if (this._truncated) {
        return undefined;
      }
      const decoded = decompressBody(raw, contentEncoding);
      return decoded ? decoded.toString("utf8") : undefined;
    }

    return raw.toString("utf8");
  }
}

function sanitizeComponentFile(raw: string): string | undefined {
  let file = raw.trim().replace(/\\/g, "/");
  file = file.replace(/^file:\/\/\//i, "");
  file = file.replace(/^file:\/\//i, "");
  file = file.replace(/^https?:\/\/[^/]+\//i, "");
  file = file.replace(/\?[^#:\s]*(:\d+(?::\d+)?)$/, "$1");
  file = file.replace(/[?#].*$/, "");
  file = file.replace(/^[A-Za-z]:\//, "");

  const match =
    file.match(/(?:^|\/)((?:src)\/.+)$/) ||
    file.match(
      /(?:^|\/)((?:app|pages|lib|components|routes|views|features|modules|test)\/.+)$/,
    ) ||
    file.match(/(?:^|\/)((?:client|web|frontend)\/.+)$/);
  if (match?.[1]) {
    file = match[1];
  } else {
    const parts = file.split("/").filter((part) => part.length > 0);
    file = parts.length > 3 ? parts.slice(-3).join("/") : parts.join("/");
  }

  if (!file) {
    return undefined;
  }
  return file.length > 200 ? file.slice(0, 200) : file;
}

function normalizeIngestedEvent(item: unknown): XrayEvent | null {
  if (item === null || typeof item !== "object" || Array.isArray(item)) {
    return null;
  }

  const record = item as Record<string, unknown>;
  const kind = record["kind"];
  const ts =
    typeof record["ts"] === "number" && Number.isFinite(record["ts"])
      ? record["ts"]
      : Date.now();
  const actionId =
    typeof record["actionId"] === "string" && record["actionId"].trim().length > 0
      ? record["actionId"].trim()
      : undefined;

  if (kind === "ui_action") {
    const actionType = record["actionType"];
    const route = record["route"];
    if (
      !actionId ||
      (actionType !== "click" &&
        actionType !== "submit" &&
        actionType !== "route") ||
      typeof route !== "string"
    ) {
      return null;
    }

    const component =
      typeof record["component"] === "string"
        ? record["component"].trim().slice(0, 100)
        : "";
    const componentFile =
      typeof record["componentFile"] === "string"
        ? sanitizeComponentFile(record["componentFile"])
        : undefined;

    const event: UiActionEvent = {
      id:
        typeof record["id"] === "string" && record["id"]
          ? record["id"]
          : makeEventId("ui"),
      kind: "ui_action",
      ts,
      actionId,
      actionType,
      route,
      ...(typeof record["target"] === "string" ? { target: record["target"] } : {}),
      ...(typeof record["label"] === "string" ? { label: record["label"] } : {}),
      ...(component.length > 0 ? { component } : {}),
      ...(componentFile !== undefined ? { componentFile } : {}),
    };
    return event;
  }

  if (kind === "console_error") {
    const source = record["source"];
    const message = record["message"];
    if (
      (source !== "console.error" &&
        source !== "window.onerror" &&
        source !== "unhandledrejection") ||
      typeof message !== "string"
    ) {
      return null;
    }

    const stack = Array.isArray(record["stack"])
      ? record["stack"].filter((frame): frame is string => typeof frame === "string")
      : undefined;

    const event: ConsoleErrorEvent = {
      id:
        typeof record["id"] === "string" && record["id"]
          ? record["id"]
          : makeEventId("ce"),
      kind: "console_error",
      ts,
      ...(actionId !== undefined ? { actionId } : {}),
      source,
      ...(typeof record["route"] === "string" ? { route: record["route"] } : {}),
      message,
      ...(stack !== undefined && stack.length > 0 ? { stack } : {}),
    };
    return event;
  }

  if (kind === "asset_error") {
    const url = record["url"];
    if (typeof url !== "string" || url.length === 0) {
      return null;
    }

    const event: AssetErrorEvent = {
      id:
        typeof record["id"] === "string" && record["id"]
          ? record["id"]
          : makeEventId("ae"),
      kind: "asset_error",
      ts,
      ...(actionId !== undefined ? { actionId } : {}),
      ...(typeof record["route"] === "string" ? { route: record["route"] } : {}),
      url,
      ...(typeof record["tagName"] === "string"
        ? { tagName: record["tagName"] }
        : {}),
      ...(typeof record["status"] === "number" && Number.isFinite(record["status"])
        ? { status: record["status"] }
        : {}),
    };
    return event;
  }

  if (kind === "db_query") {
    const engine = record["engine"];
    const sqlRaw = record["sql"];
    const durationRaw = record["durationMs"];
    if (
      (engine !== "postgres" && engine !== "sqlite" && engine !== "prisma") ||
      typeof sqlRaw !== "string" ||
      typeof durationRaw !== "number" ||
      !Number.isFinite(durationRaw) ||
      durationRaw < 0
    ) {
      return null;
    }

    const sql = sqlRaw.trim().slice(0, MAX_DB_SQL_LEN);
    if (sql.length === 0) {
      return null;
    }

    const paramTypes = Array.isArray(record["paramTypes"])
      ? record["paramTypes"]
          .filter((item): item is string => typeof item === "string")
          .slice(0, MAX_DB_PARAM_TYPES)
          .map((item) =>
            item.replace(/[\r\n]+/g, " ").trim().slice(0, MAX_DB_PARAM_TAG_LEN),
          )
          .filter((item) => item.length > 0)
      : undefined;

    const startTs =
      typeof record["startTs"] === "number" && Number.isFinite(record["startTs"])
        ? record["startTs"]
        : undefined;
    const endTs =
      typeof record["endTs"] === "number" && Number.isFinite(record["endTs"])
        ? record["endTs"]
        : undefined;
    const rowCount =
      typeof record["rowCount"] === "number" &&
      Number.isFinite(record["rowCount"]) &&
      record["rowCount"] >= 0
        ? Math.round(record["rowCount"])
        : undefined;
    const error =
      typeof record["error"] === "string" && record["error"].trim().length > 0
        ? record["error"].trim().slice(0, MAX_DB_ERROR_LEN)
        : undefined;
    const errorCode =
      typeof record["errorCode"] === "string" &&
      record["errorCode"].trim().length > 0
        ? record["errorCode"].replace(/[\r\n]+/g, " ").trim().slice(0, MAX_DB_ERROR_CODE_LEN)
        : undefined;
    const model =
      typeof record["model"] === "string" && record["model"].trim().length > 0
        ? record["model"].replace(/[\r\n]+/g, " ").trim().slice(0, MAX_DB_META_LEN)
        : undefined;
    const operation =
      typeof record["operation"] === "string" &&
      record["operation"].trim().length > 0
        ? record["operation"].replace(/[\r\n]+/g, " ").trim().slice(0, MAX_DB_META_LEN)
        : undefined;
    const slow = record["slow"] === true ? true : undefined;

    const event: DbQueryEvent = {
      id:
        typeof record["id"] === "string" && record["id"]
          ? record["id"]
          : makeEventId("db"),
      kind: "db_query",
      ts,
      ...(actionId !== undefined ? { actionId } : {}),
      engine: engine as DbEngine,
      sql,
      ...(paramTypes !== undefined && paramTypes.length > 0 ? { paramTypes } : {}),
      durationMs: Math.max(0, Math.round(durationRaw)),
      ...(startTs !== undefined ? { startTs } : {}),
      ...(endTs !== undefined ? { endTs } : {}),
      ...(error !== undefined ? { error } : {}),
      ...(errorCode !== undefined ? { errorCode } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(operation !== undefined ? { operation } : {}),
      ...(rowCount !== undefined ? { rowCount } : {}),
      ...(slow === true ? { slow: true } : {}),
    };
    return event;
  }

  return null;
}

function readBoundedBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<{ status: "ok"; buffer: Buffer } | { status: "too_large" }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    req.on("data", (chunk: Buffer) => {
      if (settled) {
        return;
      }
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        resolve({ status: "too_large" });
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (settled) {
        return;
      }
      settled = true;
      resolve({ status: "ok", buffer: Buffer.concat(chunks) });
    });

    req.on("error", (err) => {
      if (settled) {
        return;
      }
      settled = true;
      reject(err);
    });
  });
}

export function createProxyServer(options: ProxyServerOptions): {
  server: http.Server;
  readonly targetUrl: URL;
  readonly dbTapToken?: string;
  setTarget: (target: string) => void;
  store: RingBuffer;
  close: () => Promise<void>;
} {
  let targetReady = options.target !== undefined;
  let currentTargetUrl =
    options.target !== undefined
      ? parseValidatedTargetUrl(options.target)
      : new URL("http://127.0.0.1:0");

  const setTarget = (target: string): void => {
    currentTargetUrl = parseValidatedTargetUrl(target);
    targetReady = true;
  };

  const explicitToken = options.dbTapToken?.trim();
  const dbTapToken =
    options.dbTap === true || (explicitToken !== undefined && explicitToken.length > 0)
      ? explicitToken && explicitToken.length > 0
        ? explicitToken
        : crypto.randomBytes(24).toString("hex")
      : undefined;

  const store =
    options.store ??
    new RingBuffer(options.storeDir ? { dir: options.storeDir } : {});
  const maxBodyCaptureBytes =
    options.maxBodyCaptureBytes ?? DEFAULT_MAX_BODY_CAPTURE_BYTES;
  const badgeEnabled = Boolean(options.badge);

  const clientScriptBuffer = Buffer.from(
    generateClientScript({
      ...(options.allowHeaderOrigins !== undefined
        ? { allowHeaderOrigins: options.allowHeaderOrigins }
        : {}),
      ...(options.actionWindowMs !== undefined
        ? { actionWindowMs: options.actionWindowMs }
        : {}),
    }),
    "utf8",
  );
  const badgeJsBuffer = badgeEnabled
    ? Buffer.from(generateBadgeScript(), "utf8")
    : null;
  const badgeCssBuffer = badgeEnabled
    ? Buffer.from(generateBadgeCss(), "utf8")
    : null;

  const activeSockets = new Set<Duplex>();
  const uiHandler = createUiRouteHandler({
    store,
    targetUrl: currentTargetUrl,
    getTargetUrl: () => (targetReady ? currentTargetUrl : null),
    ...(options.onError !== undefined ? { onError: options.onError } : {}),
  });

  const recordEvents = (events: XrayEvent[]): void => {
    if (events.length === 0) {
      return;
    }
    try {
      const stored = store.appendMany(events);
      if (options.onEvent) {
        for (const ev of stored) {
          options.onEvent(ev);
        }
      }
    } catch (err) {
      options.onError?.(err instanceof Error ? err : new Error(String(err)));
    }
  };

  const recordEvent = (event: XrayEvent): void => {
    try {
      const stored = store.append(event);
      options.onEvent?.(stored);
    } catch (err) {
      options.onError?.(err instanceof Error ? err : new Error(String(err)));
    }
  };

  const handleIngest = async (
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> => {
    try {
      const read = await readBoundedBody(req, MAX_INGEST_BYTES);
      if (read.status === "too_large") {
        res.writeHead(413, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Payload Too Large");
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(read.buffer.toString("utf8"));
      } catch {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Invalid JSON");
        return;
      }

      let rawItems: unknown[];
      if (Array.isArray(parsed)) {
        rawItems = parsed;
      } else if (
        parsed !== null &&
        typeof parsed === "object" &&
        "events" in parsed &&
        Array.isArray((parsed as { events?: unknown }).events)
      ) {
        rawItems = (parsed as { events: unknown[] }).events;
      } else {
        rawItems = [parsed];
      }

      const hasDbQuery = rawItems.some(
        (item) =>
          item !== null &&
          typeof item === "object" &&
          !Array.isArray(item) &&
          (item as Record<string, unknown>)["kind"] === "db_query",
      );
      if (hasDbQuery) {
        if (!dbTapToken) {
          res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("db-tap disabled");
          return;
        }
        if (!isValidDbTapToken(req.headers["x-xray-token"], dbTapToken)) {
          res.writeHead(401, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Invalid or missing X-Xray-Token");
          return;
        }
      }

      const valid: XrayEvent[] = [];
      for (const item of rawItems) {
        const event = normalizeIngestedEvent(item);
        if (event) {
          valid.push(event);
        }
      }

      recordEvents(valid);
      res.writeHead(204);
      res.end();
    } catch (err) {
      options.onError?.(err instanceof Error ? err : new Error(String(err)));
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Internal Error");
      } else {
        res.destroy();
      }
    }
  };

  const handleProxyRequest = (
    req: IncomingMessage,
    clientRes: ServerResponse,
  ): void => {
    if (!targetReady) {
      clientRes.writeHead(503, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      });
      clientRes.end("xray: waiting for dev server to start...");
      return;
    }

    const activeTargetUrl = currentTargetUrl;
    const startTs = Date.now();
    const method = req.method ?? "GET";
    const rawUrl = req.url ?? "/";
    const actionId = extractActionId(req.headers);
    const reqHeaders = normalizeHeaders(req.headers);

    const upstreamHeaders: OutgoingHttpHeaders = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (value === undefined) {
        continue;
      }
      if (key.toLowerCase() === "proxy-connection") {
        continue;
      }
      upstreamHeaders[key] = Array.isArray(value) ? [...value] : value;
    }
    upstreamHeaders["host"] = activeTargetUrl.host;

    if (isHtmlLikelyRequest(req.headers, method)) {
      upstreamHeaders["accept-encoding"] = "identity";
    }

    const isSecure = activeTargetUrl.protocol === "https:";
    const upstreamPath = joinTargetPath(activeTargetUrl.pathname, rawUrl);
    const requestFn = isSecure ? https.request : http.request;

    const reqTap = new BodyTap(maxBodyCaptureBytes);
    let recorded = false;

    const emitHttpEvent = (
      status: number,
      extras: {
        resHeaders?: Record<string, string>;
        resBody?: string;
        error?: string;
      },
    ): void => {
      if (recorded) {
        return;
      }
      recorded = true;
      const endTs = Date.now();
      const reqBody = reqTap.toUtf8(req.headers["content-encoding"]);

      const event: HttpEvent = {
        id: makeEventId("http"),
        kind: "http",
        ts: endTs,
        ...(actionId !== undefined ? { actionId } : {}),
        method,
        url: rawUrl,
        status,
        durationMs: Math.max(0, endTs - startTs),
        startTs,
        endTs,
        reqHeaders,
        ...(extras.resHeaders !== undefined
          ? { resHeaders: extras.resHeaders }
          : {}),
        ...(reqBody !== undefined ? { reqBody } : {}),
        ...(extras.resBody !== undefined ? { resBody: extras.resBody } : {}),
        ...(extras.error !== undefined ? { error: extras.error } : {}),
      };

      recordEvent(event);
    };

    const proxyReq = requestFn(
      {
        protocol: activeTargetUrl.protocol,
        hostname: activeTargetUrl.hostname,
        port: activeTargetUrl.port || (isSecure ? 443 : 80),
        method,
        path: upstreamPath,
        headers: upstreamHeaders,
        ...(isSecure ? { rejectUnauthorized: false } : {}),
      },
      (proxyRes) => {
        const statusCode = proxyRes.statusCode ?? 502;
        const outHeaders = copyOutgoingHeaders(proxyRes.headers);
        const rewrittenLocation = rewriteLocationHeader(
          proxyRes.headers["location"],
          activeTargetUrl,
          req.headers.host,
        );
        if (rewrittenLocation !== undefined) {
          outHeaders["location"] = rewrittenLocation;
        }

        const recordedResHeaders = normalizeHeaders(proxyRes.headers);

        const shouldInject =
          method.toUpperCase() !== "HEAD" &&
          statusCode >= 200 &&
          statusCode !== 204 &&
          statusCode !== 304 &&
          !(statusCode >= 300 && statusCode < 400) &&
          isHtmlContentType(proxyRes.headers["content-type"]);

        if (shouldInject) {
          const chunks: Buffer[] = [];
          proxyRes.on("data", (chunk: Buffer) => {
            chunks.push(chunk);
          });

          proxyRes.on("end", () => {
            const rawBody = Buffer.concat(chunks);
            const headersForInject: IncomingHttpHeaders = { ...proxyRes.headers };
            if (rewrittenLocation !== undefined) {
              headersForInject["location"] = rewrittenLocation;
            }
            const prepared = prepareInjectedHtmlResponse(
              rawBody,
              headersForInject,
              DEFAULT_CLIENT_SCRIPT_SRC,
              { badge: badgeEnabled },
            );

            let resBody: string | undefined;
            if (statusCode >= 400) {
              const decoded = decompressBody(
                rawBody,
                proxyRes.headers["content-encoding"],
              );
              if (decoded && decoded.length > 0) {
                resBody = decoded.subarray(0, maxBodyCaptureBytes).toString("utf8");
              }
            }

            if (!clientRes.headersSent && !clientRes.destroyed) {
              clientRes.writeHead(statusCode, prepared.headers);
              clientRes.end(prepared.body);
            }

            emitHttpEvent(statusCode, {
              resHeaders: recordedResHeaders,
              ...(resBody !== undefined ? { resBody } : {}),
            });
          });

          proxyRes.on("error", (err) => {
            options.onError?.(err);
            emitHttpEvent(502, {
              resHeaders: recordedResHeaders,
              error: err.message,
            });
            if (!clientRes.headersSent) {
              clientRes.writeHead(502, {
                "Content-Type": "text/plain; charset=utf-8",
              });
              clientRes.end("Bad Gateway");
            } else {
              clientRes.destroy();
            }
          });
          return;
        }

        const captureBody = shouldCaptureResBody(
          proxyRes.headers["content-type"],
          statusCode,
        );
        const resTap = captureBody ? new BodyTap(maxBodyCaptureBytes) : null;

        if (!clientRes.headersSent && !clientRes.destroyed) {
          clientRes.writeHead(statusCode, outHeaders);
        }

        if (resTap) {
          proxyRes.on("data", (chunk: Buffer) => {
            resTap.push(chunk);
          });
        }

        proxyRes.on("end", () => {
          const resBody = resTap
            ? resTap.toUtf8(proxyRes.headers["content-encoding"])
            : undefined;
          emitHttpEvent(statusCode, {
            resHeaders: recordedResHeaders,
            ...(resBody !== undefined ? { resBody } : {}),
          });
        });

        proxyRes.on("error", (err) => {
          options.onError?.(err);
          emitHttpEvent(statusCode, {
            resHeaders: recordedResHeaders,
            error: err.message,
          });
          clientRes.destroy();
        });

        proxyRes.pipe(clientRes);
      },
    );

    proxyReq.on("error", (err) => {
      options.onError?.(err);
      emitHttpEvent(502, { error: err.message });
      if (!clientRes.headersSent && !clientRes.destroyed) {
        clientRes.writeHead(502, {
          "Content-Type": "text/plain; charset=utf-8",
        });
        clientRes.end(`Bad Gateway: ${err.message}`);
      } else {
        clientRes.destroy();
      }
    });

    req.on("data", (chunk: Buffer) => {
      reqTap.push(chunk);
    });

    req.on("aborted", () => {
      proxyReq.destroy();
    });

    clientRes.on("close", () => {
      if (!clientRes.writableEnded) {
        proxyReq.destroy();
      }
    });

    req.pipe(proxyReq);
  };

  const server = http.createServer((req, res) => {
    const rawUrl = req.url ?? "/";
    const pathname = getPathname(rawUrl);

    if (pathname.startsWith("/__xray/")) {
      const method = (req.method ?? "GET").toUpperCase();
      if (
        pathname === DEFAULT_CLIENT_SCRIPT_SRC &&
        (method === "GET" || method === "HEAD")
      ) {
        res.writeHead(200, {
          "Content-Type": "application/javascript; charset=utf-8",
          "Content-Length": String(clientScriptBuffer.byteLength),
          "Cache-Control": "no-store",
        });
        res.end(method === "HEAD" ? undefined : clientScriptBuffer);
        return;
      }

      if (badgeEnabled && (pathname === BADGE_JS_PATH || pathname === BADGE_CSS_PATH)) {
        if (method !== "GET" && method !== "HEAD") {
          const allowBody = Buffer.from("Method Not Allowed", "utf8");
          res.writeHead(405, {
            Allow: "GET, HEAD",
            "Content-Type": "text/plain; charset=utf-8",
            "Content-Length": String(allowBody.byteLength),
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          });
          res.end(allowBody);
          return;
        }
        const isJs = pathname === BADGE_JS_PATH;
        const body = isJs ? badgeJsBuffer! : badgeCssBuffer!;
        res.writeHead(200, {
          "Content-Type": isJs
            ? "application/javascript; charset=utf-8"
            : "text/css; charset=utf-8",
          "Content-Length": String(body.byteLength),
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(method === "HEAD" ? undefined : body);
        return;
      }

      if (pathname === "/__xray/ingest") {
        if (method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }
        if (method === "POST") {
          void handleIngest(req, res);
          return;
        }
      }

      if (uiHandler.handleRequest(req, res, pathname, rawUrl)) {
        return;
      }

      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    handleProxyRequest(req, res);
  });

  server.on("connection", (socket) => {
    activeSockets.add(socket);
    socket.once("close", () => {
      activeSockets.delete(socket);
    });
  });

  server.on("upgrade", (req, socket, head) => {
    if (!targetReady) {
      socket.destroy();
      return;
    }
    handleWebSocketUpgrade(req, socket, head, {
      targetUrl: currentTargetUrl,
      activeSockets,
      ...(options.onError !== undefined ? { onError: options.onError } : {}),
    });
  });

  const close = (): Promise<void> =>
    new Promise((resolve, reject) => {
      uiHandler.close();
      for (const socket of activeSockets) {
        try {
          if (!socket.destroyed) {
            socket.destroy();
          }
        } catch {
          // Ignore teardown errors.
        }
      }
      activeSockets.clear();
      server.closeAllConnections?.();

      if (!server.listening) {
        resolve();
        return;
      }

      server.close((err) => {
        if (err) {
          reject(err);
          return;
        }
        resolve();
      });
    });

  return {
    server,
    get targetUrl() {
      return currentTargetUrl;
    },
    ...(dbTapToken !== undefined ? { dbTapToken } : {}),
    setTarget,
    store,
    close,
  };
}

export function startProxyServer(
  options: ProxyServerOptions,
): Promise<ProxyServerHandle> {
  const host = options.host ?? DEFAULT_PROXY_HOST;
  const port = options.port ?? DEFAULT_PROXY_PORT;
  const created = createProxyServer(options);
  const { server, store, close, setTarget, dbTapToken } = created;

  return new Promise((resolve, reject) => {
    const onError = (err: Error): void => {
      reject(err);
    };

    server.once("error", onError);
    server.listen(port, host, () => {
      server.removeListener("error", onError);
      const addr = server.address() as AddressInfo;
      const resolvedPort = addr.port;
      resolve({
        server,
        port: resolvedPort,
        host,
        url: `http://${host}:${resolvedPort}`,
        get targetUrl() {
          return created.targetUrl;
        },
        ...(dbTapToken !== undefined ? { dbTapToken } : {}),
        setTarget,
        store,
        close,
      });
    });
  });
}
