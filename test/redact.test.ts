import { describe, expect, it } from "vitest";
import {
  REDACTED,
  isSensitiveHeader,
  isSensitiveKey,
  redactBody,
  redactEvent,
  redactHeaders,
  redactJsonValue,
  redactText,
  redactUrl,
} from "../src/store/redact.js";
import type {
  AssetErrorEvent,
  ConsoleErrorEvent,
  HttpEvent,
  ServerLogEvent,
  UiActionEvent,
} from "../src/types.js";

describe("redact helpers", () => {
  it("classifies sensitive headers and keys case-insensitively", () => {
    expect(isSensitiveHeader("Authorization")).toBe(true);
    expect(isSensitiveHeader("cookie")).toBe(true);
    expect(isSensitiveHeader("Set-Cookie")).toBe(true);
    expect(isSensitiveHeader("X-API-Key")).toBe(true);
    expect(isSensitiveHeader("Proxy-Authorization")).toBe(true);
    expect(isSensitiveHeader("Content-Type")).toBe(false);

    expect(isSensitiveKey("password")).toBe(true);
    expect(isSensitiveKey("api_key")).toBe(true);
    expect(isSensitiveKey("accessToken")).toBe(true);
    expect(isSensitiveKey("refresh-token")).toBe(true);
    expect(isSensitiveKey("credit_card")).toBe(true);
    expect(isSensitiveKey("clientSecret")).toBe(true);
    expect(isSensitiveKey("plan")).toBe(false);
    expect(isSensitiveKey("email")).toBe(false);
  });

  it("redacts sensitive headers while preserving benign headers", () => {
    const out = redactHeaders({
      Authorization: "Bearer secret-test-token",
      Cookie: "sid=abc123",
      "Set-Cookie": ["sid=abc123; HttpOnly", "theme=dark"],
      "X-Api-Key": "sk-test-1234567890abcdef",
      "Proxy-Authorization": "Basic dXNlcjpwYXNz",
      "Content-Type": "application/json",
      "X-Custom-Note": "passed Bearer inner-secret-token",
      "X-Empty": undefined,
    });

    expect(out).toEqual({
      Authorization: REDACTED,
      Cookie: REDACTED,
      "Set-Cookie": REDACTED,
      "X-Api-Key": REDACTED,
      "Proxy-Authorization": REDACTED,
      "Content-Type": "application/json",
      "X-Custom-Note": `passed Bearer ${REDACTED}`,
    });
    expect("X-Empty" in out).toBe(false);
  });

  it("redacts nested JSON body secrets and preserves benign keys", () => {
    const raw = JSON.stringify({
      plan: "pro",
      email: "ada@example.com",
      status: "pending",
      credentials: {
        password: "super-secret-password",
        api_key: "key-123",
        accessToken: "tok-456",
        credit_card: "4242-4242-4242-4242",
        clientSecret: "sec-789",
      },
      notes: ["sent with Bearer note-secret"],
    });

    const out = redactBody(raw, "application/json");
    const parsed = JSON.parse(out) as Record<string, unknown>;

    expect(parsed["plan"]).toBe("pro");
    expect(parsed["email"]).toBe("ada@example.com");
    expect(parsed["status"]).toBe("pending");
    expect(parsed["credentials"]).toEqual({
      password: REDACTED,
      api_key: REDACTED,
      accessToken: REDACTED,
      credit_card: REDACTED,
      clientSecret: REDACTED,
    });
    expect(parsed["notes"]).toEqual([`sent with Bearer ${REDACTED}`]);
    expect(out).not.toContain("super-secret-password");
    expect(out).not.toContain("note-secret");
  });

  it("redacts form-urlencoded bodies and truncates oversized payloads", () => {
    const form = "email=ada%40example.com&password=my-secret&plan=pro&api_key=xyz";
    const out = redactBody(form, "application/x-www-form-urlencoded");
    expect(out).toBe(
      `email=ada%40example.com&password=${REDACTED}&plan=pro&api_key=${REDACTED}`,
    );

    const long = "a".repeat(120);
    expect(redactBody(long, "text/plain", 40)).toBe(`${"a".repeat(40)}... [truncated]`);
  });

  it("redacts URL query parameters with literal [REDACTED] and URL credentials", () => {
    const rel = redactUrl("/api/pay?token=abc&plan=pro#section");
    expect(rel).toBe(`/api/pay?token=${REDACTED}&plan=pro#section`);
    expect(rel).not.toContain("%5BREDACTED%5D");

    const abs = redactUrl(
      "http://alice:hunter2@localhost:3000/api?api_key=123&mode=test",
    );
    expect(abs).toBe(
      `http://alice:${REDACTED}@localhost:3000/api?api_key=${REDACTED}&mode=test`,
    );
    expect(abs).not.toContain("hunter2");
    expect(abs).not.toContain("123");
  });

  it("scrubs tokens, JWTs, auth headers, and PEM keys from raw text", () => {
    const jwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    const pem = [
      "-----BEGIN RSA PRIVATE KEY-----",
      "MIIEowIBAAKCAQEAtestkeymaterial",
      "-----END RSA PRIVATE KEY-----",
    ].join("\n");

    const sample = [
      "Authorization: Bearer secret-test-token",
      "openai=sk-test-1234567890abcdef",
      "stripe=sk_live_1234567890abcdef",
      "github=ghp_1234567890abcdef1234",
      "aws=AKIAIOSFODNN7EXAMPLE",
      `jwt=${jwt}`,
      pem,
    ].join("\n");

    const out = redactText(sample);

    expect(out).not.toContain("secret-test-token");
    expect(out).not.toContain("sk-test-1234567890abcdef");
    expect(out).not.toContain("sk_live_1234567890abcdef");
    expect(out).not.toContain("ghp_1234567890abcdef1234");
    expect(out).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(out).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
    expect(out).not.toContain("MIIEowIBAAKCAQEAtestkeymaterial");
    expect(out).toContain(`Authorization: ${REDACTED}`);
    expect(out).toContain(`openai=${REDACTED}`);
    expect(out).toContain(`stripe=${REDACTED}`);
    expect(out).toContain(`github=${REDACTED}`);
    expect(out).toContain(`aws=${REDACTED}`);
    expect(out).toContain(`jwt=${REDACTED}`);
  });

  it("redacts all event variants without mutating originals", () => {
    const uiEvent: UiActionEvent = {
      id: "e1",
      kind: "ui_action",
      ts: 1,
      actionId: "a1",
      actionType: "click",
      route: "/auth?token=ui-tok",
      target: "button#pay",
      label: "Pay with sk-test-1234567890abcdef",
      component: "PayButton Bearer comp-tok",
      componentFile: "src/PayButton.tsx token=file-tok",
    };
    const httpEvent: HttpEvent = {
      id: "e2",
      kind: "http",
      ts: 2,
      actionId: "a1",
      method: "POST",
      url: "/api/pay?api_key=url-key",
      status: 500,
      durationMs: 42,
      startTs: 1,
      endTs: 43,
      reqHeaders: {
        Authorization: "Bearer secret-test-token",
        "Content-Type": "application/json",
      },
      resHeaders: {
        "Set-Cookie": "sid=resp-cookie",
        "Content-Type": "application/json",
      },
      reqBody: JSON.stringify({ password: "pw1", plan: "pro" }),
      resBody: JSON.stringify({ error: "bad Bearer res-tok" }),
      error: "failed with sk_live_1234567890abcdef",
    };
    const logEvent: ServerLogEvent = {
      id: "e3",
      kind: "server_log",
      ts: 3,
      actionId: "a1",
      stream: "stderr",
      level: "error",
      category: "stack_trace",
      message: "Auth failed for Bearer log-tok",
      frames: ["at check (auth.ts:12) token=frame-tok"],
      raw: "password=raw-pw",
    };
    const consoleEvent: ConsoleErrorEvent = {
      id: "e4",
      kind: "console_error",
      ts: 4,
      actionId: "a1",
      source: "console.error",
      route: "/checkout?access_token=console-url-tok",
      message: "failed ghp_1234567890abcdef1234",
      stack: ["at onClick (ui.ts:5) Bearer stack-tok"],
    };
    const assetEvent: AssetErrorEvent = {
      id: "e5",
      kind: "asset_error",
      ts: 5,
      actionId: "a1",
      route: "/checkout?secret=route-sec",
      url: "/asset.js?token=asset-tok",
      tagName: "script",
      status: 404,
    };

    const rUi = redactEvent(uiEvent);
    const rHttp = redactEvent(httpEvent);
    const rLog = redactEvent(logEvent);
    const rConsole = redactEvent(consoleEvent);
    const rAsset = redactEvent(assetEvent);

    // Originals remain untouched
    expect(uiEvent.route).toBe("/auth?token=ui-tok");
    expect(httpEvent.reqHeaders?.["Authorization"]).toBe("Bearer secret-test-token");
    expect(logEvent.frames?.[0]).toContain("frame-tok");
    expect(consoleEvent.stack?.[0]).toContain("stack-tok");
    expect(assetEvent.url).toContain("asset-tok");

    // Redacted copies contain zero leaks
    expect(rUi.route).toBe(`/auth?token=${REDACTED}`);
    expect(rUi.label).toBe(`Pay with ${REDACTED}`);
    expect(rUi.component).toBe(`PayButton Bearer ${REDACTED}`);
    expect(rUi.componentFile).toBe(`src/PayButton.tsx token=${REDACTED}`);
    expect(rHttp.url).toBe(`/api/pay?api_key=${REDACTED}`);
    expect(rHttp.reqHeaders?.["Authorization"]).toBe(REDACTED);
    expect(rHttp.resHeaders?.["Set-Cookie"]).toBe(REDACTED);
    expect(rHttp.reqBody).toBe(`{"password":"${REDACTED}","plan":"pro"}`);
    expect(rHttp.resBody).toBe(`{"error":"bad Bearer ${REDACTED}"}`);
    expect(rHttp.error).toBe(`failed with ${REDACTED}`);
    expect(rLog.message).toBe(`Auth failed for Bearer ${REDACTED}`);
    expect(rLog.frames?.[0]).toBe(`at check (auth.ts:12) token=${REDACTED}`);
    expect(rLog.raw).toBe(`password=${REDACTED}`);
    expect(rConsole.route).toBe(`/checkout?access_token=${REDACTED}`);
    expect(rConsole.message).toBe(`failed ${REDACTED}`);
    expect(rConsole.stack?.[0]).toBe(`at onClick (ui.ts:5) Bearer ${REDACTED}`);
    expect(rAsset.route).toBe(`/checkout?secret=${REDACTED}`);
    expect(rAsset.url).toBe(`/asset.js?token=${REDACTED}`);
  });

  it("handles primitive and array inputs in redactJsonValue", () => {
    expect(redactJsonValue(42)).toBe(42);
    expect(redactJsonValue(null)).toBeNull();
    expect(redactJsonValue(["ok", { token: "t1" }])).toEqual([
      "ok",
      { token: REDACTED },
    ]);
  });

  it("redacts secrets in db_query SQL, paramTypes, error, and metadata", () => {
    const dbEvent = {
      id: "db-1",
      kind: "db_query" as const,
      ts: 1000,
      engine: "postgres" as const,
      sql: "SELECT * FROM users WHERE password = 'my-raw-password' AND api_key = 'sk-proj-abcdefghijkl1234'",
      paramTypes: ["string", "password:string"],
      durationMs: 25,
      error: "ERROR: failed for Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijkl",
      errorCode: "42703",
      model: "User",
      operation: "findUnique",
    };

    const redacted = redactEvent(dbEvent);
    expect(redacted.sql).not.toContain("my-raw-password");
    expect(redacted.sql).not.toContain("sk-proj-abcdefghijkl1234");
    expect(redacted.sql).toContain(REDACTED);
    expect(redacted.error).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(redacted.error).toContain(REDACTED);
    expect(redacted.errorCode).toBe("42703");
    expect(dbEvent.sql).toContain("my-raw-password");
  });
});
