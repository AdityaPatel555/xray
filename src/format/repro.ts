import type { DedupeErrorsResult } from "../correlate/dedupe.js";
import type {
  AssetErrorEvent,
  CausalTrace,
  ConsoleErrorEvent,
  DbQueryEvent,
  ErrorGroup,
  HttpEvent,
  ServerLogEvent,
} from "../types.js";
import {
  FULL_MAX_CHARS,
  formatCausalTrace,
  formatErrorGroups,
} from "./compact.js";

export const DEFAULT_REPRO_MAX_CHARS = 6144;

export interface FormatReproPromptOptions {
  now?: number;
  includeBodies?: boolean;
  full?: boolean;
  maxLines?: number;
  maxChars?: number;
  errors?: DedupeErrorsResult | readonly ErrorGroup[];
}

function utf8Length(str: string): number {
  return Buffer.byteLength(str, "utf8");
}

function clipInline(text: string, maxLen: number): string {
  const compact = text.replace(/\s+/g, " ").trim();
  if (compact.length <= maxLen) {
    return compact;
  }
  return `${compact.slice(0, Math.max(0, maxLen - 3))}...`;
}

function extractFailureSummaries(trace: CausalTrace): string[] {
  const summaries: string[] = [];
  for (const step of trace.steps) {
    if (summaries.length >= 4) {
      break;
    }
    switch (step.event.kind) {
      case "http": {
        const ev = step.event as HttpEvent;
        if (ev.status >= 400 || ev.status === 0 || Boolean(ev.error)) {
          const statusLabel = ev.status > 0 ? String(ev.status) : "ERR";
          const errPart = ev.error ? ` (${clipInline(ev.error, 80)})` : "";
          summaries.push(`HTTP ${statusLabel} ${ev.method.toUpperCase()} ${ev.url}${errPart}`);
        }
        break;
      }
      case "db_query": {
        const ev = step.event as DbQueryEvent;
        if (ev.error) {
          const codePart = ev.errorCode ? ` ${ev.errorCode}` : "";
          summaries.push(
            `DB [${ev.engine}${codePart}]: ${clipInline(ev.error, 100)}`,
          );
        }
        break;
      }
      case "server_log": {
        const ev = step.event as ServerLogEvent;
        if (ev.level === "error") {
          summaries.push(`Server: ${clipInline(ev.message, 100)}`);
        }
        break;
      }
      case "console_error": {
        const ev = step.event as ConsoleErrorEvent;
        summaries.push(`Console: ${clipInline(ev.message, 100)}`);
        break;
      }
      case "asset_error": {
        const ev = step.event as AssetErrorEvent;
        const statusLabel = ev.status !== undefined ? String(ev.status) : "ERR";
        summaries.push(`Asset ${statusLabel}: ${clipInline(ev.url, 100)}`);
        break;
      }
      case "ui_action":
        break;
    }
  }
  return summaries;
}

function countErrorGroups(
  errors?: DedupeErrorsResult | readonly ErrorGroup[],
): number {
  if (!errors) {
    return 0;
  }
  return Array.isArray(errors) ? errors.length : (errors as DedupeErrorsResult).groups.length;
}

export function formatReproPrompt(
  trace: CausalTrace | null,
  options: FormatReproPromptOptions = {},
): string {
  const now = options.now ?? Date.now();
  const full = options.full ?? false;
  const maxChars = options.maxChars ?? (full ? FULL_MAX_CHARS : DEFAULT_REPRO_MAX_CHARS);

  if (trace === null) {
    if (options.errors && countErrorGroups(options.errors) > 0) {
      const prefix =
        "Fix these runtime errors captured locally by `xray`.\n\n### Recent Errors\n```text\n";
      const suffix =
        "\n```\n\nPlease identify the root cause, explain the fix briefly, and apply the minimal patch.";
      const bodyBudget = Math.max(0, maxChars - utf8Length(prefix) - utf8Length(suffix));
      const body = formatErrorGroups(options.errors, {
        now,
        maxChars: bodyBudget,
      });
      return `${prefix}${body}${suffix}`;
    }
    return "No recorded actions or runtime errors found. Trigger an interaction through the xray proxy first.";
  }

  const action = trace.action;
  const actionParts: string[] = [];
  if (action) {
    const descParts: string[] = [action.actionType];
    if (action.component) {
      descParts.push(`on \`${clipInline(action.component, 50)}\``);
    }
    if (action.target) {
      descParts.push(`\`${clipInline(action.target, 80)}\``);
    }
    if (action.label) {
      descParts.push(`"${clipInline(action.label, 40)}"`);
    }
    actionParts.push(`- **Action:** \`${trace.actionId}\` (${descParts.join(" ")})`);
    if (action.componentFile) {
      actionParts.push(`- **Component source:** \`${clipInline(action.componentFile, 120)}\``);
    }
    if (action.route) {
      actionParts.push(`- **Route:** \`${clipInline(action.route, 120)}\``);
    }
  } else {
    actionParts.push(`- **Action:** \`${trace.actionId}\``);
  }

  const failures = extractFailureSummaries(trace);
  if (failures.length > 0) {
    actionParts.push(`- **Observed failures:** ${failures.join("; ")}`);
  }

  const intro = "Fix this runtime bug captured locally by `xray`.";
  const fenceOpen = "\n\n### Causal Trace\n```text\n";
  const suffix =
    "\n```\n\nPlease identify the root cause across frontend and backend, explain the fix briefly, and apply the minimal patch.";

  const bullets = [...actionParts];
  let prefix = `${intro}\n\n${bullets.join("\n")}${fenceOpen}`;
  while (bullets.length > 0 && utf8Length(prefix) + utf8Length(suffix) >= maxChars) {
    bullets.pop();
    prefix =
      bullets.length > 0
        ? `${intro}\n\n${bullets.join("\n")}${fenceOpen}`
        : `${intro}${fenceOpen}`;
  }

  const traceBudget = Math.max(0, maxChars - utf8Length(prefix) - utf8Length(suffix));
  const traceText = formatCausalTrace(trace, {
    now,
    full,
    includeBodies: options.includeBodies ?? true,
    ...(options.maxLines !== undefined ? { maxLines: options.maxLines } : {}),
    maxChars: traceBudget,
  });

  return `${prefix}${traceText}${suffix}`;
}
