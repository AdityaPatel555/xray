import fs from "node:fs";
import path from "node:path";
import type { XrayEvent } from "../types.js";
import { redactEvent } from "./redact.js";

export const DEFAULT_MAX_EVENTS = 2000;
export const DEFAULT_MAX_ACTIONS = 200;

export interface RingBufferOptions {
  dir?: string;
  filePath?: string;
  maxEvents?: number;
  maxActions?: number;
}

export type RingBufferChange =
  | { type: "append"; events: XrayEvent[] }
  | { type: "clear" };

export type RingBufferListener = (change: RingBufferChange) => void;

export interface RingBufferStats {
  eventCount: number;
  actionCount: number;
  fileBytes: number;
}

export function getStorePath(cwd = process.cwd()): string {
  return path.join(cwd, ".xray", "events.ndjson");
}

function isErrno(err: unknown, code: string): boolean {
  return (
    err !== null &&
    typeof err === "object" &&
    "code" in err &&
    (err as { code?: unknown }).code === code
  );
}

function isRetryableRenameError(err: unknown): boolean {
  return isErrno(err, "EPERM") || isErrno(err, "EBUSY");
}

function sleepSync(ms: number): void {
  const sab = new SharedArrayBuffer(4);
  const view = new Int32Array(sab);
  Atomics.wait(view, 0, 0, ms);
}

function countDistinctActions(events: XrayEvent[]): number {
  const seen = new Set<string>();
  for (const event of events) {
    if (event.actionId !== undefined) {
      seen.add(event.actionId);
    }
  }
  return seen.size;
}

function enforceBounds(
  events: XrayEvent[],
  maxEvents: number,
  maxActions: number,
): XrayEvent[] {
  let bounded = events;

  if (maxActions >= 0) {
    // Track latest appearance index per actionId to retain the newest actions.
    const latestIndex = new Map<string, number>();
    for (let i = 0; i < bounded.length; i += 1) {
      const actionId = bounded[i]?.actionId;
      if (actionId !== undefined) {
        latestIndex.set(actionId, i);
      }
    }

    if (latestIndex.size > maxActions) {
      const newestActionIds = new Set(
        Array.from(latestIndex.entries())
          .sort((a, b) => a[1] - b[1])
          .slice(latestIndex.size - maxActions)
          .map(([actionId]) => actionId),
      );

      bounded = bounded.filter(
        (event) =>
          event.actionId === undefined || newestActionIds.has(event.actionId),
      );
    }
  }

  if (bounded.length > maxEvents) {
    bounded = bounded.slice(bounded.length - maxEvents);
  }

  return bounded;
}

export class RingBuffer {
  readonly filePath: string;
  readonly maxEvents: number;
  readonly maxActions: number;

  private lineCount: number | null = null;
  private knownActionIds: Set<string> | null = null;
  private readonly listeners = new Set<RingBufferListener>();

  constructor(options: RingBufferOptions = {}) {
    if (options.filePath !== undefined) {
      this.filePath = path.resolve(options.filePath);
    } else if (options.dir !== undefined) {
      this.filePath = path.join(path.resolve(options.dir), "events.ndjson");
    } else {
      this.filePath = getStorePath();
    }

    this.maxEvents = options.maxEvents ?? DEFAULT_MAX_EVENTS;
    this.maxActions = options.maxActions ?? DEFAULT_MAX_ACTIONS;
  }

  subscribe(listener: RingBufferListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  append<T extends XrayEvent>(event: T): T {
    const redacted = redactEvent(event);
    this.ensureDir();
    this.syncCountersIfNeeded();

    fs.appendFileSync(this.filePath, `${JSON.stringify(redacted)}\n`, "utf8");
    this.lineCount = (this.lineCount ?? 0) + 1;
    if (redacted.actionId !== undefined) {
      this.knownActionIds?.add(redacted.actionId);
    }

    this.compactIfNeeded();
    this.notify({ type: "append", events: [redacted] });
    return redacted;
  }

  appendMany(events: XrayEvent[]): XrayEvent[] {
    if (events.length === 0) {
      return [];
    }

    const redacted = events.map((event) => redactEvent(event));
    this.ensureDir();
    this.syncCountersIfNeeded();

    const payload = `${redacted.map((event) => JSON.stringify(event)).join("\n")}\n`;
    fs.appendFileSync(this.filePath, payload, "utf8");
    this.lineCount = (this.lineCount ?? 0) + redacted.length;
    for (const event of redacted) {
      if (event.actionId !== undefined) {
        this.knownActionIds?.add(event.actionId);
      }
    }

    this.compactIfNeeded();
    this.notify({ type: "append", events: redacted });
    return redacted;
  }

  readAll(): XrayEvent[] {
    let raw: string;
    try {
      raw = fs.readFileSync(this.filePath, "utf8");
    } catch (err) {
      if (isErrno(err, "ENOENT")) {
        return [];
      }
      throw err;
    }

    const events: XrayEvent[] = [];
    const lines = raw.split(/\r?\n/);

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }

      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          parsed !== null &&
          typeof parsed === "object" &&
          "kind" in parsed &&
          "id" in parsed &&
          "ts" in parsed
        ) {
          events.push(parsed as XrayEvent);
        }
      } catch {
        // Skip malformed or partial trailing lines written concurrently.
      }
    }

    return events;
  }

  readSince(sinceTs: number): XrayEvent[] {
    return this.readAll().filter((event) => event.ts >= sinceTs);
  }

  compact(): void {
    const events = this.readAll();
    const bounded = enforceBounds(events, this.maxEvents, this.maxActions);
    this.ensureDir();

    const dir = path.dirname(this.filePath);
    const tmpName = `.events.${process.pid}.${Date.now()}.${Math.random()
      .toString(36)
      .slice(2, 8)}.tmp`;
    const tmpPath = path.join(dir, tmpName);
    const content =
      bounded.length > 0
        ? `${bounded.map((event) => JSON.stringify(event)).join("\n")}\n`
        : "";

    try {
      fs.writeFileSync(tmpPath, content, "utf8");
      this.replaceFile(tmpPath);
    } finally {
      try {
        fs.unlinkSync(tmpPath);
      } catch (err) {
        if (!isErrno(err, "ENOENT")) {
          // Ignore cleanup errors after successful copy fallback.
        }
      }
    }

    this.lineCount = bounded.length;
    this.knownActionIds = new Set(
      bounded
        .map((event) => event.actionId)
        .filter((actionId): actionId is string => actionId !== undefined),
    );
  }

  clear(): void {
    try {
      fs.unlinkSync(this.filePath);
    } catch (err) {
      if (!isErrno(err, "ENOENT")) {
        throw err;
      }
    }

    this.lineCount = 0;
    this.knownActionIds = new Set();
    this.notify({ type: "clear" });
  }

  private notify(change: RingBufferChange): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(change);
      } catch {
        // Isolate subscriber errors.
      }
    }
  }

  stats(): RingBufferStats {
    let fileBytes = 0;
    try {
      fileBytes = fs.statSync(this.filePath).size;
    } catch (err) {
      if (isErrno(err, "ENOENT")) {
        return { eventCount: 0, actionCount: 0, fileBytes: 0 };
      }
      throw err;
    }

    const events = this.readAll();
    return {
      eventCount: events.length,
      actionCount: countDistinctActions(events),
      fileBytes,
    };
  }

  private ensureDir(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
  }

  private syncCountersIfNeeded(): void {
    if (this.lineCount !== null && this.knownActionIds !== null) {
      return;
    }

    const events = this.readAll();
    this.lineCount = events.length;
    this.knownActionIds = new Set(
      events
        .map((event) => event.actionId)
        .filter((actionId): actionId is string => actionId !== undefined),
    );
  }

  private compactIfNeeded(): void {
    if (
      (this.lineCount ?? 0) > this.maxEvents ||
      (this.knownActionIds?.size ?? 0) > this.maxActions
    ) {
      this.compact();
    }
  }

  private replaceFile(tmpPath: string): void {
    const maxAttempts = 5;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        fs.renameSync(tmpPath, this.filePath);
        return;
      } catch (err) {
        if (!isRetryableRenameError(err)) {
          throw err;
        }
        if (attempt < maxAttempts - 1) {
          sleepSync(15);
        }
      }
    }

    // Fallback for Windows antivirus/indexer locks preventing atomic rename.
    fs.copyFileSync(tmpPath, this.filePath);
  }
}
