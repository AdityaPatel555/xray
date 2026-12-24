import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REDACTED } from "../src/store/redact.js";
import { RingBuffer } from "../src/store/ring-buffer.js";
import type { HttpEvent, ServerLogEvent, UiActionEvent } from "../src/types.js";

function makeLog(id: string, ts: number, actionId?: string): ServerLogEvent {
  return {
    id,
    kind: "server_log",
    ts,
    ...(actionId !== undefined ? { actionId } : {}),
    stream: "stderr",
    level: "error",
    category: "error_line",
    message: `error ${id}`,
  };
}

function makeAction(actionId: string, ts: number): UiActionEvent {
  return {
    id: `ui-${actionId}`,
    kind: "ui_action",
    ts,
    actionId,
    actionType: "click",
    route: "/",
    target: `button#${actionId}`,
  };
}

describe("RingBuffer", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "xray-test-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("returns empty array and zeroed stats when store file does not exist", () => {
    const buffer = new RingBuffer({ dir: path.join(tmpDir, ".xray") });
    expect(buffer.readAll()).toEqual([]);
    expect(buffer.stats()).toEqual({
      eventCount: 0,
      actionCount: 0,
      fileBytes: 0,
    });
  });

  it("persists appended events in order and supports readSince", () => {
    const buffer = new RingBuffer({ dir: path.join(tmpDir, ".xray") });
    buffer.append(makeLog("e1", 100));
    buffer.appendMany([makeLog("e2", 200), makeLog("e3", 300)]);

    expect(buffer.readAll().map((e) => e.id)).toEqual(["e1", "e2", "e3"]);
    expect(buffer.readSince(200).map((e) => e.id)).toEqual(["e2", "e3"]);
    expect(buffer.stats().eventCount).toBe(3);
    expect(buffer.stats().fileBytes).toBeGreaterThan(0);
  });

  it("redacts secrets before persisting to disk", () => {
    const buffer = new RingBuffer({ dir: path.join(tmpDir, ".xray") });
    const httpEvent: HttpEvent = {
      id: "h1",
      kind: "http",
      ts: 1000,
      actionId: "a1",
      method: "POST",
      url: "/api/login?token=url-secret",
      status: 500,
      durationMs: 12,
      startTs: 990,
      endTs: 1002,
      reqHeaders: {
        Authorization: "Bearer secret-test-token",
        "Content-Type": "application/json",
      },
      reqBody: JSON.stringify({
        email: "ada@example.com",
        password: "super-secret-password",
      }),
    };

    const stored = buffer.append(httpEvent);
    const rawDisk = fs.readFileSync(buffer.filePath, "utf8");

    expect(stored.reqHeaders?.["Authorization"]).toBe(REDACTED);
    expect(rawDisk).not.toContain("secret-test-token");
    expect(rawDisk).not.toContain("super-secret-password");
    expect(rawDisk).not.toContain("url-secret");
    expect(rawDisk).toContain(REDACTED);
  });

  it("rotates when exceeding maxEvents", () => {
    const buffer = new RingBuffer({
      dir: path.join(tmpDir, ".xray"),
      maxEvents: 20,
      maxActions: 200,
    });

    for (let i = 1; i <= 35; i += 1) {
      buffer.append(makeLog(`e${i}`, i));
    }

    const events = buffer.readAll();
    expect(events).toHaveLength(20);
    expect(events[0]?.id).toBe("e16");
    expect(events[19]?.id).toBe("e35");
  });

  it("rotates oldest actions when exceeding maxActions while keeping orphan events", () => {
    const buffer = new RingBuffer({
      dir: path.join(tmpDir, ".xray"),
      maxEvents: 200,
      maxActions: 3,
    });

    buffer.append(makeLog("orphan-1", 1));

    for (let i = 1; i <= 5; i += 1) {
      const actionId = `a${i}`;
      buffer.append(makeAction(actionId, i * 10));
      buffer.append(makeLog(`srv-${actionId}`, i * 10 + 1, actionId));
    }

    const events = buffer.readAll();
    const actionIds = Array.from(
      new Set(events.map((e) => e.actionId).filter((id): id is string => id !== undefined)),
    );

    expect(actionIds).toEqual(["a3", "a4", "a5"]);
    expect(events.some((e) => e.id === "orphan-1")).toBe(true);
    expect(events.some((e) => e.id === "ui-a1")).toBe(false);
    expect(events.some((e) => e.id === "srv-a2")).toBe(false);
    expect(buffer.stats().actionCount).toBe(3);
  });

  it("ignores malformed or partial trailing NDJSON lines", () => {
    const dir = path.join(tmpDir, ".xray");
    const buffer = new RingBuffer({ dir });
    buffer.append(makeLog("e1", 1));
    fs.appendFileSync(buffer.filePath, '{"id":"partial","kind":"http"', "utf8");

    const events = buffer.readAll();
    expect(events.map((e) => e.id)).toEqual(["e1"]);
  });

  it("shares state immediately across separate RingBuffer instances", () => {
    const filePath = path.join(tmpDir, ".xray", "events.ndjson");
    const writer = new RingBuffer({ filePath });
    const reader = new RingBuffer({ filePath });

    writer.append(makeAction("a1", 10));
    writer.append(makeLog("e1", 11, "a1"));

    expect(reader.readAll().map((e) => e.id)).toEqual(["ui-a1", "e1"]);
  });

  it("clears store file and resets counters", () => {
    const buffer = new RingBuffer({ dir: path.join(tmpDir, ".xray") });
    buffer.append(makeLog("e1", 1));
    expect(fs.existsSync(buffer.filePath)).toBe(true);

    buffer.clear();
    expect(fs.existsSync(buffer.filePath)).toBe(false);
    expect(buffer.readAll()).toEqual([]);
    expect(buffer.stats()).toEqual({
      eventCount: 0,
      actionCount: 0,
      fileBytes: 0,
    });
  });

  it("notifies subscribers on append, appendMany, and clear, isolates throws, and unsubscribes", () => {
    const buffer = new RingBuffer({ dir: path.join(tmpDir, ".xray") });
    const received: Array<{ type: string; ids?: string[]; reqBody?: string }> = [];

    const unsubThrow = buffer.subscribe(() => {
      throw new Error("subscriber boom");
    });
    const unsub = buffer.subscribe((change) => {
      if (change.type === "append") {
        received.push({
          type: "append",
          ids: change.events.map((e) => e.id),
          ...(change.events[0]?.kind === "http" && change.events[0].reqBody !== undefined
            ? { reqBody: change.events[0].reqBody }
            : {}),
        });
      } else {
        received.push({ type: "clear" });
      }
    });

    buffer.append({
      id: "h1",
      kind: "http",
      ts: 100,
      startTs: 90,
      endTs: 100,
      durationMs: 10,
      actionId: "a1",
      method: "POST",
      url: "/api/login",
      status: 200,
      reqBody: '{"password":"top-secret-password"}',
    });
    buffer.appendMany([makeAction("a2", 110), makeLog("l2", 111, "a2")]);
    buffer.clear();

    unsub();
    unsub();
    unsubThrow();

    buffer.append(makeLog("l3", 120, "a3"));

    expect(received).toHaveLength(3);
    expect(received[0]).toMatchObject({ type: "append", ids: ["h1"] });
    expect(received[0]?.reqBody).not.toContain("top-secret-password");
    expect(received[0]?.reqBody).toContain("[REDACTED]");
    expect(received[1]).toEqual({ type: "append", ids: ["ui-a2", "l2"] });
    expect(received[2]).toEqual({ type: "clear" });
  });
});
