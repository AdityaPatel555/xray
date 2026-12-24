export interface DetectedPort {
  url: string;
  protocol: "http" | "https";
  host: string;
  port: number;
  rawLine: string;
}

export interface PortDetectOptions {
  excludePorts?: number[];
}

// Match CSI and OSC ANSI escape sequences so split styling codes (e.g. Vite) do not break URL parsing.
const ANSI_CSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const ANSI_OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

const ERROR_LINE_RE =
  /\b(?:EADDRINUSE|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EACCES)\b/i;
const ERROR_PREFIX_RE = /^(?:error|fatal|panic)\s*:/i;
const NON_HTTP_SCHEME_RE =
  /\b(?:postgres(?:ql)?|mysql|redis|mongodb|wss?|amqp):\/\/\S+/gi;

const EXPLICIT_URL_RE =
  /(https?):\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]|::1|::):(\d{1,5})(?=[/\s,)\]"']|$)/gi;

const READY_KEYWORD_RE =
  /\b(?:listen(?:ing)?|ready|running|started|serving|bound|server|local|available|port)\b/i;

const HOST_PORT_RE =
  /(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]):(\d{1,5})(?=[/\s,)\]"']|$)/gi;

const BARE_PORT_RE = /(?:\bport\s*[:=]?\s*|\bon\s+:)(\d{2,5})\b/gi;

const COMPLETE_URL_IN_PARTIAL_RE =
  /(https?):\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]|::1|::):(\d{1,5})[/\s,)\]"']/i;

export function stripAnsi(input: string): string {
  return input.replace(ANSI_OSC_RE, "").replace(ANSI_CSI_RE, "");
}

function normalizeHost(rawHost: string): string {
  const lower = rawHost.toLowerCase();
  if (lower === "0.0.0.0" || lower === "[::]" || lower === "::") {
    return "127.0.0.1";
  }
  if (lower === "::1") {
    return "[::1]";
  }
  if (lower === "localhost" || lower === "127.0.0.1" || lower === "[::1]") {
    return lower;
  }
  return "127.0.0.1";
}

function parseValidPort(rawPort: string, excluded: Set<number>): number | null {
  const port = Number.parseInt(rawPort, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }
  if (excluded.has(port)) {
    return null;
  }
  return port;
}

function buildDetected(
  protocol: "http" | "https",
  rawHost: string,
  port: number,
  rawLine: string,
): DetectedPort {
  const host = normalizeHost(rawHost);
  return {
    url: `${protocol}://${host}:${port}`,
    protocol,
    host,
    port,
    rawLine,
  };
}

export function detectPortFromLine(
  line: string,
  options?: PortDetectOptions,
): DetectedPort | null {
  const clean = stripAnsi(line).trim();
  if (clean.length === 0) {
    return null;
  }
  if (ERROR_LINE_RE.test(clean) || ERROR_PREFIX_RE.test(clean)) {
    return null;
  }

  // Strip non-HTTP connection strings before scanning so DB/WS ports never match.
  const scrubbed = clean.replace(NON_HTTP_SCHEME_RE, " ");
  const excluded = new Set(options?.excludePorts ?? []);

  EXPLICIT_URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = EXPLICIT_URL_RE.exec(scrubbed)) !== null) {
    const rawProto = match[1]?.toLowerCase();
    const rawHost = match[2];
    const rawPort = match[3];
    if (!rawProto || !rawHost || !rawPort) {
      continue;
    }
    const port = parseValidPort(rawPort, excluded);
    if (port === null) {
      continue;
    }
    const protocol: "http" | "https" = rawProto === "https" ? "https" : "http";
    return buildDetected(protocol, rawHost, port, clean);
  }

  if (!READY_KEYWORD_RE.test(scrubbed)) {
    return null;
  }

  HOST_PORT_RE.lastIndex = 0;
  while ((match = HOST_PORT_RE.exec(scrubbed)) !== null) {
    const rawHost = match[1];
    const rawPort = match[2];
    if (!rawHost || !rawPort) {
      continue;
    }
    const port = parseValidPort(rawPort, excluded);
    if (port === null) {
      continue;
    }
    return buildDetected("http", rawHost, port, clean);
  }

  BARE_PORT_RE.lastIndex = 0;
  while ((match = BARE_PORT_RE.exec(scrubbed)) !== null) {
    const rawPort = match[1];
    if (!rawPort) {
      continue;
    }
    const port = parseValidPort(rawPort, excluded);
    if (port === null) {
      continue;
    }
    return buildDetected("http", "127.0.0.1", port, clean);
  }

  return null;
}

export class PortDetector {
  private _detected: DetectedPort | null = null;
  private remainder = "";
  private readonly options: PortDetectOptions;

  constructor(options: PortDetectOptions = {}) {
    this.options = options;
  }

  get detected(): DetectedPort | null {
    return this._detected;
  }

  push(chunk: string | Buffer): DetectedPort | null {
    if (this._detected !== null) {
      return null;
    }

    const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    this.remainder += text;

    const lines = this.remainder.split(/\r?\n/);
    this.remainder = lines.pop() ?? "";

    for (const line of lines) {
      const found = detectPortFromLine(line, this.options);
      if (found !== null) {
        this._detected = found;
        this.remainder = "";
        return found;
      }
    }

    // Only inspect an incomplete line when a full URL is already closed by a non-digit delimiter.
    const cleanPartial = stripAnsi(this.remainder);
    if (!/\d$/.test(cleanPartial) && COMPLETE_URL_IN_PARTIAL_RE.test(cleanPartial)) {
      const found = detectPortFromLine(cleanPartial, this.options);
      if (found !== null) {
        this._detected = found;
        this.remainder = "";
        return found;
      }
    }

    return null;
  }

  flush(): DetectedPort | null {
    if (this._detected !== null || this.remainder.length === 0) {
      return null;
    }

    const pending = this.remainder;
    this.remainder = "";

    const found = detectPortFromLine(pending, this.options);
    if (found !== null) {
      this._detected = found;
      return found;
    }
    return null;
  }

  reset(): void {
    this._detected = null;
    this.remainder = "";
  }
}
