import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_CHARS,
  FULL_MAX_CHARS,
  formatCausalTrace,
  formatErrorGroups,
} from "../src/format/compact.js";
import {
  DEFAULT_REPRO_MAX_CHARS,
  formatReproPrompt,
} from "../src/format/repro.js";
import type { CausalTrace, ErrorGroup } from "../src/types.js";

function makeCheckoutTrace(now: number): CausalTrace {
  return {
    actionId: "a7",
    startedAt: now - 2100,
    action: {
      id: "ui-1",
      kind: "ui_action",
      ts: now - 2100,
      actionId: "a7",
      actionType: "click",
      route: "/checkout",
      target: "button#pay-btn",
      label: "Pay $49",
    },
    steps: [
      {
        order: 1,
        channel: "ui",
        ts: now - 2100,
        event: {
          id: "ui-1",
          kind: "ui_action",
          ts: now - 2100,
          actionId: "a7",
          actionType: "click",
          route: "/checkout",
          target: "button#pay-btn",
          label: "Pay $49",
        },
      },
      {
        order: 2,
        channel: "http",
        ts: now - 2080,
        event: {
          id: "http-1",
          kind: "http",
          ts: now - 1938,
          startTs: now - 2080,
          endTs: now - 1938,
          durationMs: 142,
          actionId: "a7",
          method: "POST",
          url: "/api/pay",
          status: 500,
          reqHeaders: { authorization: "[REDACTED]" },
          reqBody: '{"plan":"pro"}',
          resBody: '{"error":"Internal server error"}',
        },
      },
      {
        order: 3,
        channel: "server",
        ts: now - 2000,
        timeCorrelated: true,
        event: {
          id: "srv-1",
          kind: "server_log",
          ts: now - 2000,
          stream: "stderr",
          level: "error",
          category: "sql_error",
          message: 'ERROR: column "stripe_customer_id" does not exist',
          frames: [
            "at createCheckout (src/api/pay.ts:47:19)",
            "at handlePost (src/server.ts:88:11)",
          ],
        },
      },
      {
        order: 4,
        channel: "console",
        ts: now - 1900,
        event: {
          id: "ce-1",
          kind: "console_error",
          ts: now - 1900,
          source: "unhandledrejection",
          actionId: "a7",
          message: "TypeError: Cannot read properties of undefined (reading 'url')",
          stack: ["at onPayClick (src/app/checkout.tsx:62:31)"],
        },
      },
    ],
  };
}

describe("compact formatter", () => {
  it("formats a checkout causal trace compactly under 1500 chars with [time-correlated] marker", () => {
    const now = 1_000_000;
    const output = formatCausalTrace(makeCheckoutTrace(now), { now });

    expect(output.length).toBeLessThan(1500);
    expect(output).toContain('ACTION a7 (2.1s ago) | route: /checkout | button#pay-btn "Pay $49"');
    expect(output).toContain("1. [ui]");
    expect(output).toContain("2. [http]");
    expect(output).toContain("authorization: [REDACTED]");
    expect(output).toContain("[time-correlated]");
    expect(output).toContain("src/api/pay.ts:47:19");
    expect(output).toContain("src/app/checkout.tsx:62:31");
  });

  it("handles null traces and enforces maxLines and UTF-8 byte caps with truncation footer", () => {
    expect(formatCausalTrace(null)).toContain("No recorded actions found");

    const now = 1_000_000;
    const hugeSteps = Array.from({ length: 80 }, (_, idx) => ({
      order: idx + 1,
      channel: "server" as const,
      ts: now - idx,
      event: {
        id: `srv-${idx}`,
        kind: "server_log" as const,
        ts: now - idx,
        stream: "stderr" as const,
        level: "error" as const,
        category: "stack_trace" as const,
        message: `🔥 Multi-byte error ${idx}: ${"x".repeat(160)}`,
        frames: Array.from({ length: 10 }, (__, f) => `at fn${f} (src/file${f}.ts:${f}:1)`),
      },
    }));

    const hugeTrace: CausalTrace = {
      actionId: "a99",
      startedAt: now - 500,
      steps: hugeSteps,
    };

    const compact = formatCausalTrace(hugeTrace, { now, maxLines: 20 });
    expect(compact.split("\n").length).toBeLessThanOrEqual(20);
    expect(Buffer.byteLength(compact, "utf8")).toBeLessThanOrEqual(DEFAULT_MAX_CHARS);
    expect(compact).toContain("... [truncated:");

    const full = formatCausalTrace(hugeTrace, { now, full: true });
    expect(Buffer.byteLength(full, "utf8")).toBeLessThanOrEqual(FULL_MAX_CHARS);
    expect(full).toContain("... [truncated:");
  });

  it("includes larger body snippets with includeBodies:true and full:true", () => {
    const now = 1_000_000;
    const trace = makeCheckoutTrace(now);
    const httpEvent = trace.steps[1]?.event;
    if (httpEvent?.kind === "http") {
      httpEvent.reqBody = JSON.stringify({ note: "A".repeat(250) });
      httpEvent.resBody = JSON.stringify({ detail: "B".repeat(500) });
    }

    const defaultOut = formatCausalTrace(trace, { now });
    expect(defaultOut).toContain("Hint: pass --full or includeBodies:true");

    const bodiesOut = formatCausalTrace(trace, { now, includeBodies: true });
    expect(bodiesOut.length).toBeGreaterThan(defaultOut.length);

    const fullOut = formatCausalTrace(trace, { now, full: true });
    expect(fullOut.length).toBeGreaterThan(bodiesOut.length);
  });

  it("formats error groups, empty state, and enforces <=4096 byte cap", () => {
    const now = 1_000_000;
    expect(formatErrorGroups([], { now, sinceSeconds: 300 })).toBe(
      "ERRORS (last 300s) | 0 unique groups — no runtime errors recorded.",
    );

    const manyGroups: ErrorGroup[] = Array.from({ length: 40 }, (_, i) => ({
      fingerprint: `fp-${i}`,
      category: "http",
      summary: `HTTP 500 POST /api/endpoint-${i} -> database failure with details ${"z".repeat(120)}`,
      location: `src/api/handler-${i}.ts:42:7`,
      count: i + 1,
      lastSeenTs: now - i * 1000,
      latestActionId: `a${i}`,
      sampleEvent: {
        id: `h-${i}`,
        kind: "http",
        ts: now - i * 1000,
        startTs: now - i * 1000 - 10,
        endTs: now - i * 1000,
        durationMs: 10,
        method: "POST",
        url: `/api/endpoint-${i}`,
        status: 500,
      },
    }));

    const out = formatErrorGroups(manyGroups, { now, sinceSeconds: 300 });
    expect(out).toContain("ERRORS (last 300s) | 40 unique groups");
    expect(Buffer.byteLength(out, "utf8")).toBeLessThanOrEqual(DEFAULT_MAX_CHARS);
    expect(out).toContain("... [truncated:");
  });

  it("renders component name and source file in trace header and [ui] step when present", () => {
    const now = 1_000_000;
    const trace = makeCheckoutTrace(now);
    if (trace.action) {
      trace.action.component = "PayButton";
      trace.action.componentFile = "src/components/PayButton.tsx:42";
    }
    const uiStep = trace.steps[0]?.event;
    if (uiStep?.kind === "ui_action") {
      uiStep.component = "PayButton";
      uiStep.componentFile = "src/components/PayButton.tsx:42";
    }

    const out = formatCausalTrace(trace, { now });
    expect(out).toContain(
      'ACTION a7 (2.1s ago) | route: /checkout | <PayButton> button#pay-btn "Pay $49"',
    );
    expect(out).toContain(
      '1. [ui]      click <PayButton> button#pay-btn ("Pay $49") [src/components/PayButton.tsx:42]',
    );
  });

  it("formats repro prompts with component context, error fallback, empty message, and strict byte budget", () => {
    const now = 1_000_000;
    const trace = makeCheckoutTrace(now);
    if (trace.action) {
      trace.action.component = "PayButton";
      trace.action.componentFile = "src/components/PayButton.tsx:42";
    }
    const uiStep = trace.steps[0]?.event;
    if (uiStep?.kind === "ui_action") {
      uiStep.component = "PayButton";
      uiStep.componentFile = "src/components/PayButton.tsx:42";
    }

    const prompt = formatReproPrompt(trace, { now });
    expect(Buffer.byteLength(prompt, "utf8")).toBeLessThanOrEqual(DEFAULT_REPRO_MAX_CHARS);
    expect(prompt).toContain("- **Action:** `a7` (click on `PayButton` `button#pay-btn` \"Pay $49\")");
    expect(prompt).toContain("- **Component source:** `src/components/PayButton.tsx:42`");
    expect(prompt).toContain("- **Route:** `/checkout`");
    expect(prompt).toContain("- **Observed failures:** HTTP 500 POST /api/pay");
    expect(prompt).toContain("### Causal Trace\n```text\n");
    expect(prompt).toContain(
      "\n```\n\nPlease identify the root cause across frontend and backend, explain the fix briefly, and apply the minimal patch.",
    );

    const hugeTrace: CausalTrace = {
      actionId: "a99",
      startedAt: now - 500,
      action: trace.action,
      steps: Array.from({ length: 60 }, (_, idx) => ({
        order: idx + 1,
        channel: "server" as const,
        ts: now - idx,
        event: {
          id: `srv-${idx}`,
          kind: "server_log" as const,
          ts: now - idx,
          stream: "stderr" as const,
          level: "error" as const,
          category: "stack_trace" as const,
          message: `🔥 Boom ${idx}: ${"y".repeat(140)}`,
          frames: [`at handler${idx} (src/api/pay.ts:${idx}:1)`],
        },
      })),
    };

    const cappedPrompt = formatReproPrompt(hugeTrace, { now, maxChars: 1200 });
    expect(Buffer.byteLength(cappedPrompt, "utf8")).toBeLessThanOrEqual(1200);
    expect(cappedPrompt).toContain("```text\n");
    expect(cappedPrompt).toContain("\n```\n\nPlease identify the root cause");

    const errorOnly = formatReproPrompt(null, {
      now,
      errors: [
        {
          fingerprint: "fp-1",
          category: "http",
          summary: "HTTP 500 POST /api/pay",
          count: 2,
          lastSeenTs: now - 1000,
          sampleEvent: {
            id: "h-1",
            kind: "http",
            ts: now - 1000,
            startTs: now - 1020,
            endTs: now - 1000,
            durationMs: 20,
            method: "POST",
            url: "/api/pay",
            status: 500,
          },
        },
      ],
    });
    expect(errorOnly).toContain("### Recent Errors\n```text\n");
    expect(errorOnly).toContain("HTTP 500 POST /api/pay");
    expect(errorOnly).toContain("\n```\n\nPlease identify the root cause");

    expect(formatReproPrompt(null, { now })).toBe(
      "No recorded actions or runtime errors found. Trigger an interaction through the xray proxy first.",
    );
    expect(formatReproPrompt(null, { now, errors: [] })).toBe(
      "No recorded actions or runtime errors found. Trigger an interaction through the xray proxy first.",
    );
  });

  it("formats [db] steps (ERROR, SLOW, OK) and includes DB errors in repro prompts", () => {
    const now = 1_700_000_050_000;
    const dbTrace: CausalTrace = {
      actionId: "a-db",
      startedAt: now - 2000,
      action: {
        id: "ui-1",
        kind: "ui_action",
        ts: now - 2000,
        actionId: "a-db",
        actionType: "click",
        route: "/billing",
        target: "button#save",
      },
      steps: [
        {
          order: 1,
          channel: "ui",
          ts: now - 2000,
          event: {
            id: "ui-1",
            kind: "ui_action",
            ts: now - 2000,
            actionId: "a-db",
            actionType: "click",
            route: "/billing",
            target: "button#save",
          },
        },
        {
          order: 2,
          channel: "db",
          ts: now - 1900,
          event: {
            id: "db-1",
            kind: "db_query",
            ts: now - 1900,
            actionId: "a-db",
            engine: "prisma",
            model: "User",
            operation: "update",
            sql: 'UPDATE "User" SET "plan" = $1 WHERE "id" = $2',
            paramTypes: ["string", "int"],
            durationMs: 14,
            error: "Unique constraint failed",
            errorCode: "P2002",
          },
        },
        {
          order: 3,
          channel: "db",
          ts: now - 1600,
          event: {
            id: "db-2",
            kind: "db_query",
            ts: now - 1600,
            actionId: "a-db",
            engine: "postgres",
            sql: "SELECT * FROM invoices",
            durationMs: 245,
            rowCount: 1,
            slow: true,
          },
        },
        {
          order: 4,
          channel: "db",
          ts: now - 1500,
          event: {
            id: "db-3",
            kind: "db_query",
            ts: now - 1500,
            actionId: "a-db",
            engine: "sqlite",
            sql: "SELECT 1",
            durationMs: 1,
            rowCount: 2,
          },
        },
      ],
    };

    const text = formatCausalTrace(dbTrace, { now });
    expect(text).toContain("2. [db]      prisma User.update ERROR (P2002, 14ms) params:[string, int]");
    expect(text).toContain('sql: UPDATE "User" SET "plan" = $1 WHERE "id" = $2');
    expect(text).toContain("err: Unique constraint failed");
    expect(text).toContain("3. [db]      postgres SLOW (245ms, 1 row)");
    expect(text).toContain("4. [db]      sqlite OK (1ms, 2 rows)");

    const prompt = formatReproPrompt(dbTrace, { now });
    expect(prompt).toContain("DB [prisma P2002]: Unique constraint failed");
  });
});
