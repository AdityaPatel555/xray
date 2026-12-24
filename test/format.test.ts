import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_CHARS,
  FULL_MAX_CHARS,
  formatCausalTrace,
  formatErrorGroups,
} from "../src/format/compact.js";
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
});
