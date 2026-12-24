export type EventKind =
  | "ui_action"
  | "http"
  | "server_log"
  | "db_query"
  | "console_error"
  | "asset_error";

export type DbEngine = "postgres" | "sqlite" | "prisma";

export interface BaseEvent {
  id: string;
  kind: EventKind;
  ts: number;
  actionId?: string;
}

export interface UiActionEvent extends BaseEvent {
  kind: "ui_action";
  actionId: string;
  actionType: "click" | "submit" | "route";
  route: string;
  target?: string;
  label?: string;
  component?: string;
  componentFile?: string;
}

export interface HttpEvent extends BaseEvent {
  kind: "http";
  method: string;
  url: string;
  status: number;
  durationMs: number;
  startTs: number;
  endTs: number;
  reqHeaders?: Record<string, string>;
  resHeaders?: Record<string, string>;
  reqBody?: string;
  resBody?: string;
  error?: string;
}

export interface ServerLogEvent extends BaseEvent {
  kind: "server_log";
  stream: "stdout" | "stderr";
  level: "error" | "warn" | "info";
  category: "stack_trace" | "sql_error" | "error_line" | "log";
  message: string;
  frames?: string[];
  raw?: string;
}

export interface DbQueryEvent extends BaseEvent {
  kind: "db_query";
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
  slow?: boolean;
}

export interface ConsoleErrorEvent extends BaseEvent {
  kind: "console_error";
  source: "console.error" | "window.onerror" | "unhandledrejection";
  route?: string;
  message: string;
  stack?: string[];
}

export interface AssetErrorEvent extends BaseEvent {
  kind: "asset_error";
  route?: string;
  url: string;
  tagName?: string;
  status?: number;
}

export type XrayEvent =
  | UiActionEvent
  | HttpEvent
  | ServerLogEvent
  | DbQueryEvent
  | ConsoleErrorEvent
  | AssetErrorEvent;

export type TimelineChannel = "ui" | "http" | "server" | "db" | "console" | "asset";

export interface TimelineStep {
  order: number;
  channel: TimelineChannel;
  ts: number;
  timeCorrelated?: boolean;
  event: XrayEvent;
}

export interface CausalTrace {
  actionId: string;
  action?: UiActionEvent;
  startedAt: number;
  steps: TimelineStep[];
}

export interface ErrorGroup {
  fingerprint: string;
  category: "http" | "server" | "db" | "console" | "asset";
  summary: string;
  location?: string;
  count: number;
  lastSeenTs: number;
  latestActionId?: string;
  sampleEvent: XrayEvent;
}
