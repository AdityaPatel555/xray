export type {
  AssetErrorEvent,
  BaseEvent,
  CausalTrace,
  ConsoleErrorEvent,
  DbEngine,
  DbQueryEvent,
  ErrorGroup,
  EventKind,
  HttpEvent,
  ServerLogEvent,
  TimelineChannel,
  TimelineStep,
  UiActionEvent,
  XrayEvent,
} from "./types.js";

export {
  REDACTED,
  isSensitiveHeader,
  isSensitiveKey,
  redactBody,
  redactEvent,
  redactHeaders,
  redactJsonValue,
  redactText,
  redactUrl,
} from "./store/redact.js";

export {
  DEFAULT_MAX_ACTIONS,
  DEFAULT_MAX_EVENTS,
  RingBuffer,
  getStorePath,
  type RingBufferChange,
  type RingBufferListener,
  type RingBufferOptions,
  type RingBufferStats,
} from "./store/ring-buffer.js";

export {
  DEFAULT_ACTION_WINDOW_MS,
  DEFAULT_INGEST_PATH,
  generateClientScript,
  type ClientScriptOptions,
} from "./client/inject.js";

export {
  BADGE_CSS_PATH,
  BADGE_HOST_ID,
  BADGE_HOST_TAG,
  BADGE_JS_PATH,
  generateBadgeCss,
  generateBadgeScript,
  type BadgeScriptOptions,
} from "./client/badge.js";

export {
  DEFAULT_BADGE_SCRIPT_SRC,
  DEFAULT_CLIENT_SCRIPT_SRC,
  decompressBody,
  extractScriptNonce,
  injectScriptIntoHtml,
  isHtmlContentType,
  isHtmlLikelyRequest,
  prepareInjectedHtmlResponse,
  relaxCspForXray,
  type HtmlInjectOptions,
  type RelaxCspOptions,
} from "./proxy/html-inject.js";

export {
  handleWebSocketUpgrade,
  type WsProxyOptions,
} from "./proxy/ws.js";

export {
  DEFAULT_MAX_BODY_CAPTURE_BYTES,
  DEFAULT_PROXY_HOST,
  DEFAULT_PROXY_PORT,
  createProxyServer,
  startProxyServer,
  type ProxyServerHandle,
  type ProxyServerOptions,
} from "./proxy/server.js";

export {
  PortDetector,
  detectPortFromLine,
  stripAnsi,
  type DetectedPort,
  type PortDetectOptions,
} from "./capture/port-detect.js";

export {
  LogParser,
  classifyLogLine,
  isSqlErrorText,
  isStackFrameLine,
  parseLogChunk,
  type LogLineClassification,
  type LogParserOptions,
} from "./capture/log-parser.js";

export {
  detectDevCommand,
  killProcessTree,
  killProcessTreeSync,
  startProcessRunner,
  type DbTapProcessOptions,
  type DevCommandSpec,
  type ProcessExitResult,
  type ProcessRunnerHandle,
  type ProcessRunnerOptions,
} from "./capture/process-runner.js";

export {
  DEFAULT_BROWSER_FOLLOWUP_MS,
  DEFAULT_SERVER_LOG_POST_MS,
  DEFAULT_SERVER_LOG_PRE_MS,
  correlateAction,
  findCorrelatedDbQueriesForHttp,
  findCorrelatedServerLogsForHttp,
  findLatestActionId,
  listActionSummaries,
  type ActionSummary,
  type CorrelateTimelineOptions,
  type CorrelatedDbQuery,
  type CorrelatedServerLog,
  type ListActionsOptions,
} from "./correlate/timeline.js";

export {
  DEFAULT_ERROR_LIMIT,
  DEFAULT_SINCE_SECONDS,
  dedupeErrors,
  extractPrimaryLocation,
  groupErrors,
  normalizeUrlForFingerprint,
  type DedupeErrorsOptions,
  type DedupeErrorsResult,
} from "./correlate/dedupe.js";

export {
  DEFAULT_MAX_CHARS,
  DEFAULT_MAX_LINES,
  FULL_MAX_CHARS,
  formatCausalTrace,
  formatErrorGroups,
  formatRelativeTime,
  type FormatErrorsOptions,
  type FormatTraceOptions,
} from "./format/compact.js";

export {
  DEFAULT_REPRO_MAX_CHARS,
  formatReproPrompt,
  type FormatReproPromptOptions,
} from "./format/repro.js";

export {
  UI_CSS_PATH,
  UI_HTML_PATH,
  UI_JS_PATH,
  generateUiCss,
  generateUiHtml,
  generateUiScript,
} from "./ui/assets.js";

export {
  UI_API_PREFIX,
  createUiRouteHandler,
  type UiRouteHandler,
  type UiRouteHandlerOptions,
} from "./ui/api.js";

export {
  createXrayMcpServer,
  startXrayMcpServer,
  type XrayMcpServerHandle,
  type XrayMcpServerOptions,
} from "./mcp.js";

export {
  DEFAULT_DB_TAP_SLOW_MS,
  buildDbTapChildEnv,
  createDbTapReporter,
  describeParamType,
  extractDbError,
  extractParamTypes,
  extractPrismaArgsTypes,
  extractPrismaParamsTypes,
  flushDbTap,
  getCurrentActionId,
  getDefaultDbTapReporter,
  installHttpActionContextHook,
  patchBetterSqlite3Module,
  patchNodeSqliteModule,
  patchPgModule,
  patchPrismaModule,
  resolveDbTapConfigFromEnv,
  resolveDbTapPreloadPath,
  runWithActionId,
  sanitizeErrorCode,
  tapPg,
  tapPrisma,
  tapSqlite,
  type DbQueryRecordInput,
  type DbTapChildEnvConfig,
  type DbTapEnvConfig,
  type DbTapOptions,
  type DbTapReporter,
  type DbTapStoreLike,
} from "./db/index.js";
