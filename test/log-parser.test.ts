import { describe, expect, it, vi } from "vitest";
import {
  LogParser,
  classifyLogLine,
  isSqlErrorText,
  isStackFrameLine,
  parseLogChunk,
} from "../src/capture/log-parser.js";

describe("log-parser", () => {
  it("detects SQL errors and stack frames accurately", () => {
    expect(
      isSqlErrorText('ERROR: column "stripe_customer_id" does not exist'),
    ).toBe(true);
    expect(
      isSqlErrorText("PrismaClientKnownRequestError: Unique constraint failed (P2002)"),
    ).toBe(true);
    expect(isSqlErrorText("SqliteError: SQLITE_CONSTRAINT_UNIQUE")).toBe(true);
    expect(isSqlErrorText("Server started successfully")).toBe(false);

    expect(isStackFrameLine("    at createCheckout (src/api/pay.ts:47:19)")).toBe(true);
    expect(isStackFrameLine('  File "app/pay.py", line 42, in charge')).toBe(true);
    expect(isStackFrameLine("plain log message")).toBe(false);
  });

  it("groups Node multi-line stack traces and preserves first-line timestamp", () => {
    let clock = 1000;
    const parser = new LogParser({ flushDelayMs: 0, now: () => (clock += 100) });

    const out = parser.push(
      "stderr",
      [
        "TypeError: Cannot read properties of undefined (reading 'url')",
        "    at createCheckout (src/api/pay.ts:47:19)",
        "    at handlePost (src/server.ts:88:11)",
        "",
        "",
      ].join("\n"),
    );

    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      stream: "stderr",
      level: "error",
      category: "stack_trace",
      ts: 1100,
      message: "TypeError: Cannot read properties of undefined (reading 'url')",
      frames: [
        "at createCheckout (src/api/pay.ts:47:19)",
        "at handlePost (src/server.ts:88:11)",
      ],
    });
    parser.dispose();
  });

  it("keeps sql_error category when Postgres ERROR has DETAIL, stack frames, and pg object dump", () => {
    const events = parseLogChunk(
      "stderr",
      [
        'ERROR: column "stripe_customer_id" does not exist',
        'DETAIL: Column "stripe_customer_id" does not exist on table "users".',
        "    at Parser.parseErrorMessage (node_modules/pg-protocol/parser.js:368:69)",
        "    at createCheckout (src/api/pay.ts:47:19)",
        "  {",
        "    severity: 'ERROR',",
        "    code: '42703'",
        "  }",
      ].join("\n"),
    );

    expect(events).toHaveLength(1);
    expect(events[0]?.category).toBe("sql_error");
    expect(events[0]?.frames).toEqual([
      "at Parser.parseErrorMessage (node_modules/pg-protocol/parser.js:368:69)",
      "at createCheckout (src/api/pay.ts:47:19)",
    ]);
    expect(events[0]?.raw).toContain("code: '42703'");
  });

  it("parses Python tracebacks into one block using the final exception message", () => {
    const events = parseLogChunk(
      "stderr",
      [
        "Traceback (most recent call last):",
        '  File "app/pay.py", line 42, in charge',
        "    cur.execute(sql)",
        'psycopg2.errors.UndefinedColumn: column "stripe_customer_id" does not exist',
      ].join("\n"),
    );

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      category: "sql_error",
      message:
        'psycopg2.errors.UndefinedColumn: column "stripe_customer_id" does not exist',
      frames: ['File "app/pay.py", line 42, in charge'],
    });
  });

  it("captures plain stderr console.error and ignores benign noise and stdout info logs", () => {
    expect(
      classifyLogLine("Debugger listening on ws://127.0.0.1:9229/abc", "stderr"),
    ).toMatchObject({ isBenignNoise: true });
    expect(
      classifyLogLine("(node:1234) ExperimentalWarning: foo", "stderr"),
    ).toMatchObject({ level: "warn", isErrorStart: false });

    const events = parseLogChunk(
      "stderr",
      [
        "Debugger listening on ws://127.0.0.1:9229/abc",
        "For help, see: https://nodejs.org/en/docs/inspector",
        "npm notice New major version available",
        "Failed to charge card for user",
      ].join("\n"),
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.message).toBe("Failed to charge card for user");
    expect(events[0]?.category).toBe("error_line");

    const stdoutEvents = parseLogChunk(
      "stdout",
      ["Server listening on http://localhost:3000", "GET / 200 12ms"].join("\n"),
    );
    expect(stdoutEvents).toHaveLength(0);
  });

  it("handles chunk splits across lines and quiet-window auto-flush timer", () => {
    vi.useFakeTimers();
    try {
      const received: unknown[] = [];
      const parser = new LogParser({
        flushDelayMs: 50,
        onEvent: (event) => received.push(event),
      });

      parser.push("stderr", "Error: boom ");
      parser.push("stderr", "in handler\n    at pay (src/pay.ts:12:3)");
      expect(received).toHaveLength(0);

      // Flush remaining line via chunk newline.
      parser.push("stderr", "\n");
      expect(received).toHaveLength(0);

      vi.advanceTimersByTime(60);
      expect(received).toHaveLength(1);
      parser.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
