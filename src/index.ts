export type {
  AssetErrorEvent,
  BaseEvent,
  CausalTrace,
  ConsoleErrorEvent,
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
  DEFAULT_CLIENT_SCRIPT_SRC,
  decompressBody,
  extractScriptNonce,
  injectScriptIntoHtml,
  isHtmlContentType,
  isHtmlLikelyRequest,
  prepareInjectedHtmlResponse,
  relaxCspForXray,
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
