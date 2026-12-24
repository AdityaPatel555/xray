import type { XrayEvent } from "../types.js";

export const REDACTED = "[REDACTED]";

const MAX_BODY_PARSE_BYTES = 65_536;
const TRUNCATION_SUFFIX = "... [truncated]";

const SENSITIVE_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-auth-token",
  "x-access-token",
  "x-csrf-token",
  "x-xsrf-token",
  "api-key",
  "apikey",
  "x-secret-key",
  "x-session-token",
]);

const SENSITIVE_KEY_PATTERN =
  /(password|passwd|secret|token|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|credit[_-]?card|private[_-]?key|cvv|cvc)/i;

const SENSITIVE_KEY_SOURCE =
  "[A-Za-z0-9_.-]*(?:password|passwd|secret|token|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|credit[_-]?card|private[_-]?key|cvv|cvc)[A-Za-z0-9_.-]*";

const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

const URL_CREDENTIALS_RE =
  /\b([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/\s:@?#]+:)([^/\s@?#]+)(@)/g;

const JWT_RE =
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;

const TOKEN_PREFIX_RES = [
  /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{8,}\b/g,
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /\bwhsec_[A-Za-z0-9]{8,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
];

const AUTH_SCHEME_RE = /\b(Bearer|Basic)([ \t]+)([^\s"',;]+)/gi;

const HEADER_LINE_RE =
  /(^|[\r\n])([ \t]*(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key):[ \t]*)([^\r\n]+)/gi;

const KV_DOUBLE_QUOTED_RE = new RegExp(
  `(["']?${SENSITIVE_KEY_SOURCE}["']?\\s*[:=]\\s*")((?:\\\\.|[^"\\\\\\r\\n])*)(")`,
  "gi",
);

const KV_SINGLE_QUOTED_RE = new RegExp(
  `(["']?${SENSITIVE_KEY_SOURCE}["']?\\s*[:=]\\s*')((?:\\\\.|[^'\\\\\\r\\n])*)(')`,
  "gi",
);

const KV_UNQUOTED_RE = new RegExp(
  `(^|[\\s,&;?{])(${SENSITIVE_KEY_SOURCE})(\\s*[:=]\\s*)([^"'\\s&;,}\\r\\n]+)`,
  "gi",
);

export function isSensitiveHeader(name: string): boolean {
  return SENSITIVE_HEADERS.has(name.trim().toLowerCase());
}

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

export function redactText(input: string): string {
  if (!input) {
    return input;
  }

  let out = input;

  out = out.replace(PEM_PRIVATE_KEY_RE, REDACTED);
  out = out.replace(URL_CREDENTIALS_RE, `$1${REDACTED}$3`);
  out = out.replace(JWT_RE, REDACTED);

  for (const re of TOKEN_PREFIX_RES) {
    out = out.replace(re, REDACTED);
  }

  out = out.replace(
    AUTH_SCHEME_RE,
    (match, scheme: string, space: string, value: string) =>
      value === REDACTED ? match : `${scheme}${space}${REDACTED}`,
  );

  out = out.replace(
    HEADER_LINE_RE,
    (_match, lineStart: string, headerPrefix: string) =>
      `${lineStart}${headerPrefix}${REDACTED}`,
  );

  out = out.replace(
    KV_DOUBLE_QUOTED_RE,
    (_match, prefix: string, _val: string, quote: string) =>
      `${prefix}${REDACTED}${quote}`,
  );

  out = out.replace(
    KV_SINGLE_QUOTED_RE,
    (_match, prefix: string, _val: string, quote: string) =>
      `${prefix}${REDACTED}${quote}`,
  );

  out = out.replace(
    KV_UNQUOTED_RE,
    (_match, boundary: string, key: string, sep: string) =>
      `${boundary}${key}${sep}${REDACTED}`,
  );

  return out;
}

export function redactHeaders(
  headers: Record<string, string | string[] | undefined>,
): Record<string, string> {
  const result: Record<string, string> = {};

  for (const [key, rawValue] of Object.entries(headers)) {
    if (rawValue === undefined) {
      continue;
    }

    if (isSensitiveHeader(key)) {
      result[key] = REDACTED;
      continue;
    }

    const joined = Array.isArray(rawValue) ? rawValue.join(", ") : rawValue;
    result[key] = redactText(joined);
  }

  return result;
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, " "));
  } catch {
    return value;
  }
}

function redactDelimitedPairs(encoded: string): string {
  if (!encoded) {
    return encoded;
  }

  return encoded
    .split("&")
    .map((part) => {
      if (!part) {
        return part;
      }

      const eqIndex = part.indexOf("=");
      if (eqIndex === -1) {
        const decoded = safeDecodeURIComponent(part);
        return isSensitiveKey(decoded) ? `${part}=${REDACTED}` : redactText(part);
      }

      const rawKey = part.slice(0, eqIndex);
      const rawVal = part.slice(eqIndex + 1);
      const decodedKey = safeDecodeURIComponent(rawKey);

      if (isSensitiveKey(decodedKey)) {
        return `${rawKey}=${REDACTED}`;
      }

      const decodedVal = safeDecodeURIComponent(rawVal);
      const redactedVal = redactText(decodedVal);
      if (redactedVal === decodedVal) {
        return part;
      }

      const reEncoded = encodeURIComponent(redactedVal).replace(
        /%5BREDACTED%5D/gi,
        REDACTED,
      );
      return `${rawKey}=${reEncoded}`;
    })
    .join("&");
}

export function redactUrl(rawUrl: string): string {
  if (!rawUrl) {
    return rawUrl;
  }

  const hashIndex = rawUrl.indexOf("#");
  const withoutHash = hashIndex === -1 ? rawUrl : rawUrl.slice(0, hashIndex);
  const hashPart = hashIndex === -1 ? "" : rawUrl.slice(hashIndex);

  const queryIndex = withoutHash.indexOf("?");
  const basePart =
    queryIndex === -1 ? withoutHash : withoutHash.slice(0, queryIndex);
  const queryPart =
    queryIndex === -1 ? "" : withoutHash.slice(queryIndex + 1);

  const redactedBase = redactText(basePart);
  const redactedQuery = queryPart ? `?${redactDelimitedPairs(queryPart)}` : "";
  const redactedHash = hashPart ? `#${redactText(hashPart.slice(1))}` : "";

  return `${redactedBase}${redactedQuery}${redactedHash}`;
}

export function redactJsonValue(value: unknown): unknown {
  if (typeof value === "string") {
    return redactText(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactJsonValue(item));
  }

  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = isSensitiveKey(key) ? REDACTED : redactJsonValue(entry);
    }
    return out;
  }

  return value;
}

export function redactBody(
  rawBody: string,
  contentType?: string,
  maxLength = 2048,
): string {
  if (!rawBody) {
    return rawBody;
  }

  const wasOversized = rawBody.length > MAX_BODY_PARSE_BYTES;
  const working = wasOversized ? rawBody.slice(0, MAX_BODY_PARSE_BYTES) : rawBody;
  const ct = contentType?.toLowerCase() ?? "";
  const trimmed = working.trimStart();

  let redacted: string;
  if (ct.includes("json") || trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(working);
      redacted = JSON.stringify(redactJsonValue(parsed));
    } catch {
      redacted = redactText(working);
    }
  } else if (ct.includes("application/x-www-form-urlencoded")) {
    redacted = redactDelimitedPairs(working);
  } else {
    redacted = redactText(working);
  }

  if (redacted.length > maxLength) {
    return `${redacted.slice(0, maxLength)}${TRUNCATION_SUFFIX}`;
  }

  if (wasOversized) {
    return `${redacted}${TRUNCATION_SUFFIX}`;
  }

  return redacted;
}

function getHeaderValue(
  headers: Record<string, string> | undefined,
  name: string,
): string | undefined {
  if (!headers) {
    return undefined;
  }
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      return value;
    }
  }
  return undefined;
}

export function redactEvent<T extends XrayEvent>(event: T): T {
  switch (event.kind) {
    case "ui_action":
      return {
        ...event,
        route: redactUrl(event.route),
        ...(event.target !== undefined ? { target: redactText(event.target) } : {}),
        ...(event.label !== undefined ? { label: redactText(event.label) } : {}),
        ...(event.component !== undefined
          ? { component: redactText(event.component) }
          : {}),
        ...(event.componentFile !== undefined
          ? { componentFile: redactText(event.componentFile) }
          : {}),
      } as T;

    case "http": {
      const reqContentType = getHeaderValue(event.reqHeaders, "content-type");
      const resContentType = getHeaderValue(event.resHeaders, "content-type");
      return {
        ...event,
        url: redactUrl(event.url),
        ...(event.reqHeaders !== undefined
          ? { reqHeaders: redactHeaders(event.reqHeaders) }
          : {}),
        ...(event.resHeaders !== undefined
          ? { resHeaders: redactHeaders(event.resHeaders) }
          : {}),
        ...(event.reqBody !== undefined
          ? { reqBody: redactBody(event.reqBody, reqContentType) }
          : {}),
        ...(event.resBody !== undefined
          ? { resBody: redactBody(event.resBody, resContentType) }
          : {}),
        ...(event.error !== undefined ? { error: redactText(event.error) } : {}),
      } as T;
    }

    case "server_log":
      return {
        ...event,
        message: redactText(event.message),
        ...(event.frames !== undefined
          ? { frames: event.frames.map((frame) => redactText(frame)) }
          : {}),
        ...(event.raw !== undefined ? { raw: redactText(event.raw) } : {}),
      } as T;

    case "db_query":
      return {
        ...event,
        sql: redactText(event.sql),
        ...(event.paramTypes !== undefined
          ? { paramTypes: event.paramTypes.map((p) => redactText(p)) }
          : {}),
        ...(event.error !== undefined ? { error: redactText(event.error) } : {}),
        ...(event.errorCode !== undefined
          ? { errorCode: redactText(event.errorCode) }
          : {}),
        ...(event.model !== undefined ? { model: redactText(event.model) } : {}),
        ...(event.operation !== undefined
          ? { operation: redactText(event.operation) }
          : {}),
      } as T;

    case "console_error":
      return {
        ...event,
        ...(event.route !== undefined ? { route: redactUrl(event.route) } : {}),
        message: redactText(event.message),
        ...(event.stack !== undefined
          ? { stack: event.stack.map((frame) => redactText(frame)) }
          : {}),
      } as T;

    case "asset_error":
      return {
        ...event,
        url: redactUrl(event.url),
        ...(event.route !== undefined ? { route: redactUrl(event.route) } : {}),
      } as T;
  }
}
