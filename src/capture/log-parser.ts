import crypto from "node:crypto";
import type { ServerLogEvent } from "../types.js";
import { stripAnsi } from "./port-detect.js";

export interface LogParserOptions {
  onEvent?: (event: ServerLogEvent) => void;
  flushDelayMs?: number;
  maxBlockLines?: number;
  maxFrames?: number;
  maxRawChars?: number;
  captureWarnings?: boolean;
  captureInfoLogs?: boolean;
  now?: () => number;
}

export interface LogLineClassification {
  level: ServerLogEvent["level"];
  category: ServerLogEvent["category"];
  isErrorStart: boolean;
  isBenignNoise: boolean;
}

interface ActiveBlock {
  stream: "stdout" | "stderr";
  ts: number;
  level: ServerLogEvent["level"];
  category: ServerLogEvent["category"];
  message: string;
  lines: string[];
  frames: string[];
  isPythonTraceback: boolean;
  isCodeSnippetPrelude: boolean;
  inObjectDump: boolean;
  objectBraceDepth: number;
  sawStackFrame: boolean;
  truncatedLines: boolean;
}

interface PendingLine {
  text: string;
  ts: number;
}

interface StreamState {
  remainder: string;
  activeBlock: ActiveBlock | null;
  pendingLine: PendingLine | null;
  timer: NodeJS.Timeout | null;
}

const DEFAULT_FLUSH_DELAY_MS = 50;
const DEFAULT_MAX_BLOCK_LINES = 50;
const DEFAULT_MAX_FRAMES = 20;
const DEFAULT_MAX_RAW_CHARS = 4096;

const SQL_PHRASE_RE =
  /\b(?:column\s+"[^"]+"\s+does not exist|relation\s+"[^"]+"\s+does not exist|table\s+"[^"]+"\s+does not exist|syntax error at or near|violates (?:unique|foreign key|not-null|check) constraint|duplicate key value|null value in column|invalid input syntax for type|permission denied for|deadlock detected|SQLSTATE)\b/i;

const SQL_ERROR_TYPE_RE =
  /\b(?:PostgresError|DatabaseError|QueryFailedError|PrismaClient(?:KnownRequest|UnknownRequest|Validation|Initialization|RustPanic)Error|SequelizeDatabaseError|DrizzleError|TypeORMError|SqliteError|SQLITE_(?:ERROR|CONSTRAINT|BUSY|CORRUPT|MISMATCH|READONLY)|ER_(?:NO_SUCH_TABLE|DUP_ENTRY|BAD_FIELD_ERROR|PARSE_ERROR|ACCESS_DENIED_ERROR)|MongoServerError)\b/;

const PRISMA_CODE_RE = /\bP2\d{3}\b/;
const PRISMA_CONTEXT_RE = /\b(?:prisma|sql|postgres|sqlite|mysql|database|query|constraint|foreign key|unique|table|column)\b/i;

const STACK_FRAME_JS_RE = /^\s+at\s+\S/;
const STACK_FRAME_PY_RE = /^\s+File\s+"[^"]+",\s+line\s+\d+/;
const STACK_FRAME_GO_RE = /^\s+[^\s:]+\.go:\d+(?:\s+\+0x[0-9a-f]+)?$/;

const BENIGN_NOISE_RES: RegExp[] = [
  /^Debugger listening on\b/,
  /^For help, see:\s*https:\/\/nodejs\.org\//,
  /^Debugger attached\b/,
  /^Waiting for the debugger\b/,
  /^\(Use `node --trace-warnings/,
  /^npm notice\b/,
];

const WARNING_RES: RegExp[] = [
  /^\(node:\d+\)\s+(?:ExperimentalWarning|DeprecationWarning|MaxListenersExceededWarning|\[DEP\d+\])/,
  /^npm (?:WARN|warn)\b/,
  /^\s*(?:\[?warn(?:ing)?\]?[:\s])/i,
];

const ERROR_TYPE_RE =
  /\b(?:[A-Z][a-zA-Z0-9]*Error|Exception|UnhandledPromiseRejection|AssertionError|AggregateError)\b[:\s]/;
const PYTHON_TRACEBACK_RE = /^Traceback \(most recent call last\):/;
const GO_PANIC_RE = /^panic:\s+/;
const ERROR_PREFIX_RE =
  /^\s*(?:ERROR|FATAL|CRITICAL|PANIC|FAIL|⨯|✖|\[(?:error|fatal)\])(?:\s|:|$)/i;
const ERRNO_CODE_RE =
  /\b(?:EADDRINUSE|ECONNREFUSED|ECONNRESET|ENOENT|EACCES|EPERM|ETIMEDOUT|ENOTFOUND|ERR_[A-Z0-9_]+)\b/;
const UNHANDLED_RE = /\bunhandled (?:promise )?rejection\b|\buncaught exception\b/i;

const CAUSED_BY_RE = /^\s*(?:Caused by:|\[cause\]:)/i;
const SQL_CONTINUATION_RE =
  /^\s*(?:DETAIL|HINT|WHERE|CONTEXT|LINE\s+\d+|STATEMENT|QUERY|SQL|CODE|PARAMETERS|POSITION):/i;
const CODE_FRAME_RE = /^\s*>?\s*\d+\s*\|/;
const CARET_LINE_RE = /^\s*\^+\s*$/;
const NODE_LOC_PRELUDE_RE = /^[^\s].+:\d+(?::\d+)?$/;
const INDENTED_KEY_VALUE_RE = /^\s+[a-zA-Z_][a-zA-Z0-9_]*\s*:/;
const PY_ERROR_FINAL_RE = /^[A-Za-z_][A-Za-z0-9_.]*(?:Error|Exception|Exit|Interrupt|Warning)?(?::.*)?$/;

function makeServerEventId(): string {
  return `srv-${crypto.randomUUID().slice(0, 8)}`;
}

export function isSqlErrorText(text: string): boolean {
  const clean = stripAnsi(text);
  if (SQL_ERROR_TYPE_RE.test(clean)) {
    return true;
  }
  if (SQL_PHRASE_RE.test(clean)) {
    return true;
  }
  if (PRISMA_CODE_RE.test(clean) && PRISMA_CONTEXT_RE.test(clean)) {
    return true;
  }
  return false;
}

export function isStackFrameLine(line: string): boolean {
  const clean = stripAnsi(line);
  return (
    STACK_FRAME_JS_RE.test(clean) ||
    STACK_FRAME_PY_RE.test(clean) ||
    STACK_FRAME_GO_RE.test(clean)
  );
}

export function classifyLogLine(
  line: string,
  stream: "stdout" | "stderr",
): LogLineClassification {
  const clean = stripAnsi(line);
  const trimmed = clean.trim();

  if (trimmed.length === 0) {
    return {
      level: "info",
      category: "log",
      isErrorStart: false,
      isBenignNoise: true,
    };
  }

  for (const re of BENIGN_NOISE_RES) {
    if (re.test(trimmed)) {
      return {
        level: "info",
        category: "log",
        isErrorStart: false,
        isBenignNoise: true,
      };
    }
  }

  for (const re of WARNING_RES) {
    if (re.test(clean)) {
      return {
        level: "warn",
        category: "log",
        isErrorStart: false,
        isBenignNoise: false,
      };
    }
  }

  if (isSqlErrorText(clean)) {
    return {
      level: "error",
      category: "sql_error",
      isErrorStart: true,
      isBenignNoise: false,
    };
  }

  if (
    PYTHON_TRACEBACK_RE.test(trimmed) ||
    GO_PANIC_RE.test(trimmed) ||
    ERROR_TYPE_RE.test(clean) ||
    ERROR_PREFIX_RE.test(clean) ||
    ERRNO_CODE_RE.test(clean) ||
    UNHANDLED_RE.test(clean)
  ) {
    return {
      level: "error",
      category: "error_line",
      isErrorStart: true,
      isBenignNoise: false,
    };
  }

  if (stream === "stderr") {
    return {
      level: "error",
      category: "error_line",
      isErrorStart: true,
      isBenignNoise: false,
    };
  }

  return {
    level: "info",
    category: "log",
    isErrorStart: false,
    isBenignNoise: false,
  };
}

function createEmptyStreamState(): StreamState {
  return {
    remainder: "",
    activeBlock: null,
    pendingLine: null,
    timer: null,
  };
}

function countBraceDelta(line: string): number {
  let delta = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "{") {
      delta += 1;
    } else if (ch === "}") {
      delta -= 1;
    }
  }
  return delta;
}

function isErrorMessageHeaderLine(line: string): boolean {
  const trimmed = line.trim();
  return (
    ERROR_TYPE_RE.test(trimmed) ||
    ERROR_PREFIX_RE.test(trimmed) ||
    isSqlErrorText(trimmed)
  );
}

export class LogParser {
  private readonly onEvent?: (event: ServerLogEvent) => void;
  private readonly flushDelayMs: number;
  private readonly maxBlockLines: number;
  private readonly maxFrames: number;
  private readonly maxRawChars: number;
  private readonly captureWarnings: boolean;
  private readonly captureInfoLogs: boolean;
  private readonly now: () => number;

  private readonly states: Record<"stdout" | "stderr", StreamState> = {
    stdout: createEmptyStreamState(),
    stderr: createEmptyStreamState(),
  };

  constructor(options: LogParserOptions = {}) {
    this.onEvent = options.onEvent;
    this.flushDelayMs = options.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS;
    this.maxBlockLines = options.maxBlockLines ?? DEFAULT_MAX_BLOCK_LINES;
    this.maxFrames = options.maxFrames ?? DEFAULT_MAX_FRAMES;
    this.maxRawChars = options.maxRawChars ?? DEFAULT_MAX_RAW_CHARS;
    this.captureWarnings = options.captureWarnings ?? false;
    this.captureInfoLogs = options.captureInfoLogs ?? false;
    this.now = options.now ?? (() => Date.now());
  }

  push(stream: "stdout" | "stderr", chunk: string | Buffer): ServerLogEvent[] {
    const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    const state = this.states[stream];
    state.remainder += text;

    const lines = state.remainder.split(/\r?\n/);
    state.remainder = lines.pop() ?? "";

    const emitted: ServerLogEvent[] = [];
    for (const line of lines) {
      this.processLine(stream, line, emitted);
    }
    return emitted;
  }

  flush(): ServerLogEvent[] {
    const emitted: ServerLogEvent[] = [];
    for (const stream of ["stdout", "stderr"] as const) {
      const state = this.states[stream];
      this.clearTimer(state);

      if (state.remainder.length > 0) {
        const tail = state.remainder;
        state.remainder = "";
        this.processLine(stream, tail, emitted);
      }

      this.clearTimer(state);
      this.closeActiveBlock(state, emitted);
      state.pendingLine = null;
    }
    return emitted;
  }

  dispose(): void {
    for (const stream of ["stdout", "stderr"] as const) {
      const state = this.states[stream];
      this.clearTimer(state);
      state.remainder = "";
      state.activeBlock = null;
      state.pendingLine = null;
    }
  }

  private clearTimer(state: StreamState): void {
    if (state.timer !== null) {
      clearTimeout(state.timer);
      state.timer = null;
    }
  }

  private scheduleFlush(state: StreamState): void {
    this.clearTimer(state);
    if (this.flushDelayMs <= 0) {
      return;
    }
    const timer = setTimeout(() => {
      state.timer = null;
      const emitted: ServerLogEvent[] = [];
      this.closeActiveBlock(state, emitted);
    }, this.flushDelayMs);
    timer.unref();
    state.timer = timer;
  }

  private appendBlockLine(block: ActiveBlock, line: string): void {
    if (block.lines.length < this.maxBlockLines) {
      block.lines.push(line);
    } else {
      block.truncatedLines = true;
    }
  }

  private appendFrame(block: ActiveBlock, line: string): void {
    block.sawStackFrame = true;
    if (block.frames.length < this.maxFrames) {
      block.frames.push(line.trim());
    }
    // Preserve sql_error category when SQL errors also carry stack frames.
    if (block.category === "error_line") {
      block.category = "stack_trace";
    }
  }

  private shouldEmit(block: ActiveBlock): boolean {
    if (block.level === "error") {
      return true;
    }
    if (block.level === "warn") {
      return this.captureWarnings;
    }
    return this.captureInfoLogs;
  }

  private closeActiveBlock(state: StreamState, emitted: ServerLogEvent[]): void {
    const block = state.activeBlock;
    if (block === null) {
      return;
    }
    state.activeBlock = null;
    this.clearTimer(state);

    if (!this.shouldEmit(block)) {
      return;
    }

    let raw = block.lines.join("\n");
    const suffix = "\n... [truncated]";
    if (block.truncatedLines || raw.length > this.maxRawChars) {
      if (raw.length > this.maxRawChars) {
        const keep = Math.max(0, this.maxRawChars - suffix.length);
        raw = `${raw.slice(0, keep)}${suffix}`;
      } else {
        raw = `${raw}${suffix}`;
      }
    }

    const event: ServerLogEvent = {
      id: makeServerEventId(),
      kind: "server_log",
      ts: block.ts,
      stream: block.stream,
      level: block.level,
      category: block.category,
      message: block.message.trim(),
      ...(block.frames.length > 0 ? { frames: block.frames } : {}),
      raw,
    };

    emitted.push(event);
    this.onEvent?.(event);
  }

  private emitImmediate(
    stream: "stdout" | "stderr",
    ts: number,
    level: ServerLogEvent["level"],
    category: ServerLogEvent["category"],
    cleanLine: string,
    emitted: ServerLogEvent[],
  ): void {
    if (level === "warn" && !this.captureWarnings) {
      return;
    }
    if (level === "info" && !this.captureInfoLogs) {
      return;
    }

    const raw =
      cleanLine.length > this.maxRawChars
        ? `${cleanLine.slice(0, Math.max(0, this.maxRawChars - 16))}\n... [truncated]`
        : cleanLine;

    const event: ServerLogEvent = {
      id: makeServerEventId(),
      kind: "server_log",
      ts,
      stream,
      level,
      category,
      message: cleanLine.trim(),
      raw,
    };

    emitted.push(event);
    this.onEvent?.(event);
  }

  private openBlock(
    state: StreamState,
    stream: "stdout" | "stderr",
    ts: number,
    level: ServerLogEvent["level"],
    category: ServerLogEvent["category"],
    line: string,
    extra: Partial<
      Pick<ActiveBlock, "isPythonTraceback" | "isCodeSnippetPrelude">
    > = {},
  ): ActiveBlock {
    const block: ActiveBlock = {
      stream,
      ts,
      level,
      category,
      message: line.trim(),
      lines: [line],
      frames: [],
      isPythonTraceback: extra.isPythonTraceback ?? false,
      isCodeSnippetPrelude: extra.isCodeSnippetPrelude ?? false,
      inObjectDump: false,
      objectBraceDepth: 0,
      sawStackFrame: false,
      truncatedLines: false,
    };
    state.activeBlock = block;
    this.scheduleFlush(state);
    return block;
  }

  private tryAttachToActiveBlock(
    state: StreamState,
    block: ActiveBlock,
    clean: string,
    emitted: ServerLogEvent[],
  ): boolean {
    const trimmed = clean.trim();

    if (block.inObjectDump) {
      this.appendBlockLine(block, clean);
      block.objectBraceDepth += countBraceDelta(clean);
      if (trimmed.length > 0 && isSqlErrorText(clean)) {
        block.category = "sql_error";
      }
      if (block.objectBraceDepth <= 0) {
        block.inObjectDump = false;
        block.objectBraceDepth = 0;
      }
      this.scheduleFlush(state);
      return true;
    }

    if (block.isPythonTraceback) {
      if (trimmed.length === 0) {
        this.appendBlockLine(block, clean);
        this.scheduleFlush(state);
        return true;
      }

      if (isStackFrameLine(clean)) {
        this.appendBlockLine(block, clean);
        this.appendFrame(block, clean);
        this.scheduleFlush(state);
        return true;
      }

      if (/^\s+/.test(clean)) {
        this.appendBlockLine(block, clean);
        if (isSqlErrorText(clean)) {
          block.category = "sql_error";
        }
        this.scheduleFlush(state);
        return true;
      }

      // Final unindented line closes a Python traceback with the exception message.
      this.appendBlockLine(block, clean);
      if (PY_ERROR_FINAL_RE.test(trimmed) || isErrorMessageHeaderLine(trimmed)) {
        block.message = trimmed;
        if (isSqlErrorText(clean)) {
          block.category = "sql_error";
        }
        this.closeActiveBlock(state, emitted);
        return true;
      }

      this.closeActiveBlock(state, emitted);
      return false;
    }

    if (block.isCodeSnippetPrelude) {
      if (
        trimmed.length === 0 ||
        CARET_LINE_RE.test(clean) ||
        CODE_FRAME_RE.test(clean)
      ) {
        this.appendBlockLine(block, clean);
        this.scheduleFlush(state);
        return true;
      }

      if (isErrorMessageHeaderLine(clean)) {
        this.appendBlockLine(block, clean);
        block.message = trimmed;
        block.isCodeSnippetPrelude = false;
        if (isSqlErrorText(clean)) {
          block.category = "sql_error";
        }
        this.scheduleFlush(state);
        return true;
      }

      if (block.lines.length <= 4 && !isStackFrameLine(clean)) {
        // Source line preceding the caret in Node's uncaught exception printout.
        this.appendBlockLine(block, clean);
        this.scheduleFlush(state);
        return true;
      }

      block.isCodeSnippetPrelude = false;
      if (isStackFrameLine(clean)) {
        this.appendBlockLine(block, clean);
        this.appendFrame(block, clean);
        this.scheduleFlush(state);
        return true;
      }

      this.closeActiveBlock(state, emitted);
      return false;
    }

    if (trimmed.length === 0) {
      this.closeActiveBlock(state, emitted);
      return true;
    }

    if (isStackFrameLine(clean)) {
      this.appendBlockLine(block, clean);
      this.appendFrame(block, clean);
      this.scheduleFlush(state);
      return true;
    }

    if (CAUSED_BY_RE.test(clean)) {
      this.appendBlockLine(block, clean);
      if (isSqlErrorText(clean)) {
        block.category = "sql_error";
      }
      this.scheduleFlush(state);
      return true;
    }

    if (SQL_CONTINUATION_RE.test(clean)) {
      this.appendBlockLine(block, clean);
      block.category = "sql_error";
      this.scheduleFlush(state);
      return true;
    }

    if (CODE_FRAME_RE.test(clean) || CARET_LINE_RE.test(clean)) {
      this.appendBlockLine(block, clean);
      this.scheduleFlush(state);
      return true;
    }

    if (block.sawStackFrame && trimmed === "{") {
      this.appendBlockLine(block, clean);
      block.inObjectDump = true;
      block.objectBraceDepth = 1;
      this.scheduleFlush(state);
      return true;
    }

    if (block.sawStackFrame && INDENTED_KEY_VALUE_RE.test(clean)) {
      this.appendBlockLine(block, clean);
      if (isSqlErrorText(clean)) {
        block.category = "sql_error";
      }
      this.scheduleFlush(state);
      return true;
    }

    if (trimmed === "}" && block.sawStackFrame) {
      this.appendBlockLine(block, clean);
      this.scheduleFlush(state);
      return true;
    }

    // Check if an indented "at ..." opener wrapped directly into a closing brace dump.
    if (block.lines[block.lines.length - 1]?.trim().endsWith("{") && /^\s+/.test(clean)) {
      this.appendBlockLine(block, clean);
      block.inObjectDump = true;
      block.objectBraceDepth = Math.max(1, countBraceDelta(block.lines[block.lines.length - 2] ?? "{") + countBraceDelta(clean));
      if (block.objectBraceDepth <= 0) {
        block.inObjectDump = false;
        block.objectBraceDepth = 0;
      }
      this.scheduleFlush(state);
      return true;
    }

    // Unrelated line ends the active block; caller will re-process it.
    this.closeActiveBlock(state, emitted);
    return false;
  }

  private processLine(
    stream: "stdout" | "stderr",
    rawLine: string,
    emitted: ServerLogEvent[],
  ): void {
    const clean = stripAnsi(rawLine);
    const trimmed = clean.trim();
    const state = this.states[stream];
    const ts = this.now();

    if (state.activeBlock !== null) {
      const consumed = this.tryAttachToActiveBlock(
        state,
        state.activeBlock,
        clean,
        emitted,
      );
      if (consumed) {
        state.pendingLine = null;
        return;
      }
    }

    if (trimmed.length === 0) {
      state.pendingLine = null;
      return;
    }

    // If a stack frame arrives directly after a buffered non-error line, pair them as one stack trace.
    if (isStackFrameLine(clean)) {
      const header = state.pendingLine;
      state.pendingLine = null;
      const block = this.openBlock(
        state,
        stream,
        header?.ts ?? ts,
        "error",
        header && isSqlErrorText(header.text) ? "sql_error" : "stack_trace",
        header?.text ?? trimmed,
      );
      this.appendBlockLine(block, clean);
      this.appendFrame(block, clean);
      this.scheduleFlush(state);
      return;
    }

    // Node uncaught-exception snippets start with `file.ts:47` followed by source line and `^`.
    if (
      stream === "stderr" &&
      NODE_LOC_PRELUDE_RE.test(trimmed) &&
      !ERROR_TYPE_RE.test(trimmed) &&
      !ERROR_PREFIX_RE.test(trimmed) &&
      !isSqlErrorText(trimmed) &&
      !/^https?:\/\//i.test(trimmed)
    ) {
      state.pendingLine = null;
      this.openBlock(state, stream, ts, "error", "error_line", clean, {
        isCodeSnippetPrelude: true,
      });
      return;
    }

    const classification = classifyLogLine(clean, stream);
    if (classification.isBenignNoise) {
      state.pendingLine = null;
      return;
    }

    if (classification.isErrorStart) {
      state.pendingLine = null;
      this.openBlock(
        state,
        stream,
        ts,
        classification.level,
        classification.category,
        clean,
        {
          isPythonTraceback: PYTHON_TRACEBACK_RE.test(trimmed),
        },
      );
      return;
    }

    if (classification.level === "warn") {
      state.pendingLine = null;
      this.emitImmediate(stream, ts, "warn", "log", clean, emitted);
      return;
    }

    // Buffer the latest stdout info line so a following stack frame can reuse it as the error header.
    state.pendingLine = { text: clean, ts };
    if (this.captureInfoLogs) {
      this.emitImmediate(stream, ts, "info", "log", clean, emitted);
    }
  }
}

export function parseLogChunk(
  stream: "stdout" | "stderr",
  text: string,
  options: Omit<LogParserOptions, "onEvent"> = {},
): ServerLogEvent[] {
  const parser = new LogParser({ ...options, flushDelayMs: 0 });
  const events = parser.push(stream, text);
  events.push(...parser.flush());
  parser.dispose();
  return events;
}
