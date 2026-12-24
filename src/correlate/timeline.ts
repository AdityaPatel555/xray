import type {
  AssetErrorEvent,
  CausalTrace,
  ConsoleErrorEvent,
  DbQueryEvent,
  HttpEvent,
  ServerLogEvent,
  TimelineChannel,
  TimelineStep,
  UiActionEvent,
  XrayEvent,
} from "../types.js";

export const DEFAULT_SERVER_LOG_PRE_MS = 50;
export const DEFAULT_SERVER_LOG_POST_MS = 500;
export const DEFAULT_BROWSER_FOLLOWUP_MS = 2000;

export interface CorrelateTimelineOptions {
  actionId?: string;
  serverLogPreMs?: number;
  serverLogPostMs?: number;
  browserFollowupMs?: number;
  includeInfoLogs?: boolean;
}

export interface CorrelatedServerLog {
  event: ServerLogEvent;
  timeCorrelated: boolean;
}

export interface CorrelatedDbQuery {
  event: DbQueryEvent;
  timeCorrelated: boolean;
}

const CHANNEL_ORDER: Record<TimelineChannel, number> = {
  ui: 0,
  http: 1,
  db: 2,
  server: 3,
  console: 4,
  asset: 5,
};

const BROWSER_PRE_SKEW_MS = 50;

function eventChannel(event: XrayEvent): TimelineChannel {
  switch (event.kind) {
    case "ui_action":
      return "ui";
    case "http":
      return "http";
    case "db_query":
      return "db";
    case "server_log":
      return "server";
    case "console_error":
      return "console";
    case "asset_error":
      return "asset";
  }
}

function eventSortTs(event: XrayEvent): number {
  if (event.kind === "http") {
    return event.startTs;
  }
  if (event.kind === "db_query") {
    return event.startTs ?? event.ts;
  }
  return event.ts;
}

function isLogInHttpWindow(
  logTs: number,
  httpEvent: HttpEvent,
  preMs: number,
  postMs: number,
): boolean {
  return logTs >= httpEvent.startTs - preMs && logTs <= httpEvent.endTs + postMs;
}

function countOverlappingHttpEvents(
  logTs: number,
  httpEvents: readonly HttpEvent[],
  preMs: number,
  postMs: number,
): number {
  let count = 0;
  for (const http of httpEvents) {
    if (isLogInHttpWindow(logTs, http, preMs, postMs)) {
      count += 1;
    }
  }
  return count;
}

export function findLatestActionId(
  events: readonly XrayEvent[],
): string | undefined {
  let bestUi: { actionId: string; ts: number; index: number } | undefined;
  let bestAny: { actionId: string; ts: number; index: number } | undefined;

  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    if (!event) {
      continue;
    }

    if (event.kind === "ui_action") {
      if (
        bestUi === undefined ||
        event.ts > bestUi.ts ||
        (event.ts === bestUi.ts && i > bestUi.index)
      ) {
        bestUi = { actionId: event.actionId, ts: event.ts, index: i };
      }
    }

    if (event.actionId !== undefined && event.actionId.length > 0) {
      if (
        bestAny === undefined ||
        event.ts > bestAny.ts ||
        (event.ts === bestAny.ts && i > bestAny.index)
      ) {
        bestAny = { actionId: event.actionId, ts: event.ts, index: i };
      }
    }
  }

  return bestUi?.actionId ?? bestAny?.actionId;
}

export function findCorrelatedServerLogsForHttp(
  httpEvent: HttpEvent,
  allEvents: readonly XrayEvent[],
  options?: {
    serverLogPreMs?: number;
    serverLogPostMs?: number;
    includeInfoLogs?: boolean;
  },
): CorrelatedServerLog[] {
  const preMs = options?.serverLogPreMs ?? DEFAULT_SERVER_LOG_PRE_MS;
  const postMs = options?.serverLogPostMs ?? DEFAULT_SERVER_LOG_POST_MS;
  const includeInfoLogs = options?.includeInfoLogs ?? false;

  const allHttpEvents: HttpEvent[] = [];
  const serverLogs: ServerLogEvent[] = [];

  for (const event of allEvents) {
    if (event.kind === "http") {
      allHttpEvents.push(event);
    } else if (event.kind === "server_log") {
      serverLogs.push(event);
    }
  }

  const matched: CorrelatedServerLog[] = [];
  for (const log of serverLogs) {
    if (log.level === "info" && !includeInfoLogs) {
      continue;
    }

    // Explicit actionId binding strictly wins over timestamps.
    if (log.actionId !== undefined) {
      if (httpEvent.actionId !== undefined && log.actionId === httpEvent.actionId) {
        matched.push({ event: log, timeCorrelated: false });
      }
      continue;
    }

    if (isLogInHttpWindow(log.ts, httpEvent, preMs, postMs)) {
      const overlaps = countOverlappingHttpEvents(
        log.ts,
        allHttpEvents,
        preMs,
        postMs,
      );
      matched.push({ event: log, timeCorrelated: overlaps > 1 });
    }
  }

  return matched;
}

export function findCorrelatedDbQueriesForHttp(
  httpEvent: HttpEvent,
  allEvents: readonly XrayEvent[],
  options?: {
    serverLogPreMs?: number;
    serverLogPostMs?: number;
  },
): CorrelatedDbQuery[] {
  const preMs = options?.serverLogPreMs ?? DEFAULT_SERVER_LOG_PRE_MS;
  const postMs = options?.serverLogPostMs ?? DEFAULT_SERVER_LOG_POST_MS;

  const allHttpEvents: HttpEvent[] = [];
  const dbQueries: DbQueryEvent[] = [];

  for (const event of allEvents) {
    if (event.kind === "http") {
      allHttpEvents.push(event);
    } else if (event.kind === "db_query") {
      dbQueries.push(event);
    }
  }

  const matched: CorrelatedDbQuery[] = [];
  for (const db of dbQueries) {
    // Explicit actionId binding strictly wins over timestamps.
    if (db.actionId !== undefined) {
      if (httpEvent.actionId !== undefined && db.actionId === httpEvent.actionId) {
        matched.push({ event: db, timeCorrelated: false });
      }
      continue;
    }

    const dbTs = db.startTs ?? db.ts;
    if (isLogInHttpWindow(dbTs, httpEvent, preMs, postMs)) {
      const overlaps = countOverlappingHttpEvents(
        dbTs,
        allHttpEvents,
        preMs,
        postMs,
      );
      matched.push({ event: db, timeCorrelated: overlaps > 1 });
    }
  }

  return matched;
}

function findLatestUiActionBefore(
  ts: number,
  uiActions: readonly UiActionEvent[],
): UiActionEvent | undefined {
  let latest: UiActionEvent | undefined;
  for (const ui of uiActions) {
    if (ui.ts <= ts + BROWSER_PRE_SKEW_MS) {
      if (latest === undefined || ui.ts >= latest.ts) {
        latest = ui;
      }
    }
  }
  return latest;
}

export function correlateAction(
  events: readonly XrayEvent[],
  options: CorrelateTimelineOptions = {},
): CausalTrace | null {
  const targetActionId = options.actionId ?? findLatestActionId(events);
  if (!targetActionId) {
    return null;
  }

  const preMs = options.serverLogPreMs ?? DEFAULT_SERVER_LOG_PRE_MS;
  const postMs = options.serverLogPostMs ?? DEFAULT_SERVER_LOG_POST_MS;
  const browserFollowupMs =
    options.browserFollowupMs ?? DEFAULT_BROWSER_FOLLOWUP_MS;
  const includeInfoLogs = options.includeInfoLogs ?? false;

  const uiActions: UiActionEvent[] = [];
  const allHttpEvents: HttpEvent[] = [];
  const actionHttpEvents: HttpEvent[] = [];
  const dbQueriesWithIndex: Array<{ event: DbQueryEvent; index: number }> = [];
  const serverLogsWithIndex: Array<{ event: ServerLogEvent; index: number }> = [];
  const browserErrorsWithIndex: Array<{
    event: ConsoleErrorEvent | AssetErrorEvent;
    index: number;
  }> = [];

  let actionEvent: UiActionEvent | undefined;
  let actionEventIndex = -1;

  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    if (!event) {
      continue;
    }

    switch (event.kind) {
      case "ui_action":
        uiActions.push(event);
        if (event.actionId === targetActionId) {
          if (actionEvent === undefined || event.ts >= actionEvent.ts) {
            actionEvent = event;
            actionEventIndex = i;
          }
        }
        break;
      case "http":
        allHttpEvents.push(event);
        if (event.actionId === targetActionId) {
          actionHttpEvents.push(event);
        }
        break;
      case "db_query":
        dbQueriesWithIndex.push({ event, index: i });
        break;
      case "server_log":
        serverLogsWithIndex.push({ event, index: i });
        break;
      case "console_error":
      case "asset_error":
        browserErrorsWithIndex.push({ event, index: i });
        break;
    }
  }

  interface CandidateStep {
    event: XrayEvent;
    timeCorrelated?: boolean;
    index: number;
  }

  const candidates: CandidateStep[] = [];
  const includedIds = new Set<string>();

  const addCandidate = (
    event: XrayEvent,
    index: number,
    timeCorrelated?: boolean,
  ): void => {
    if (includedIds.has(event.id)) {
      return;
    }
    includedIds.add(event.id);
    candidates.push(
      timeCorrelated !== undefined
        ? { event, index, timeCorrelated }
        : { event, index },
    );
  };

  if (actionEvent !== undefined) {
    addCandidate(actionEvent, actionEventIndex);
  }

  let latestActionHttpEndTs: number | undefined;
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    if (event?.kind === "http" && event.actionId === targetActionId) {
      addCandidate(event, i);
      if (latestActionHttpEndTs === undefined || event.endTs > latestActionHttpEndTs) {
        latestActionHttpEndTs = event.endTs;
      }
    }
  }

  for (const { event: db, index } of dbQueriesWithIndex) {
    if (db.actionId !== undefined) {
      if (db.actionId === targetActionId) {
        addCandidate(db, index);
      }
      continue;
    }

    const dbTs = db.startTs ?? db.ts;
    const matchesActionHttp = actionHttpEvents.some((http) =>
      isLogInHttpWindow(dbTs, http, preMs, postMs),
    );
    if (!matchesActionHttp) {
      continue;
    }

    const overlappingCount = countOverlappingHttpEvents(
      dbTs,
      allHttpEvents,
      preMs,
      postMs,
    );
    addCandidate(db, index, overlappingCount > 1);
  }

  for (const { event: log, index } of serverLogsWithIndex) {
    if (log.actionId !== undefined) {
      if (log.actionId === targetActionId) {
        addCandidate(log, index);
      }
      continue;
    }

    if (log.level === "info" && !includeInfoLogs) {
      continue;
    }

    const matchesActionHttp = actionHttpEvents.some((http) =>
      isLogInHttpWindow(log.ts, http, preMs, postMs),
    );
    if (!matchesActionHttp) {
      continue;
    }

    const overlappingCount = countOverlappingHttpEvents(
      log.ts,
      allHttpEvents,
      preMs,
      postMs,
    );
    addCandidate(log, index, overlappingCount > 1);
  }

  const anchorTs =
    actionEvent !== undefined
      ? Math.max(actionEvent.ts, latestActionHttpEndTs ?? actionEvent.ts)
      : latestActionHttpEndTs;

  for (const { event, index } of browserErrorsWithIndex) {
    if (event.actionId !== undefined) {
      if (event.actionId === targetActionId) {
        addCandidate(event, index);
      }
      continue;
    }

    if (actionEvent === undefined || anchorTs === undefined) {
      continue;
    }

    const latestPriorUi = findLatestUiActionBefore(event.ts, uiActions);
    if (latestPriorUi?.actionId !== targetActionId) {
      continue;
    }

    if (
      event.ts >= actionEvent.ts - BROWSER_PRE_SKEW_MS &&
      event.ts <= anchorTs + browserFollowupMs
    ) {
      addCandidate(event, index, true);
    }
  }

  if (candidates.length === 0) {
    return null;
  }

  candidates.sort((a, b) => {
    const tsDiff = eventSortTs(a.event) - eventSortTs(b.event);
    if (tsDiff !== 0) {
      return tsDiff;
    }
    const chDiff =
      CHANNEL_ORDER[eventChannel(a.event)] - CHANNEL_ORDER[eventChannel(b.event)];
    if (chDiff !== 0) {
      return chDiff;
    }
    return a.index - b.index;
  });

  const steps: TimelineStep[] = candidates.map((item, idx) => ({
    order: idx + 1,
    channel: eventChannel(item.event),
    ts: eventSortTs(item.event),
    ...(item.timeCorrelated === true ? { timeCorrelated: true } : {}),
    event: item.event,
  }));

  return {
    actionId: targetActionId,
    ...(actionEvent !== undefined ? { action: actionEvent } : {}),
    startedAt: actionEvent?.ts ?? steps[0]?.ts ?? 0,
    steps,
  };
}

export interface ActionSummary {
  actionId: string;
  actionType: UiActionEvent["actionType"] | "inferred";
  startedAt: number;
  lastEventTs: number;
  route?: string;
  target?: string;
  label?: string;
  component?: string;
  componentFile?: string;
  stepCount: number;
  httpCount: number;
  errorCount: number;
  maxHttpStatus?: number;
  hasErrors: boolean;
  failurePreview?: string;
}

export interface ListActionsOptions extends CorrelateTimelineOptions {
  limit?: number;
}

function clipPreview(text: string, maxLen = 96): string {
  const compact = text.replace(/\s+/g, " ").trim();
  if (compact.length <= maxLen) {
    return compact;
  }
  return `${compact.slice(0, Math.max(0, maxLen - 3))}...`;
}

export function listActionSummaries(
  events: readonly XrayEvent[],
  options: ListActionsOptions = {},
): ActionSummary[] {
  const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 50)));
  const seen = new Map<string, { latestTs: number; latestIndex: number }>();

  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    if (!event || !event.actionId) {
      continue;
    }
    const prev = seen.get(event.actionId);
    if (
      prev === undefined ||
      event.ts > prev.latestTs ||
      (event.ts === prev.latestTs && i > prev.latestIndex)
    ) {
      seen.set(event.actionId, { latestTs: event.ts, latestIndex: i });
    }
  }

  const orderedIds = [...seen.entries()]
    .sort((a, b) => {
      if (b[1].latestTs !== a[1].latestTs) {
        return b[1].latestTs - a[1].latestTs;
      }
      return b[1].latestIndex - a[1].latestIndex;
    })
    .slice(0, limit)
    .map(([id]) => id);

  const summaries: ActionSummary[] = [];

  for (const actionId of orderedIds) {
    const trace = correlateAction(events, { ...options, actionId });
    if (!trace) {
      continue;
    }

    let lastEventTs = trace.startedAt;
    let httpCount = 0;
    let errorCount = 0;
    let maxHttpStatus: number | undefined;
    let failurePreview: string | undefined;

    for (const step of trace.steps) {
      if (step.ts > lastEventTs) {
        lastEventTs = step.ts;
      }
      const ev = step.event;
      switch (ev.kind) {
        case "http": {
          if (ev.endTs > lastEventTs) {
            lastEventTs = ev.endTs;
          }
          httpCount += 1;
          if (maxHttpStatus === undefined || ev.status > maxHttpStatus) {
            maxHttpStatus = ev.status;
          }
          if (ev.status >= 400 || ev.status === 0 || Boolean(ev.error)) {
            errorCount += 1;
            if (failurePreview === undefined) {
              const statusLabel = ev.status > 0 ? String(ev.status) : "ERR";
              failurePreview = clipPreview(
                `HTTP ${statusLabel} ${ev.method.toUpperCase()} ${ev.url}`,
              );
            }
          }
          break;
        }
        case "db_query": {
          const endTs = ev.endTs ?? ev.ts;
          if (endTs > lastEventTs) {
            lastEventTs = endTs;
          }
          if (ev.error) {
            errorCount += 1;
            if (failurePreview === undefined) {
              failurePreview = clipPreview(`DB (${ev.engine}): ${ev.error}`);
            }
          }
          break;
        }
        case "server_log": {
          if (ev.level === "error") {
            errorCount += 1;
            if (failurePreview === undefined) {
              failurePreview = clipPreview(`Server: ${ev.message}`);
            }
          }
          break;
        }
        case "console_error": {
          errorCount += 1;
          if (failurePreview === undefined) {
            failurePreview = clipPreview(`Console: ${ev.message}`);
          }
          break;
        }
        case "asset_error": {
          errorCount += 1;
          if (failurePreview === undefined) {
            const statusLabel =
              ev.status !== undefined ? String(ev.status) : "ERR";
            failurePreview = clipPreview(`Asset ${statusLabel}: ${ev.url}`);
          }
          break;
        }
        case "ui_action":
          break;
      }
    }

    const action = trace.action;
    summaries.push({
      actionId: trace.actionId,
      actionType: action?.actionType ?? "inferred",
      startedAt: trace.startedAt,
      lastEventTs,
      ...(action?.route !== undefined ? { route: action.route } : {}),
      ...(action?.target !== undefined ? { target: action.target } : {}),
      ...(action?.label !== undefined ? { label: action.label } : {}),
      ...(action?.component !== undefined
        ? { component: action.component }
        : {}),
      ...(action?.componentFile !== undefined
        ? { componentFile: action.componentFile }
        : {}),
      stepCount: trace.steps.length,
      httpCount,
      errorCount,
      ...(maxHttpStatus !== undefined ? { maxHttpStatus } : {}),
      hasErrors: errorCount > 0,
      ...(failurePreview !== undefined ? { failurePreview } : {}),
    });
  }

  summaries.sort((a, b) => {
    if (b.startedAt !== a.startedAt) {
      return b.startedAt - a.startedAt;
    }
    return b.lastEventTs - a.lastEventTs;
  });

  return summaries;
}
