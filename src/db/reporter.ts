import crypto from "node:crypto";
import http from "node:http";
import https from "node:https";
import { redactText } from "../store/redact.js";
import type { DbEngine, DbQueryEvent, XrayEvent } from "../types.js";
import { getCurrentActionId } from "./context.js";
import {
  MAX_DB_ERROR_LEN,
  MAX_ERROR_CODE_LEN,
  MAX_PRISMA_META_LEN,
  MAX_SQL_LEN,
} from "./param-types.js";

export const DEFAULT_DB_TAP_SLOW_MS = 200;

const MAX_QUEUE_SIZE = 200;
const BATCH_FLUSH_COUNT = 20;
const BATCH_FLUSH_DELAY_MS = 20;
const INGEST_TIMEOUT_MS = 1500;
const DEFAULT_REPORTER_SYM = Symbol.for("xray.dbTap.defaultReporter");

export interface DbTapStoreLike {
  append(event: XrayEvent): unknown;
}

export interface DbTapOptions {
  ingestUrl?: string;
  token?: string;
  captureAll?: boolean;
  slowMs?: number;
  store?: DbTapStoreLike;
  onEvent?: (event: DbQueryEvent) => void;
  enabled?: boolean;
}

export interface DbTapEnvConfig {
  ingestUrl?: string;
  token?: string;
  captureAll: boolean;
  slowMs: number;
}

export interface DbQueryRecordInput {
  engine: DbEngine;
  sql: string;
  paramTypes?: string[];
  durationMs: number;
  startTs?: number;
  endTs?: number;
  error?: string;
  errorCode?: string;
  model?: string;
  operation?: string;
  rowCount?: number;
  actionId?: string;
}

export interface DbTapReporter {
  readonly enabled: boolean;
  readonly captureAll: boolean;
  readonly slowMs: number;
  shouldCapture: (durationMs: number, hasError: boolean) => boolean;
  record: (input: DbQueryRecordInput) => DbQueryEvent | null;
  flush: () => Promise<void>;
}

interface StoredDefaultReporter {
  signature: string;
  reporter: DbTapReporter;
}

export function resolveDbTapConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): DbTapEnvConfig {
  const rawUrl = env["XRAY_INGEST_URL"]?.trim();
  const rawToken = env["XRAY_DB_TAP_TOKEN"]?.trim();
  const rawMode = env["XRAY_DB_TAP_MODE"]?.trim().toLowerCase();
  const rawAll = env["XRAY_DB_TAP_ALL"]?.trim().toLowerCase();
  const rawSlowMs = env["XRAY_DB_TAP_SLOW_MS"]?.trim();

  const captureAll =
    rawMode === "all" || rawAll === "1" || rawAll === "true" || rawAll === "yes";

  let slowMs = DEFAULT_DB_TAP_SLOW_MS;
  if (rawSlowMs !== undefined && rawSlowMs.length > 0) {
    const parsed = Number(rawSlowMs);
    if (Number.isFinite(parsed) && Number.isInteger(parsed) && parsed > 0) {
      slowMs = parsed;
    }
  }

  return {
    ...(rawUrl && rawUrl.length > 0 ? { ingestUrl: rawUrl } : {}),
    ...(rawToken && rawToken.length > 0 ? { token: rawToken } : {}),
    captureAll,
    slowMs,
  };
}

function postEvents(
  ingestUrl: string,
  token: string | undefined,
  events: DbQueryEvent[],
): Promise<void> {
  return new Promise((resolve) => {
    let target: URL;
    try {
      target = new URL(ingestUrl);
    } catch {
      resolve();
      return;
    }
    if (target.protocol !== "http:" && target.protocol !== "https:") {
      resolve();
      return;
    }

    let body: Buffer;
    try {
      body = Buffer.from(JSON.stringify({ events }), "utf8");
    } catch {
      resolve();
      return;
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "Content-Length": String(body.byteLength),
    };
    if (token !== undefined && token.length > 0) {
      headers["X-Xray-Token"] = token;
    }

    let settled = false;
    const done = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve();
    };

    try {
      const requestFn = target.protocol === "https:" ? https.request : http.request;
      const req = requestFn(
        {
          protocol: target.protocol,
          hostname: target.hostname,
          port: target.port || (target.protocol === "https:" ? 443 : 80),
          method: "POST",
          path: `${target.pathname}${target.search}`,
          headers,
          timeout: INGEST_TIMEOUT_MS,
          ...(target.protocol === "https:" ? { rejectUnauthorized: false } : {}),
        },
        (res) => {
          res.resume();
          res.once("end", done);
          res.once("error", done);
        },
      );

      req.once("socket", (socket) => {
        socket.unref?.();
      });
      req.once("timeout", () => {
        req.destroy();
        done();
      });
      req.once("error", done);
      req.end(body);
    } catch {
      done();
    }
  });
}

function sanitizeSql(raw: string): string {
  const trimmed = raw.trim();
  const safe = trimmed.length > 0 ? trimmed : "(empty query)";
  return redactText(safe).slice(0, MAX_SQL_LEN);
}

export function createDbTapReporter(options: DbTapOptions = {}): DbTapReporter {
  const envCfg = resolveDbTapConfigFromEnv();
  const ingestUrl = options.ingestUrl ?? envCfg.ingestUrl;
  const token = options.token ?? envCfg.token;
  const captureAll = options.captureAll ?? envCfg.captureAll;
  const slowMs =
    options.slowMs !== undefined && Number.isFinite(options.slowMs) && options.slowMs > 0
      ? Math.round(options.slowMs)
      : envCfg.slowMs;
  const enabled = options.enabled ?? true;
  const store = options.store;
  const onEvent = options.onEvent;

  const queue: DbQueryEvent[] = [];
  const inFlight = new Set<Promise<void>>();
  let flushTimer: NodeJS.Timeout | null = null;

  const shouldCapture = (durationMs: number, hasError: boolean): boolean =>
    hasError || durationMs >= slowMs || captureAll;

  const dispatchBatch = (): void => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (!ingestUrl || queue.length === 0) {
      return;
    }

    const batch = queue.splice(0, queue.length);
    const promise = postEvents(ingestUrl, token, batch).finally(() => {
      inFlight.delete(promise);
    });
    inFlight.add(promise);
  };

  const scheduleFlush = (immediate: boolean): void => {
    if (!ingestUrl) {
      return;
    }
    if (immediate || queue.length >= BATCH_FLUSH_COUNT) {
      dispatchBatch();
      return;
    }
    if (flushTimer !== null) {
      return;
    }
    flushTimer = setTimeout(() => {
      flushTimer = null;
      dispatchBatch();
    }, BATCH_FLUSH_DELAY_MS);
    flushTimer.unref?.();
  };

  const record = (input: DbQueryRecordInput): DbQueryEvent | null => {
    if (!enabled) {
      return null;
    }

    const durationMs = Number.isFinite(input.durationMs)
      ? Math.max(0, Math.round(input.durationMs))
      : 0;
    const hasError = input.error !== undefined && input.error.length > 0;
    if (!shouldCapture(durationMs, hasError)) {
      return null;
    }

    const endTs =
      input.endTs !== undefined && Number.isFinite(input.endTs)
        ? input.endTs
        : Date.now();
    const startTs =
      input.startTs !== undefined && Number.isFinite(input.startTs)
        ? input.startTs
        : undefined;
    const actionId = input.actionId ?? getCurrentActionId();
    const slow = durationMs >= slowMs;

    const event: DbQueryEvent = {
      id: `db-${crypto.randomUUID().slice(0, 8)}`,
      kind: "db_query",
      ts: endTs,
      ...(actionId !== undefined && actionId.length > 0 ? { actionId } : {}),
      engine: input.engine,
      sql: sanitizeSql(input.sql),
      ...(input.paramTypes !== undefined && input.paramTypes.length > 0
        ? { paramTypes: input.paramTypes.map((p) => redactText(p)) }
        : {}),
      durationMs,
      ...(startTs !== undefined ? { startTs } : {}),
      ...(input.endTs !== undefined ? { endTs } : {}),
      ...(hasError
        ? { error: redactText(input.error!).slice(0, MAX_DB_ERROR_LEN) }
        : {}),
      ...(input.errorCode !== undefined && input.errorCode.length > 0
        ? { errorCode: redactText(input.errorCode).slice(0, MAX_ERROR_CODE_LEN) }
        : {}),
      ...(input.model !== undefined && input.model.length > 0
        ? { model: redactText(input.model).slice(0, MAX_PRISMA_META_LEN) }
        : {}),
      ...(input.operation !== undefined && input.operation.length > 0
        ? { operation: redactText(input.operation).slice(0, MAX_PRISMA_META_LEN) }
        : {}),
      ...(input.rowCount !== undefined &&
      Number.isFinite(input.rowCount) &&
      input.rowCount >= 0
        ? { rowCount: Math.round(input.rowCount) }
        : {}),
      ...(slow ? { slow: true } : {}),
    };

    if (store) {
      try {
        store.append(event);
      } catch {
        // Never crash application code on store errors.
      }
    }

    if (onEvent) {
      try {
        onEvent(event);
      } catch {
        // Never crash application code on listener errors.
      }
    }

    if (ingestUrl) {
      if (queue.length >= MAX_QUEUE_SIZE) {
        queue.shift();
      }
      queue.push(event);
      scheduleFlush(hasError);
    }

    return event;
  };

  const flush = async (): Promise<void> => {
    while (queue.length > 0 || inFlight.size > 0) {
      if (queue.length > 0) {
        dispatchBatch();
      }
      if (inFlight.size > 0) {
        await Promise.allSettled([...inFlight]);
      }
    }
  };

  return {
    enabled,
    captureAll,
    slowMs,
    shouldCapture,
    record,
    flush,
  };
}

export function getDefaultDbTapReporter(): DbTapReporter {
  const cfg = resolveDbTapConfigFromEnv();
  const signature = JSON.stringify(cfg);
  const g = globalThis as Record<PropertyKey, unknown>;
  const existing = g[DEFAULT_REPORTER_SYM] as StoredDefaultReporter | undefined;
  if (existing && existing.signature === signature) {
    return existing.reporter;
  }
  const reporter = createDbTapReporter();
  g[DEFAULT_REPORTER_SYM] = { signature, reporter } satisfies StoredDefaultReporter;
  return reporter;
}

export async function flushDbTap(): Promise<void> {
  const g = globalThis as Record<PropertyKey, unknown>;
  const existing = g[DEFAULT_REPORTER_SYM] as StoredDefaultReporter | undefined;
  if (existing) {
    await existing.reporter.flush();
  }
}
