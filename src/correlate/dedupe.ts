import type {
  AssetErrorEvent,
  ConsoleErrorEvent,
  DbQueryEvent,
  ErrorGroup,
  HttpEvent,
  ServerLogEvent,
  XrayEvent,
} from "../types.js";
import {
  DEFAULT_SERVER_LOG_POST_MS,
  DEFAULT_SERVER_LOG_PRE_MS,
  findCorrelatedServerLogsForHttp,
} from "./timeline.js";

export const DEFAULT_SINCE_SECONDS = 300;
export const DEFAULT_ERROR_LIMIT = 10;

export interface DedupeErrorsOptions {
  sinceSeconds?: number;
  limit?: number;
  now?: number;
  serverLogPreMs?: number;
  serverLogPostMs?: number;
}

export interface DedupeErrorsResult {
  groups: ErrorGroup[];
  totalGroups: number;
  sinceSeconds: number;
}

const UUID_SEG_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_SEG_RE = /^\d+$/;
const LONG_HEX_SEG_RE = /^[0-9a-f]{24,}$/i;

const CATEGORY_PRIORITY: Record<ErrorGroup["category"], number> = {
  http: 0,
  db: 1,
  server: 2,
  console: 3,
  asset: 4,
};

const ASSET_HTTP_WINDOW_MS = 2000;

function extractPathOnly(rawUrl: string): string {
  const withoutHash = rawUrl.split("#")[0] ?? rawUrl;
  const withoutQuery = withoutHash.split("?")[0] ?? withoutHash;
  if (/^https?:\/\//i.test(withoutQuery)) {
    try {
      const parsed = new URL(withoutQuery);
      return parsed.pathname || "/";
    } catch {
      return withoutQuery;
    }
  }
  return withoutQuery.startsWith("/") ? withoutQuery : `/${withoutQuery}`;
}

export function normalizeUrlForFingerprint(rawUrl: string): string {
  const pathname = extractPathOnly(rawUrl);
  const segments = pathname.split("/");
  const normalized = segments.map((seg) => {
    if (seg.length === 0) {
      return seg;
    }
    if (UUID_SEG_RE.test(seg)) {
      return ":uuid";
    }
    if (NUMERIC_SEG_RE.test(seg) || LONG_HEX_SEG_RE.test(seg)) {
      return ":id";
    }
    return seg;
  });
  return normalized.join("/") || "/";
}

function cleanLocationPath(rawLoc: string): string {
  let loc = rawLoc.trim().replace(/\\/g, "/");
  loc = loc.replace(/^file:\/\/\//i, "");
  loc = loc.replace(/^file:\/\//i, "");
  loc = loc.replace(/^https?:\/\/[^/]+\//i, "");
  loc = loc.replace(/^[A-Za-z]:\//, "");

  // Trim absolute directories down to repo-relative segments when standard markers appear.
  const srcMatch = loc.match(/(?:^|\/)((?:src|app|pages|lib|components|server|api|routes|test)\/.+)$/);
  if (srcMatch?.[1]) {
    loc = srcMatch[1];
  } else {
    const parts = loc.split("/").filter((p) => p.length > 0);
    if (parts.length > 3) {
      loc = parts.slice(-3).join("/");
    }
  }
  return loc;
}

function parseSingleFrame(frame: string): { location: string; isInternal: boolean } | null {
  const trimmed = frame.trim();
  if (trimmed.length === 0) {
    return null;
  }

  let candidate: string | undefined;

  // V8: "at fn (path:line:col)" or "at path:line:col"
  const v8Paren = trimmed.match(/^at\s+(?:async\s+)?(?:.+?)\s+\((.+?:\d+(?::\d+)?)\)$/);
  const v8Bare = trimmed.match(/^at\s+(?:async\s+)?(.+?:\d+(?::\d+)?)$/);
  // Python: File "path", line 42, in fn
  const pyMatch = trimmed.match(/^File\s+"([^"]+)",\s+line\s+(\d+)/);
  // Firefox/Safari: fn@http://host/path:line:col
  const ffMatch = trimmed.match(/^[^@\s]*@(.+?:\d+(?::\d+)?)$/);

  if (v8Paren?.[1]) {
    candidate = v8Paren[1];
  } else if (v8Bare?.[1]) {
    candidate = v8Bare[1];
  } else if (pyMatch?.[1] && pyMatch[2]) {
    candidate = `${pyMatch[1]}:${pyMatch[2]}`;
  } else if (ffMatch?.[1]) {
    candidate = ffMatch[1];
  } else if (/^[^\s()]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go):\d+(?::\d+)?$/.test(trimmed)) {
    candidate = trimmed;
  }

  if (!candidate) {
    return null;
  }

  const normalized = candidate.replace(/\\/g, "/");
  const isInternal =
    normalized.includes("node:") ||
    normalized.includes("internal/") ||
    normalized.includes("node_modules/") ||
    normalized.includes("<anonymous>");

  return {
    location: cleanLocationPath(candidate),
    isInternal,
  };
}

export function extractPrimaryLocation(
  frames?: readonly string[],
): string | undefined {
  if (!frames || frames.length === 0) {
    return undefined;
  }

  let fallback: string | undefined;
  for (const frame of frames) {
    const parsed = parseSingleFrame(frame);
    if (!parsed) {
      continue;
    }
    if (!parsed.isInternal) {
      return parsed.location;
    }
    if (fallback === undefined) {
      fallback = parsed.location;
    }
  }

  return fallback;
}

function cleanSingleLineMessage(raw: string): string {
  const firstLine = (raw.split(/\r?\n/)[0] ?? raw).replace(/\s+/g, " ").trim();
  const withoutPrefix = firstLine
    .replace(/^(?:ERROR|FATAL|CRITICAL|⨯|✖):\s*/i, "")
    .trim();
  return withoutPrefix.length > 0 ? withoutPrefix : firstLine;
}

function normalizeMessageForFingerprint(raw: string): string {
  return cleanSingleLineMessage(raw)
    .toLowerCase()
    .replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      ":uuid",
    )
    .replace(/\b\d+\b/g, ":n")
    .slice(0, 140);
}

function isFailingHttp(event: HttpEvent): boolean {
  return event.status >= 400 || event.status === 0 || Boolean(event.error);
}

function serverLogPriority(log: ServerLogEvent): number {
  if (log.category === "sql_error") {
    return 0;
  }
  if (log.category === "stack_trace") {
    return 1;
  }
  return 2;
}

function pickDisplayAssetUrl(rawUrl: string): string {
  if (/^https?:\/\//i.test(rawUrl)) {
    return rawUrl.split("?")[0] ?? rawUrl;
  }
  return extractPathOnly(rawUrl);
}

function normalizeSqlForFingerprint(sql: string): string {
  return sql
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/'(?:''|[^'])*'/g, ":?")
    .replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      ":uuid",
    )
    .replace(/\b\d+\b/g, ":n")
    .slice(0, 120);
}

function clipSqlPreview(sql: string, maxLen = 90): string {
  const compact = sql.replace(/\s+/g, " ").trim();
  if (compact.length <= maxLen) {
    return compact;
  }
  return `${compact.slice(0, Math.max(0, maxLen - 3))}...`;
}

function inferActionIdForTimestamp(
  ts: number,
  explicitActionId: string | undefined,
  allHttpEvents: readonly HttpEvent[],
  preMs: number,
  postMs: number,
): string | undefined {
  if (explicitActionId !== undefined) {
    return explicitActionId;
  }
  const overlapping = allHttpEvents.filter(
    (http) =>
      http.actionId !== undefined &&
      ts >= http.startTs - preMs &&
      ts <= http.endTs + postMs,
  );
  if (overlapping.length === 1) {
    return overlapping[0]?.actionId;
  }
  return undefined;
}

function addToGroupMap(
  map: Map<string, ErrorGroup>,
  entry: {
    fingerprint: string;
    category: ErrorGroup["category"];
    summary: string;
    location?: string;
    ts: number;
    actionId?: string;
    sampleEvent: XrayEvent;
  },
): void {
  const existing = map.get(entry.fingerprint);
  if (!existing) {
    map.set(entry.fingerprint, {
      fingerprint: entry.fingerprint,
      category: entry.category,
      summary: entry.summary,
      ...(entry.location !== undefined ? { location: entry.location } : {}),
      count: 1,
      lastSeenTs: entry.ts,
      ...(entry.actionId !== undefined ? { latestActionId: entry.actionId } : {}),
      sampleEvent: entry.sampleEvent,
    });
    return;
  }

  existing.count += 1;
  if (entry.ts >= existing.lastSeenTs) {
    existing.lastSeenTs = entry.ts;
    existing.sampleEvent = entry.sampleEvent;
    existing.summary = entry.summary;
    if (entry.location !== undefined) {
      existing.location = entry.location;
    }
    if (entry.actionId !== undefined) {
      existing.latestActionId = entry.actionId;
    }
  } else if (existing.latestActionId === undefined && entry.actionId !== undefined) {
    existing.latestActionId = entry.actionId;
  }
}

function computeGroupScore(group: ErrorGroup, now: number): number {
  const ageMinutes = Math.max(0, (now - group.lastSeenTs) / 1000) / 60;
  return (1 + Math.log2(group.count)) / (1 + ageMinutes);
}

export function groupErrors(
  events: readonly XrayEvent[],
  options: DedupeErrorsOptions = {},
): DedupeErrorsResult {
  const sinceSeconds = options.sinceSeconds ?? DEFAULT_SINCE_SECONDS;
  const limit = options.limit ?? DEFAULT_ERROR_LIMIT;
  const now = options.now ?? Date.now();
  const preMs = options.serverLogPreMs ?? DEFAULT_SERVER_LOG_PRE_MS;
  const postMs = options.serverLogPostMs ?? DEFAULT_SERVER_LOG_POST_MS;
  const cutoff = sinceSeconds > 0 ? now - sinceSeconds * 1000 : -Infinity;

  const allHttpEvents: HttpEvent[] = [];
  const inWindowHttp: HttpEvent[] = [];
  const inWindowDbErrors: DbQueryEvent[] = [];
  const inWindowServerErrors: ServerLogEvent[] = [];
  const inWindowConsole: ConsoleErrorEvent[] = [];
  const inWindowAssets: AssetErrorEvent[] = [];

  for (const event of events) {
    if (event.kind === "http") {
      allHttpEvents.push(event);
    }
    if (event.ts < cutoff) {
      continue;
    }

    switch (event.kind) {
      case "http": {
        const pathname = extractPathOnly(event.url);
        if (!pathname.startsWith("/__xray/") && isFailingHttp(event)) {
          inWindowHttp.push(event);
        }
        break;
      }
      case "db_query":
        if (event.error) {
          inWindowDbErrors.push(event);
        }
        break;
      case "server_log":
        if (event.level === "error") {
          inWindowServerErrors.push(event);
        }
        break;
      case "console_error":
        inWindowConsole.push(event);
        break;
      case "asset_error":
        inWindowAssets.push(event);
        break;
      case "ui_action":
        break;
    }
  }

  // Pre-pass 1: Fuse asset errors with matching failing HTTP 4xx/5xx requests.
  const absorbedHttpIds = new Set<string>();
  const assetEffectiveStatus = new Map<string, number | undefined>();

  for (const asset of inWindowAssets) {
    const assetNormPath = normalizeUrlForFingerprint(asset.url);
    let matchedHttp: HttpEvent | undefined;
    let bestDiff = Infinity;

    for (const http of inWindowHttp) {
      if (http.status < 400 || absorbedHttpIds.has(http.id)) {
        continue;
      }
      if (normalizeUrlForFingerprint(http.url) !== assetNormPath) {
        continue;
      }
      const diff = Math.abs(http.ts - asset.ts);
      if (diff <= ASSET_HTTP_WINDOW_MS && diff < bestDiff) {
        bestDiff = diff;
        matchedHttp = http;
      }
    }

    if (matchedHttp !== undefined) {
      absorbedHttpIds.add(matchedHttp.id);
      assetEffectiveStatus.set(asset.id, asset.status ?? matchedHttp.status);
    } else {
      assetEffectiveStatus.set(asset.id, asset.status);
    }
  }

  const remainingFailingHttp = inWindowHttp.filter(
    (http) => !absorbedHttpIds.has(http.id),
  );

  // Pre-pass 2: Fuse failing HTTP requests with correlated server error logs.
  const absorbedServerIds = new Set<string>();
  const httpServerAttachment = new Map<string, ServerLogEvent>();

  const candidateMatchesByHttp = new Map<string, ServerLogEvent[]>();
  const serverLogClaimCount = new Map<string, number>();

  for (const http of remainingFailingHttp) {
    const correlated = findCorrelatedServerLogsForHttp(http, events, {
      serverLogPreMs: preMs,
      serverLogPostMs: postMs,
    }).filter((item) => item.event.level === "error");

    const logs = correlated.map((item) => item.event);
    candidateMatchesByHttp.set(http.id, logs);
    for (const log of logs) {
      serverLogClaimCount.set(log.id, (serverLogClaimCount.get(log.id) ?? 0) + 1);
    }
  }

  for (const http of remainingFailingHttp) {
    const logs = candidateMatchesByHttp.get(http.id) ?? [];
    if (logs.length === 0) {
      continue;
    }

    const unambiguous = logs.filter((log) => (serverLogClaimCount.get(log.id) ?? 0) === 1);
    const pool = unambiguous.length > 0 ? unambiguous : logs;

    const sortedPool = [...pool].sort((a, b) => {
      const pDiff = serverLogPriority(a) - serverLogPriority(b);
      if (pDiff !== 0) {
        return pDiff;
      }
      return a.ts - b.ts;
    });

    const primary = sortedPool[0];
    if (primary !== undefined) {
      httpServerAttachment.set(http.id, primary);
    }
    for (const log of unambiguous) {
      absorbedServerIds.add(log.id);
    }
  }

  const groupsMap = new Map<string, ErrorGroup>();

  for (const http of remainingFailingHttp) {
    const method = http.method.toUpperCase();
    const pathname = extractPathOnly(http.url);
    const normalizedPath = normalizeUrlForFingerprint(http.url);
    const attachedLog = httpServerAttachment.get(http.id);

    const serverMsg = attachedLog
      ? cleanSingleLineMessage(attachedLog.message)
      : http.error
        ? cleanSingleLineMessage(http.error)
        : undefined;
    const location = attachedLog
      ? extractPrimaryLocation(attachedLog.frames)
      : undefined;

    const statusLabel = http.status > 0 ? String(http.status) : "ERR";
    const summary = `HTTP ${statusLabel} ${method} ${pathname}${serverMsg ? ` -> ${serverMsg}` : ""}`;
    const fingerprint = `http|${method}|${http.status}|${normalizedPath}|${serverMsg ? normalizeMessageForFingerprint(serverMsg) : ""}|${location ?? ""}`;

    addToGroupMap(groupsMap, {
      fingerprint,
      category: "http",
      summary,
      ...(location !== undefined ? { location } : {}),
      ts: http.ts,
      ...(http.actionId !== undefined ? { actionId: http.actionId } : {}),
      sampleEvent: http,
    });
  }

  for (const db of inWindowDbErrors) {
    const errText = db.error ?? "Database error";
    const cleanMsg = cleanSingleLineMessage(errText);
    const codePart = db.errorCode ? ` ${db.errorCode}` : "";
    const sqlPreview = clipSqlPreview(db.sql, 90);
    const paramPart =
      db.paramTypes && db.paramTypes.length > 0
        ? ` (params: ${db.paramTypes.slice(0, 6).join(", ")}${db.paramTypes.length > 6 ? ", ..." : ""})`
        : "";
    const summary = `DB [${db.engine}${codePart}] ${cleanMsg} | ${sqlPreview}${paramPart}`;
    const fingerprint = `db|${db.engine}|${db.errorCode ?? ""}|${normalizeMessageForFingerprint(cleanMsg)}|${normalizeSqlForFingerprint(db.sql)}`;
    const location =
      db.model && db.operation ? `${db.model}.${db.operation}` : undefined;
    const actionId = inferActionIdForTimestamp(
      db.startTs ?? db.ts,
      db.actionId,
      allHttpEvents,
      preMs,
      postMs,
    );

    addToGroupMap(groupsMap, {
      fingerprint,
      category: "db",
      summary,
      ...(location !== undefined ? { location } : {}),
      ts: db.ts,
      ...(actionId !== undefined ? { actionId } : {}),
      sampleEvent: db,
    });
  }

  for (const log of inWindowServerErrors) {
    if (absorbedServerIds.has(log.id)) {
      continue;
    }

    const cleanMsg = cleanSingleLineMessage(log.message);
    const location = extractPrimaryLocation(log.frames);
    const label = log.category === "sql_error" ? "SQL" : "server";
    const summary = `${label} ${cleanMsg}`;
    const fingerprint = `server|${log.category}|${normalizeMessageForFingerprint(cleanMsg)}|${location ?? ""}`;
    const actionId = inferActionIdForTimestamp(
      log.ts,
      log.actionId,
      allHttpEvents,
      preMs,
      postMs,
    );

    addToGroupMap(groupsMap, {
      fingerprint,
      category: "server",
      summary,
      ...(location !== undefined ? { location } : {}),
      ts: log.ts,
      ...(actionId !== undefined ? { actionId } : {}),
      sampleEvent: log,
    });
  }

  for (const ce of inWindowConsole) {
    const cleanMsg = cleanSingleLineMessage(ce.message);
    const location = extractPrimaryLocation(ce.stack);
    const summary = `console ${cleanMsg}`;
    const fingerprint = `console|${normalizeMessageForFingerprint(cleanMsg)}|${location ?? ""}`;

    addToGroupMap(groupsMap, {
      fingerprint,
      category: "console",
      summary,
      ...(location !== undefined ? { location } : {}),
      ts: ce.ts,
      ...(ce.actionId !== undefined ? { actionId: ce.actionId } : {}),
      sampleEvent: ce,
    });
  }

  for (const asset of inWindowAssets) {
    const effectiveStatus = assetEffectiveStatus.get(asset.id);
    const statusLabel = effectiveStatus !== undefined ? String(effectiveStatus) : "ERR";
    const displayUrl = pickDisplayAssetUrl(asset.url);
    const normalizedPath = normalizeUrlForFingerprint(asset.url);
    const summary = `asset ${statusLabel} GET ${displayUrl}`;
    const fingerprint = `asset|${effectiveStatus ?? "err"}|${normalizedPath}`;

    addToGroupMap(groupsMap, {
      fingerprint,
      category: "asset",
      summary,
      ts: asset.ts,
      ...(asset.actionId !== undefined ? { actionId: asset.actionId } : {}),
      sampleEvent: asset,
    });
  }

  const sorted = Array.from(groupsMap.values()).sort((a, b) => {
    const scoreDiff = computeGroupScore(b, now) - computeGroupScore(a, now);
    if (Math.abs(scoreDiff) > 1e-9) {
      return scoreDiff;
    }
    if (b.lastSeenTs !== a.lastSeenTs) {
      return b.lastSeenTs - a.lastSeenTs;
    }
    if (b.count !== a.count) {
      return b.count - a.count;
    }
    const prioDiff = CATEGORY_PRIORITY[a.category] - CATEGORY_PRIORITY[b.category];
    if (prioDiff !== 0) {
      return prioDiff;
    }
    return a.fingerprint.localeCompare(b.fingerprint);
  });

  return {
    groups: sorted.slice(0, Math.max(0, limit)),
    totalGroups: sorted.length,
    sinceSeconds,
  };
}

export function dedupeErrors(
  events: readonly XrayEvent[],
  options: DedupeErrorsOptions = {},
): ErrorGroup[] {
  return groupErrors(events, options).groups;
}
