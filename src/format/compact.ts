import { DEFAULT_SINCE_SECONDS, type DedupeErrorsResult } from "../correlate/dedupe.js";
import type {
  AssetErrorEvent,
  CausalTrace,
  ConsoleErrorEvent,
  DbQueryEvent,
  ErrorGroup,
  HttpEvent,
  ServerLogEvent,
  TimelineChannel,
  TimelineStep,
  UiActionEvent,
} from "../types.js";

export const DEFAULT_MAX_CHARS = 4096;
export const FULL_MAX_CHARS = 16_384;
export const DEFAULT_MAX_LINES = 40;

export interface FormatTraceOptions {
  now?: number;
  includeBodies?: boolean;
  full?: boolean;
  maxLines?: number;
  maxChars?: number;
}

export interface FormatErrorsOptions {
  now?: number;
  sinceSeconds?: number;
  totalGroups?: number;
  maxChars?: number;
}

const CHANNEL_TAG: Record<TimelineChannel, string> = {
  ui: "[ui]     ",
  http: "[http]   ",
  db: "[db]     ",
  server: "[server] ",
  console: "[console]",
  asset: "[asset]  ",
};

const CONTINUATION_INDENT = "             ";

function utf8Length(str: string): number {
  return Buffer.byteLength(str, "utf8");
}

function fitsBudget(str: string, maxChars: number): boolean {
  return str.length <= maxChars && utf8Length(str) <= maxChars;
}

function truncateToBudget(str: string, maxChars: number): string {
  if (maxChars <= 0) {
    return "";
  }
  if (fitsBudget(str, maxChars)) {
    return str;
  }

  let end = Math.min(str.length, maxChars);
  let slice = str.slice(0, end);
  while (end > 0 && !fitsBudget(slice, maxChars)) {
    end -= 1;
    // Avoid splitting a UTF-16 surrogate pair.
    const code = str.charCodeAt(end - 1);
    if (end > 0 && code >= 0xd800 && code <= 0xdbff) {
      end -= 1;
    }
    slice = str.slice(0, end);
  }
  return slice;
}

function clipInline(text: string, maxLen: number): { value: string; clipped: boolean } {
  const compact = text.replace(/\s+/g, " ").trim();
  if (compact.length <= maxLen) {
    return { value: compact, clipped: false };
  }
  if (maxLen <= 3) {
    return { value: compact.slice(0, Math.max(0, maxLen)), clipped: true };
  }
  return { value: `${compact.slice(0, maxLen - 3)}...`, clipped: true };
}

export function formatRelativeTime(ts: number, now = Date.now()): string {
  const diffMs = Math.max(0, now - ts);
  if (diffMs < 100) {
    return "0s ago";
  }
  if (diffMs < 10_000) {
    return `${(diffMs / 1000).toFixed(1)}s ago`;
  }
  if (diffMs < 60_000) {
    return `${Math.round(diffMs / 1000)}s ago`;
  }
  if (diffMs < 3_600_000) {
    return `${Math.round(diffMs / 60_000)}m ago`;
  }
  return `${Math.round(diffMs / 3_600_000)}h ago`;
}

function formatRedactedHeaders(headers?: Record<string, string>): string[] {
  if (!headers) {
    return [];
  }
  const lines: string[] = [];
  for (const [key, value] of Object.entries(headers)) {
    if (value.includes("[REDACTED]")) {
      lines.push(`${key}: ${value}`);
      if (lines.length >= 2) {
        break;
      }
    }
  }
  return lines;
}

function formatStepLines(
  step: TimelineStep,
  config: { full: boolean; includeBodies: boolean; maxFrames: number },
): { lines: string[]; omittedDetails: boolean } {
  const tag = CHANNEL_TAG[step.channel];
  const prefix = `${step.order}. ${tag} `;
  const corrSuffix = step.timeCorrelated === true ? " [time-correlated]" : "";
  const lines: string[] = [];
  let omittedDetails = false;

  switch (step.event.kind) {
    case "ui_action": {
      const ui = step.event as UiActionEvent;
      const targetPart = ui.target ?? ui.route;
      const compPart = ui.component ? `<${clipInline(ui.component, 50).value}> ` : "";
      const labelPart = ui.label ? ` ("${clipInline(ui.label, 60).value}")` : "";
      const filePart = ui.componentFile
        ? ` [${clipInline(ui.componentFile, 100).value}]`
        : "";
      lines.push(
        `${prefix}${ui.actionType} ${compPart}${targetPart}${labelPart}${filePart}${corrSuffix}`,
      );
      break;
    }

    case "http": {
      const http = step.event as HttpEvent;
      const isError = http.status >= 400 || http.status === 0 || Boolean(http.error);
      const reqCap = config.full ? 2000 : config.includeBodies ? 400 : isError ? 100 : 0;
      const resCap = config.full ? 2000 : config.includeBodies ? 400 : isError ? 160 : 0;

      let reqPart = "";
      if (http.reqBody !== undefined && http.reqBody.trim().length > 0) {
        if (reqCap > 0) {
          const clipped = clipInline(http.reqBody, reqCap);
          reqPart = ` req:${clipped.value}`;
          if (clipped.clipped) {
            omittedDetails = true;
          }
        } else {
          omittedDetails = true;
        }
      }

      const statusLabel = http.status > 0 ? String(http.status) : "ERR";
      const errSuffix = http.error ? ` (${clipInline(http.error, 120).value})` : "";
      lines.push(
        `${prefix}${http.method.toUpperCase()} ${http.url} -> ${statusLabel} (${http.durationMs}ms)${reqPart}${errSuffix}${corrSuffix}`,
      );

      for (const headerLine of formatRedactedHeaders(http.reqHeaders)) {
        lines.push(`${CONTINUATION_INDENT}${headerLine}`);
      }

      if (http.resBody !== undefined && http.resBody.trim().length > 0) {
        if (resCap > 0) {
          const clipped = clipInline(http.resBody, resCap);
          lines.push(`${CONTINUATION_INDENT}res: ${clipped.value}`);
          if (clipped.clipped) {
            omittedDetails = true;
          }
        } else {
          omittedDetails = true;
        }
      }
      break;
    }

    case "db_query": {
      const db = step.event as DbQueryEvent;
      const statusLabel = db.error ? "ERROR" : db.slow ? "SLOW" : "OK";
      const targetLabel =
        db.model && db.operation
          ? `${db.engine} ${db.model}.${db.operation}`
          : db.engine;
      const metaParts: string[] = [];
      if (db.errorCode) {
        metaParts.push(db.errorCode);
      }
      metaParts.push(`${db.durationMs}ms`);
      if (db.rowCount !== undefined && !db.error) {
        metaParts.push(`${db.rowCount} ${db.rowCount === 1 ? "row" : "rows"}`);
      }
      let paramSuffix = "";
      if (db.paramTypes && db.paramTypes.length > 0) {
        const cap = config.full ? 50 : 12;
        const shown = db.paramTypes.slice(0, cap);
        const more = db.paramTypes.length > cap ? ", ..." : "";
        paramSuffix = ` params:[${shown.join(", ")}${more}]`;
        if (db.paramTypes.length > cap) {
          omittedDetails = true;
        }
      }
      lines.push(
        `${prefix}${targetLabel} ${statusLabel} (${metaParts.join(", ")})${paramSuffix}${corrSuffix}`,
      );
      const sqlCap = config.full ? 1200 : config.includeBodies ? 400 : 200;
      const sqlClip = clipInline(db.sql, sqlCap);
      if (sqlClip.clipped) {
        omittedDetails = true;
      }
      lines.push(`${CONTINUATION_INDENT}sql: ${sqlClip.value}`);
      if (db.error) {
        const errCap = config.full ? 400 : 200;
        const errClip = clipInline(db.error, errCap);
        if (errClip.clipped) {
          omittedDetails = true;
        }
        lines.push(`${CONTINUATION_INDENT}err: ${errClip.value}`);
      }
      break;
    }

    case "server_log": {
      const log = step.event as ServerLogEvent;
      const msgCap = config.full ? 400 : 200;
      const msg = clipInline(log.message, msgCap);
      if (msg.clipped) {
        omittedDetails = true;
      }
      lines.push(`${prefix}${msg.value}${corrSuffix}`);

      if (log.frames && log.frames.length > 0) {
        const shownFrames = log.frames.slice(0, config.maxFrames);
        for (const frame of shownFrames) {
          lines.push(`${CONTINUATION_INDENT}${frame.trim()}`);
        }
        if (log.frames.length > config.maxFrames) {
          omittedDetails = true;
        }
      }
      break;
    }

    case "console_error": {
      const ce = step.event as ConsoleErrorEvent;
      const msgCap = config.full ? 400 : 200;
      const msg = clipInline(ce.message, msgCap);
      if (msg.clipped) {
        omittedDetails = true;
      }
      lines.push(`${prefix}${msg.value}${corrSuffix}`);

      if (ce.stack && ce.stack.length > 0) {
        const shownStack = ce.stack.slice(0, config.maxFrames);
        for (const frame of shownStack) {
          lines.push(`${CONTINUATION_INDENT}${frame.trim()}`);
        }
        if (ce.stack.length > config.maxFrames) {
          omittedDetails = true;
        }
      }
      break;
    }

    case "asset_error": {
      const ae = step.event as AssetErrorEvent;
      const statusLabel = ae.status !== undefined ? String(ae.status) : "ERR";
      const tagPart = ae.tagName ? ` <${ae.tagName.toLowerCase()}>` : "";
      lines.push(`${prefix}${statusLabel} GET ${ae.url}${tagPart}${corrSuffix}`);
      break;
    }
  }

  return { lines, omittedDetails };
}

function applyLinesAndByteBudget(
  allLines: string[],
  maxLines: number,
  maxChars: number,
  buildFooter: (shown: number, total: number) => string,
  hintLine?: string,
): string {
  const totalLines = allLines.length;
  const candidateLines = hintLine ? [...allLines, hintLine] : [...allLines];
  const fullText = candidateLines.join("\n");

  if (candidateLines.length <= maxLines && fitsBudget(fullText, maxChars)) {
    return fullText;
  }

  // Reserve room for the truncation marker while keeping as many leading lines as fit.
  const kept: string[] = [];
  const lineLimit = Math.max(0, Math.min(allLines.length, maxLines - 1));

  for (let i = 0; i < lineLimit; i += 1) {
    const line = allLines[i];
    if (line === undefined) {
      continue;
    }
    const nextFooter = buildFooter(i + 1, totalLines);
    const attempt = [...kept, line, nextFooter].join("\n");
    if (fitsBudget(attempt, maxChars)) {
      kept.push(line);
      continue;
    }

    // If not even the first line fits alongside the footer, clip that single line.
    if (kept.length === 0) {
      const footerOnly = buildFooter(1, totalLines);
      const avail = maxChars - utf8Length(footerOnly) - 1;
      if (avail > 0) {
        kept.push(truncateToBudget(line, avail));
      }
    }
    break;
  }

  const finalFooter = buildFooter(kept.length, totalLines);
  const result = kept.length > 0 ? `${kept.join("\n")}\n${finalFooter}` : finalFooter;
  return fitsBudget(result, maxChars) ? result : truncateToBudget(result, maxChars);
}

export function formatCausalTrace(
  trace: CausalTrace | null,
  options: FormatTraceOptions = {},
): string {
  if (trace === null) {
    return "No recorded actions found. Trigger an interaction through the xray proxy first.";
  }

  const now = options.now ?? Date.now();
  const full = options.full ?? false;
  const includeBodies = options.includeBodies ?? full;
  const maxChars = options.maxChars ?? (full ? FULL_MAX_CHARS : DEFAULT_MAX_CHARS);
  const maxLines = options.maxLines ?? (full ? 200 : DEFAULT_MAX_LINES);
  const maxFrames = full ? 15 : includeBodies ? 5 : 3;

  const headerParts = [`ACTION ${trace.actionId} (${formatRelativeTime(trace.startedAt, now)})`];
  if (trace.action?.route) {
    headerParts.push(`route: ${trace.action.route}`);
  }
  const compTag = trace.action?.component
    ? `<${clipInline(trace.action.component, 50).value}>`
    : undefined;
  const labelPart = trace.action?.label
    ? `"${clipInline(trace.action.label, 40).value}"`
    : undefined;
  if (trace.action?.target || compTag) {
    const segs = [compTag, trace.action?.target, labelPart].filter(
      (part): part is string => part !== undefined && part.length > 0,
    );
    headerParts.push(segs.join(" "));
  }

  const allLines: string[] = [headerParts.join(" | ")];
  let omittedDetails = false;

  for (const step of trace.steps) {
    const formatted = formatStepLines(step, { full, includeBodies, maxFrames });
    allLines.push(...formatted.lines);
    if (formatted.omittedDetails) {
      omittedDetails = true;
    }
  }

  const hintLine =
    !full && omittedDetails
      ? "Hint: pass --full or includeBodies:true for larger payload snippets."
      : undefined;

  return applyLinesAndByteBudget(
    allLines,
    maxLines,
    maxChars,
    (shown, total) =>
      `... [truncated: showing ${shown}/${total} lines; pass --full or actionId:${trace.actionId} for more]`,
    hintLine,
  );
}

export function formatErrorGroups(
  input: readonly ErrorGroup[] | DedupeErrorsResult,
  options: FormatErrorsOptions = {},
): string {
  let groups: readonly ErrorGroup[];
  let sinceSeconds: number;
  let totalGroups: number;

  if (Array.isArray(input)) {
    groups = input;
    sinceSeconds = options.sinceSeconds ?? DEFAULT_SINCE_SECONDS;
    totalGroups = options.totalGroups ?? groups.length;
  } else {
    const result = input as DedupeErrorsResult;
    groups = result.groups;
    sinceSeconds = options.sinceSeconds ?? result.sinceSeconds;
    totalGroups = options.totalGroups ?? result.totalGroups;
  }
  const now = options.now ?? Date.now();
  const maxChars = options.maxChars ?? DEFAULT_MAX_CHARS;

  if (groups.length === 0) {
    const empty = `ERRORS (last ${sinceSeconds}s) | 0 unique groups — no runtime errors recorded.`;
    return fitsBudget(empty, maxChars) ? empty : truncateToBudget(empty, maxChars);
  }

  const noun = totalGroups === 1 ? "group" : "groups";
  const showingSuffix =
    groups.length < totalGroups ? ` (showing top ${groups.length})` : "";
  const header = `ERRORS (last ${sinceSeconds}s) | ${totalGroups} unique ${noun}${showingSuffix}`;

  const itemLines = groups.map((group, idx) => {
    const meta = [
      `x${group.count}`,
      formatRelativeTime(group.lastSeenTs, now),
      ...(group.latestActionId ? [`action:${group.latestActionId}`] : []),
    ].join(" | ");

    const summary = clipInline(group.summary, 180).value;
    const locSuffix =
      group.location && !summary.endsWith(`(${group.location})`) && !summary.endsWith(group.location)
        ? ` (${group.location})`
        : "";
    return `${idx + 1}. [${meta}] ${summary}${locSuffix}`;
  });

  const fullText = [header, ...itemLines].join("\n");
  if (fitsBudget(fullText, maxChars)) {
    return fullText;
  }

  const kept: string[] = [header];
  for (let i = 0; i < itemLines.length; i += 1) {
    const line = itemLines[i];
    if (line === undefined) {
      continue;
    }
    const omitted = Math.max(0, totalGroups - (i + 1));
    const footer = `... [truncated: ${omitted} more groups; pass --limit or trace_last_action(actionId)]`;
    const attempt = [...kept, line, footer].join("\n");
    if (fitsBudget(attempt, maxChars)) {
      kept.push(line);
      continue;
    }
    break;
  }

  const omittedCount = Math.max(0, totalGroups - (kept.length - 1));
  const finalFooter = `... [truncated: ${omittedCount} more groups; pass --limit or trace_last_action(actionId)]`;
  const result = `${kept.join("\n")}\n${finalFooter}`;
  return fitsBudget(result, maxChars) ? result : truncateToBudget(result, maxChars);
}
