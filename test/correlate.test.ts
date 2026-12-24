import { describe, expect, it } from "vitest";
import {
  dedupeErrors,
  extractPrimaryLocation,
  groupErrors,
  normalizeUrlForFingerprint,
} from "../src/correlate/dedupe.js";
import {
  correlateAction,
  findLatestActionId,
  listActionSummaries,
} from "../src/correlate/timeline.js";
import type { XrayEvent } from "../src/types.js";

describe("correlate timeline and dedupe", () => {
  it("builds happy-path causal trace in order ui -> http -> server -> console", () => {
    const events: XrayEvent[] = [
      {
        id: "ui-1",
        kind: "ui_action",
        ts: 1000,
        actionId: "a7",
        actionType: "click",
        route: "/checkout",
        target: "button#pay-btn",
        label: "Pay $49",
      },
      {
        id: "http-1",
        kind: "http",
        ts: 1152,
        startTs: 1010,
        endTs: 1152,
        durationMs: 142,
        actionId: "a7",
        method: "POST",
        url: "/api/pay",
        status: 500,
        reqBody: '{"plan":"pro"}',
        resBody: '{"error":"Internal server error"}',
      },
      {
        id: "srv-1",
        kind: "server_log",
        ts: 1090,
        stream: "stderr",
        level: "error",
        category: "sql_error",
        message: 'ERROR: column "stripe_customer_id" does not exist',
        frames: ["at createCheckout (src/api/pay.ts:47:19)"],
      },
      {
        id: "ce-1",
        kind: "console_error",
        ts: 1200,
        source: "unhandledrejection",
        actionId: "a7",
        message: "TypeError: Cannot read properties of undefined (reading 'url')",
        stack: ["at onPayClick (src/app/checkout.tsx:62:31)"],
      },
    ];

    expect(findLatestActionId(events)).toBe("a7");
    const trace = correlateAction(events);
    expect(trace).not.toBeNull();
    expect(trace?.actionId).toBe("a7");
    expect(trace?.steps.map((s) => s.channel)).toEqual([
      "ui",
      "http",
      "server",
      "console",
    ]);
    expect(trace?.steps.every((s) => s.timeCorrelated === undefined)).toBe(true);
  });

  it("ensures explicit actionId strictly beats timestamps under concurrent actions", () => {
    const events: XrayEvent[] = [
      {
        id: "ui-1",
        kind: "ui_action",
        ts: 1000,
        actionId: "a1",
        actionType: "click",
        route: "/a",
      },
      {
        id: "ui-2",
        kind: "ui_action",
        ts: 1020,
        actionId: "a2",
        actionType: "click",
        route: "/b",
      },
      {
        id: "http-1",
        kind: "http",
        ts: 1200,
        startTs: 1010,
        endTs: 1200,
        durationMs: 190,
        actionId: "a1",
        method: "POST",
        url: "/api/a",
        status: 500,
      },
      {
        id: "http-2",
        kind: "http",
        ts: 1220,
        startTs: 1030,
        endTs: 1220,
        durationMs: 190,
        actionId: "a2",
        method: "POST",
        url: "/api/b",
        status: 200,
      },
      {
        id: "srv-a2",
        kind: "server_log",
        ts: 1080,
        actionId: "a2",
        stream: "stderr",
        level: "error",
        category: "error_line",
        message: "explicitly belongs to a2",
      },
      {
        id: "ce-a2",
        kind: "console_error",
        ts: 1250,
        actionId: "a2",
        source: "console.error",
        message: "console for a2",
      },
      {
        id: "srv-unattr",
        kind: "server_log",
        ts: 1100,
        stream: "stderr",
        level: "error",
        category: "error_line",
        message: "ambiguous overlap log",
      },
    ];

    const traceA1 = correlateAction(events, { actionId: "a1" });
    expect(traceA1).not.toBeNull();
    const ids = traceA1?.steps.map((s) => s.event.id) ?? [];
    expect(ids).toContain("ui-1");
    expect(ids).toContain("http-1");
    expect(ids).toContain("srv-unattr");
    expect(ids).not.toContain("srv-a2");
    expect(ids).not.toContain("ce-a2");
    expect(ids).not.toContain("http-2");

    const overlapStep = traceA1?.steps.find((s) => s.event.id === "srv-unattr");
    expect(overlapStep?.timeCorrelated).toBe(true);
  });

  it("enforces 2000ms browser follow-up window and excludes orphan server crashes from traces", () => {
    const events: XrayEvent[] = [
      {
        id: "ui-1",
        kind: "ui_action",
        ts: 1000,
        actionId: "a1",
        actionType: "click",
        route: "/",
      },
      {
        id: "ce-near",
        kind: "console_error",
        ts: 2500,
        source: "window.onerror",
        message: "near error",
      },
      {
        id: "ce-far",
        kind: "console_error",
        ts: 3500,
        source: "window.onerror",
        message: "too late",
      },
      {
        id: "srv-orphan",
        kind: "server_log",
        ts: 50_000,
        stream: "stderr",
        level: "error",
        category: "error_line",
        message: "background cron crash",
      },
    ];

    const trace = correlateAction(events, { actionId: "a1" });
    const ids = trace?.steps.map((s) => s.event.id) ?? [];
    expect(ids).toContain("ce-near");
    expect(trace?.steps.find((s) => s.event.id === "ce-near")?.timeCorrelated).toBe(true);
    expect(ids).not.toContain("ce-far");
    expect(ids).not.toContain("srv-orphan");

    const groups = dedupeErrors(events, { now: 60_000, sinceSeconds: 300 });
    expect(groups.some((g) => g.summary.includes("background cron crash"))).toBe(true);
  });

  it("normalizes dynamic URLs, extracts primary app frame, fuses HTTP+server & asset+404, and ranks groups", () => {
    expect(
      normalizeUrlForFingerprint(
        "/api/users/550e8400-e29b-41d4-a716-446655440000/orders/12345?token=secret",
      ),
    ).toBe("/api/users/:uuid/orders/:id");

    expect(
      extractPrimaryLocation([
        "at internalFn (node:internal/process/task_queues:95:5)",
        "at pgParse (node_modules/pg/lib/parser.js:12:3)",
        "at createCheckout (src/api/pay.ts:47:19)",
      ]),
    ).toBe("src/api/pay.ts:47:19");

    const now = 100_000;
    const events: XrayEvent[] = [
      // Two identical HTTP 500 + SQL error pairs on dynamic user IDs -> fused into 1 group with count 2.
      {
        id: "h1",
        kind: "http",
        ts: now - 2000,
        startTs: now - 2100,
        endTs: now - 2000,
        durationMs: 100,
        actionId: "a5",
        method: "POST",
        url: "/api/users/101/pay",
        status: 500,
      },
      {
        id: "s1",
        kind: "server_log",
        ts: now - 2050,
        stream: "stderr",
        level: "error",
        category: "sql_error",
        message: 'ERROR: column "stripe_customer_id" does not exist',
        frames: ["at createCheckout (src/api/pay.ts:47:19)"],
      },
      {
        id: "h2",
        kind: "http",
        ts: now - 1000,
        startTs: now - 1100,
        endTs: now - 1000,
        durationMs: 100,
        actionId: "a7",
        method: "POST",
        url: "/api/users/202/pay",
        status: 500,
      },
      {
        id: "s2",
        kind: "server_log",
        ts: now - 1050,
        stream: "stderr",
        level: "error",
        category: "sql_error",
        message: 'ERROR: column "stripe_customer_id" does not exist',
        frames: ["at createCheckout (src/api/pay.ts:47:19)"],
      },
      // Asset error + HTTP 404 -> fused into 1 asset group (no duplicate http 404 group).
      {
        id: "h-asset",
        kind: "http",
        ts: now - 5000,
        startTs: now - 5020,
        endTs: now - 5000,
        durationMs: 20,
        actionId: "a4",
        method: "GET",
        url: "/icons/card-badge.svg",
        status: 404,
      },
      {
        id: "ae-1",
        kind: "asset_error",
        ts: now - 4990,
        actionId: "a4",
        url: "/icons/card-badge.svg",
        tagName: "img",
      },
      // Old error outside sinceSeconds=60.
      {
        id: "ce-old",
        kind: "console_error",
        ts: now - 90_000,
        source: "console.error",
        message: "old error",
      },
    ];

    const result = groupErrors(events, { now, sinceSeconds: 60, limit: 5 });
    expect(result.totalGroups).toBe(2);
    expect(result.groups[0]).toMatchObject({
      category: "http",
      count: 2,
      latestActionId: "a7",
      location: "src/api/pay.ts:47:19",
    });
    expect(result.groups[1]).toMatchObject({
      category: "asset",
      count: 1,
      summary: "asset 404 GET /icons/card-badge.svg",
    });

    const limited = groupErrors(events, { now, sinceSeconds: 60, limit: 1 });
    expect(limited.groups).toHaveLength(1);
    expect(limited.totalGroups).toBe(2);
  });

  it("summarizes actions newest-first with component metadata, correlated errors, inferred actions, and limit", () => {
    const now = 500_000;
    const events: XrayEvent[] = [
      {
        id: "ui-1",
        kind: "ui_action",
        ts: now - 5000,
        actionId: "a1",
        actionType: "click",
        route: "/settings",
        target: "button#save",
        label: "Save",
        component: "ProfileForm",
        componentFile: "src/components/ProfileForm.tsx:42",
      },
      {
        id: "h-1",
        kind: "http",
        ts: now - 4900,
        startTs: now - 4990,
        endTs: now - 4900,
        durationMs: 90,
        actionId: "a1",
        method: "POST",
        url: "/api/profile",
        status: 200,
      },
      {
        id: "h-inferred",
        kind: "http",
        ts: now - 3000,
        startTs: now - 3050,
        endTs: now - 3000,
        durationMs: 50,
        actionId: "a2",
        method: "GET",
        url: "/api/health",
        status: 503,
      },
      {
        id: "ui-3",
        kind: "ui_action",
        ts: now - 1000,
        actionId: "a3",
        actionType: "click",
        route: "/checkout",
        target: "button#pay",
        label: "Pay $49",
        component: "CheckoutButton",
        componentFile: "src/components/CheckoutButton.tsx:18",
      },
      {
        id: "h-3",
        kind: "http",
        ts: now - 900,
        startTs: now - 990,
        endTs: now - 900,
        durationMs: 90,
        actionId: "a3",
        method: "POST",
        url: "/api/pay",
        status: 500,
      },
      {
        id: "srv-3",
        kind: "server_log",
        ts: now - 950,
        stream: "stderr",
        level: "error",
        category: "sql_error",
        message: 'ERROR: column "stripe_customer_id" does not exist',
      },
      {
        id: "ce-3",
        kind: "console_error",
        ts: now - 800,
        source: "window.onerror",
        message: "TypeError: Cannot read properties of undefined",
      },
    ];

    const all = listActionSummaries(events);
    expect(all.map((s) => s.actionId)).toEqual(["a3", "a2", "a1"]);

    expect(all[0]).toMatchObject({
      actionId: "a3",
      actionType: "click",
      component: "CheckoutButton",
      componentFile: "src/components/CheckoutButton.tsx:18",
      httpCount: 1,
      maxHttpStatus: 500,
      errorCount: 3,
      hasErrors: true,
      failurePreview: "HTTP 500 POST /api/pay",
    });

    expect(all[1]).toMatchObject({
      actionId: "a2",
      actionType: "inferred",
      httpCount: 1,
      maxHttpStatus: 503,
      errorCount: 1,
      hasErrors: true,
      failurePreview: "HTTP 503 GET /api/health",
    });

    expect(all[2]).toMatchObject({
      actionId: "a1",
      actionType: "click",
      component: "ProfileForm",
      httpCount: 1,
      maxHttpStatus: 200,
      errorCount: 0,
      hasErrors: false,
    });
    expect(all[2]?.failurePreview).toBeUndefined();

    const limited = listActionSummaries(events, { limit: 2 });
    expect(limited.map((s) => s.actionId)).toEqual(["a3", "a2"]);
  });

  it("correlates db_query in channel order, keeps slow-only out of errors, and dedupes SQL failures", () => {
    const base = 1_700_000_020_000;
    const events: XrayEvent[] = [
      {
        id: "ui-db",
        kind: "ui_action",
        ts: base,
        actionId: "a-db",
        actionType: "click",
        route: "/orders",
        target: "button#create",
      },
      {
        id: "http-db",
        kind: "http",
        ts: base + 10,
        startTs: base + 10,
        endTs: base + 260,
        actionId: "a-db",
        method: "POST",
        url: "/api/orders",
        status: 500,
        durationMs: 250,
      },
      {
        id: "db-err-1",
        kind: "db_query",
        ts: base + 50,
        startTs: base + 40,
        endTs: base + 50,
        actionId: "a-db",
        engine: "postgres",
        sql: "INSERT INTO orders (id, email) VALUES (1, 'a@example.com')",
        paramTypes: ["int", "string"],
        durationMs: 10,
        error: "column \"stripe_id\" does not exist",
        errorCode: "42703",
      },
      {
        id: "db-err-2",
        kind: "db_query",
        ts: base + 70,
        startTs: base + 60,
        endTs: base + 70,
        engine: "postgres",
        sql: "INSERT INTO orders (id, email) VALUES (2, 'b@example.com')",
        paramTypes: ["int", "string"],
        durationMs: 10,
        error: "column \"stripe_id\" does not exist",
        errorCode: "42703",
      },
      {
        id: "db-slow-ok",
        kind: "db_query",
        ts: base + 250,
        startTs: base + 50,
        endTs: base + 250,
        actionId: "a-db",
        engine: "sqlite",
        sql: "SELECT * FROM audit_logs",
        durationMs: 200,
        rowCount: 12,
        slow: true,
      },
      {
        id: "srv-db",
        kind: "server_log",
        ts: base + 80,
        actionId: "a-db",
        stream: "stderr",
        level: "error",
        category: "error_line",
        message: "Order failed",
      },
    ];

    const trace = correlateAction(events, { actionId: "a-db" });
    expect(trace).not.toBeNull();
    expect(trace!.steps.map((s) => s.channel)).toEqual([
      "ui",
      "http",
      "db",
      "db",
      "db",
      "server",
    ]);

    const summaries = listActionSummaries(events);
    // 1 failing HTTP + 2 failing db_query + 1 server error (slow-only query excluded from errorCount)
    expect(summaries[0]).toMatchObject({
      actionId: "a-db",
      errorCount: 4,
      hasErrors: true,
    });

    const grouped = groupErrors(events, { sinceSeconds: 300, now: base + 1000 });
    const dbGroups = grouped.groups.filter((g) => g.category === "db");
    expect(dbGroups).toHaveLength(1);
    expect(dbGroups[0]?.count).toBe(2);
    expect(dbGroups[0]?.summary).toContain("DB [postgres 42703]");
    expect(dbGroups[0]?.summary).toContain("params: int, string");
  });
});
