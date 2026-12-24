import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildDbTapChildEnv,
  createDbTapReporter,
  describeParamType,
  extractParamTypes,
  extractPrismaArgsTypes,
  extractPrismaParamsTypes,
  runWithActionId,
  tapPg,
  tapPrisma,
  tapSqlite,
} from "../src/db/index.js";
import { startProcessRunner } from "../src/capture/process-runner.js";
import { correlateAction } from "../src/correlate/timeline.js";
import { groupErrors } from "../src/correlate/dedupe.js";
import { formatCausalTrace, formatErrorGroups } from "../src/format/compact.js";
import { startProxyServer, type ProxyServerHandle } from "../src/proxy/server.js";
import { RingBuffer } from "../src/store/ring-buffer.js";
import type { DbQueryEvent } from "../src/types.js";

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function removeTempDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

async function waitFor<T>(
  fn: () => T | null | undefined | false,
  timeoutMs = 5000,
  intervalMs = 25,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = fn();
    if (value) {
      return value;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

function hasNodeSqlite(): boolean {
  try {
    // Use dynamic require via global check safely through createRequire at runtime.
    const proc = process as unknown as {
      getBuiltinModule?: (id: string) => unknown;
    };
    if (typeof proc.getBuiltinModule === "function") {
      return Boolean(proc.getBuiltinModule("node:sqlite"));
    }
  } catch {
    return false;
  }
  return false;
}

describe("db-tap parameter type extraction", () => {
  it("classifies JS/SQL scalar, container, and homogeneous array types without leaking values", () => {
    const secret = "super-secret-password-987654";
    const circular: Record<string, unknown> = { leak: secret };
    circular["self"] = circular;

    expect(describeParamType(null)).toBe("null");
    expect(describeParamType(undefined)).toBe("undefined");
    expect(describeParamType(true)).toBe("boolean");
    expect(describeParamType(secret)).toBe("string");
    expect(describeParamType(42)).toBe("int");
    expect(describeParamType(3.14)).toBe("float");
    expect(describeParamType(Number.NaN)).toBe("nan");
    expect(describeParamType(Number.POSITIVE_INFINITY)).toBe("number");
    expect(describeParamType(BigInt(9))).toBe("bigint");
    expect(describeParamType(new Date())).toBe("date");
    expect(describeParamType(Buffer.from(secret))).toBe("buffer");
    expect(describeParamType(new Uint8Array([1, 2]))).toBe("buffer");
    expect(describeParamType(/abc/)).toBe("regexp");
    expect(describeParamType(new Map())).toBe("map");
    expect(describeParamType(new Set())).toBe("set");
    expect(describeParamType([])).toBe("array");
    expect(describeParamType(["a", "b"])).toBe("array<string>");
    expect(describeParamType([1, 2, 3])).toBe("array<int>");
    expect(describeParamType([1, "two"])).toBe("array");
    expect(describeParamType(circular)).toBe("object");

    const posTypes = extractParamTypes([secret, 12, 1.5, null, new Date()]);
    expect(posTypes).toEqual(["string", "int", "float", "null", "date"]);
    expect(JSON.stringify(posTypes)).not.toContain(secret);

    const namedTypes = extractParamTypes({
      userId: 7,
      password: secret,
      "bad key!": true,
    });
    expect(namedTypes).toEqual(["userId:int", "password:string", "badkey:boolean"]);
    expect(JSON.stringify(namedTypes)).not.toContain(secret);

    const longArr = Array.from({ length: 55 }, (_, i) => i);
    const capped = extractParamTypes(longArr);
    expect(capped).toHaveLength(51);
    expect(capped?.[50]).toBe("...(+5)");

    expect(extractPrismaParamsTypes(`["${secret}", 42, true]`)).toEqual([
      "string",
      "int",
      "boolean",
    ]);
    expect(extractPrismaParamsTypes("[]")).toBeUndefined();
    expect(extractPrismaParamsTypes(`not-json-${secret}`)).toEqual(["unparsed"]);

    const argsTypes = extractPrismaArgsTypes({
      where: { email: `alice+${secret}@example.com`, active: true },
      data: { password: secret, age: 30 },
      skip: undefined,
      empty: {},
    });
    expect(argsTypes).toEqual([
      "where.email:string",
      "where.active:boolean",
      "data.password:string",
      "data.age:int",
      "empty:object",
    ]);
    expect(JSON.stringify(argsTypes)).not.toContain(secret);
  });
});

describe("db-tap adapters", () => {
  it("taps pg Promise, callback, QueryConfig, sync throw, pool->client dedupe, and action context", async () => {
    const events: DbQueryEvent[] = [];
    const secret = "pg-secret-value-xyz";
    const opts = {
      captureAll: false,
      slowMs: 50,
      onEvent: (ev: DbQueryEvent) => events.push(ev),
    };

    class MockClient {
      async query(
        textOrConfig: string | { text: string; values?: unknown[] },
        valuesOrCb?: unknown[] | ((err: unknown, res?: unknown) => void),
        cb?: (err: unknown, res?: unknown) => void,
      ): Promise<unknown> {
        const sql =
          typeof textOrConfig === "string" ? textOrConfig : textOrConfig.text;
        const callback =
          typeof valuesOrCb === "function"
            ? valuesOrCb
            : typeof cb === "function"
              ? cb
              : undefined;

        if (sql.includes("SYNC_THROW")) {
          throw Object.assign(new Error("sync pg boom"), { code: "08006" });
        }
        if (sql.includes("SLOW_QUERY")) {
          await new Promise((r) => setTimeout(r, 70));
          const res = { rowCount: 3, rows: [{}, {}, {}] };
          if (callback) {
            callback(null, res);
            return undefined;
          }
          return res;
        }
        if (sql.includes("FAIL_QUERY")) {
          const err = Object.assign(
            new Error(`column "stripe_customer_id" does not exist`),
            { code: "42703" },
          );
          if (callback) {
            callback(err);
            return undefined;
          }
          throw err;
        }
        const ok = { rowCount: 1, rows: [{ id: 1 }] };
        if (callback) {
          callback(null, ok);
          return undefined;
        }
        return ok;
      }
    }

    class MockPool {
      async query(
        textOrConfig: string | { text: string; values?: unknown[] },
        valuesOrCb?: unknown[] | ((err: unknown, res?: unknown) => void),
        cb?: (err: unknown, res?: unknown) => void,
      ): Promise<unknown> {
        const client = new MockClient();
        return client.query(textOrConfig, valuesOrCb, cb);
      }

      async connect(): Promise<MockClient> {
        return new MockClient();
      }
    }

    const pgNs = { Pool: MockPool, Client: MockClient };
    tapPg(pgNs, opts);
    // Re-wrapping must be idempotent.
    tapPg(pgNs, opts);

    const pool = new MockPool();

    // Fast OK query is suppressed when captureAll=false.
    await pool.query("SELECT id FROM users WHERE id = $1", [1]);
    expect(events).toHaveLength(0);

    // Slow query captured, no duplicate from Pool -> Client delegation.
    await runWithActionId("act-pg-1", () =>
      pool.query("SELECT * FROM orders SLOW_QUERY WHERE secret = $1", [secret]),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      engine: "postgres",
      actionId: "act-pg-1",
      paramTypes: ["string"],
      rowCount: 3,
      slow: true,
    });
    expect(JSON.stringify(events[0])).not.toContain(secret);

    // QueryConfig failure captured with error code.
    await expect(
      runWithActionId("act-pg-2", () =>
        pool.query({
          text: "SELECT stripe_customer_id FAIL_QUERY FROM users WHERE email = $1",
          values: [`user-${secret}@example.com`],
        }),
      ),
    ).rejects.toThrow("stripe_customer_id");
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({
      engine: "postgres",
      actionId: "act-pg-2",
      errorCode: "42703",
      paramTypes: ["string"],
    });

    // Callback failure captured via pool.connect() client.
    const checkedOut = await pool.connect();
    await new Promise<void>((resolve) => {
      runWithActionId("act-pg-3", () => {
        void checkedOut.query("FAIL_QUERY cb", [42], (err) => {
          expect(err).toBeTruthy();
          resolve();
        });
      });
    });
    expect(events).toHaveLength(3);
    expect(events[2]).toMatchObject({
      engine: "postgres",
      actionId: "act-pg-3",
      paramTypes: ["int"],
      errorCode: "42703",
    });

    // Sync throw captured.
    await expect(
      checkedOut.query("SYNC_THROW", [true]),
    ).rejects.toThrow("sync pg boom");
    expect(events).toHaveLength(4);
    expect(events[3]?.errorCode).toBe("08006");

    // captureAll records fast OK queries too (fresh unpatched class).
    const allEvents: DbQueryEvent[] = [];
    class MockClientAll {
      async query(_sql: string, _values?: unknown[]) {
        return { rowCount: 1, rows: [{ ok: 1 }] };
      }
    }
    const clientAll = new MockClientAll();
    tapPg(clientAll, {
      captureAll: true,
      slowMs: 500,
      onEvent: (ev) => allEvents.push(ev),
    });
    await clientAll.query("SELECT 1", [99]);
    expect(allEvents).toHaveLength(1);
    expect(allEvents[0]?.paramTypes).toEqual(["int"]);
    expect(allEvents[0]?.slow).toBeUndefined();
  });

  it("taps mock better-sqlite3 prepare errors, bind, run/get/all/iterate, and exec without leaking values", () => {
    const events: DbQueryEvent[] = [];
    const secret = "sqlite-secret-token-abc";

    const mockDb = {
      exec(sql: string) {
        if (sql.includes("BAD_EXEC")) {
          throw Object.assign(new Error("syntax error near BAD_EXEC"), {
            code: "SQLITE_ERROR",
          });
        }
        return this;
      },
      prepare(sql: string) {
        if (sql.includes("NO_SUCH_COLUMN")) {
          throw Object.assign(new Error("no such column: missing_col"), {
            code: "SQLITE_ERROR",
          });
        }
        let bound: unknown[] = [];
        return {
          bind(...args: unknown[]) {
            bound = args;
            return this;
          },
          run(...args: unknown[]) {
            const actual = args.length > 0 ? args : bound;
            if (sql.includes("UNIQUE_FAIL")) {
              throw Object.assign(new Error("UNIQUE constraint failed: users.email"), {
                code: "SQLITE_CONSTRAINT_UNIQUE",
              });
            }
            return { changes: actual.length > 0 ? 1 : 0 };
          },
          get() {
            return { id: 1 };
          },
          all() {
            return [{ id: 1 }, { id: 2 }];
          },
          iterate(..._args: unknown[]) {
            let step = 0;
            return {
              [Symbol.iterator]() {
                return this;
              },
              next() {
                if (step === 0) {
                  step += 1;
                  return { value: { id: 1 }, done: false };
                }
                if (sql.includes("ITER_FAIL")) {
                  throw Object.assign(new Error("database is locked"), {
                    code: "SQLITE_BUSY",
                  });
                }
                return { value: undefined, done: true };
              },
            };
          },
        };
      },
    };

    tapSqlite(mockDb, {
      captureAll: true,
      slowMs: 500,
      onEvent: (ev) => events.push(ev),
    });

    expect(() => mockDb.exec("BAD_EXEC")).toThrow("syntax error");
    expect(() => mockDb.prepare("SELECT NO_SUCH_COLUMN FROM users")).toThrow(
      "no such column",
    );

    const uniqueStmt = mockDb.prepare("INSERT INTO users (email) VALUES (@email) UNIQUE_FAIL");
    expect(() => uniqueStmt.run({ email: `${secret}@example.com` })).toThrow("UNIQUE");

    const boundStmt = mockDb.prepare("UPDATE users SET password = ? WHERE id = ?");
    boundStmt.bind(secret, 42);
    expect(boundStmt.run()).toEqual({ changes: 1 });

    const allRows = mockDb.prepare("SELECT * FROM users").all();
    expect(allRows).toHaveLength(2);

    const iterStmt = mockDb.prepare("SELECT * FROM users ITER_FAIL");
    const it = iterStmt.iterate(secret) as Iterable<{ id: number }>;
    expect(() => {
      for (const _row of it) {
        // consume
      }
    }).toThrow("database is locked");

    expect(events.length).toBe(6);
    expect(events[0]?.errorCode).toBe("SQLITE_ERROR");
    expect(events[1]?.errorCode).toBe("SQLITE_ERROR");
    expect(events[2]?.paramTypes).toEqual(["email:string"]);
    expect(events[3]?.paramTypes).toEqual(["string", "int"]);
    expect(events[4]?.rowCount).toBe(2);
    expect(events[5]?.errorCode).toBe("SQLITE_BUSY");
    expect(events[5]?.paramTypes).toEqual(["string"]);
    expect(JSON.stringify(events)).not.toContain(secret);
  });

  it("taps Prisma $extends + $on('query') without duplicates, preserves $on, and supports $use", async () => {
    const events: DbQueryEvent[] = [];
    const secret = "prisma-secret-pw";

    type QueryListener = (e: { query: string; params: string; duration: number }) => void;
    const listeners: QueryListener[] = [];

    const prisma5 = {
      $on(event: string, cb: QueryListener) {
        if (event === "query") {
          listeners.push(cb);
        }
      },
      $extends(ext: {
        query: {
          $allOperations: (p: {
            model?: string;
            operation: string;
            args: unknown;
            query: (args: unknown) => Promise<unknown>;
          }) => Promise<unknown>;
        };
      }) {
        // Prisma 5/6 extended client omits $on.
        return {
          user: {
            findUnique: (args: unknown) =>
              ext.query.$allOperations({
                model: "User",
                operation: "findUnique",
                args,
                query: async () => {
                  for (const fn of listeners) {
                    fn({
                      query: 'SELECT "id" FROM "User" WHERE "email" = $1',
                      params: JSON.stringify([secret]),
                      duration: 12,
                    });
                  }
                  return { id: 1 };
                },
              }),
            create: (args: unknown) =>
              ext.query.$allOperations({
                model: "User",
                operation: "create",
                args,
                query: async () => {
                  throw Object.assign(new Error("Unique constraint failed"), {
                    code: "P2002",
                  });
                },
              }),
          },
          $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) =>
            ext.query.$allOperations({
              operation: "$queryRaw",
              args: { strings: [...strings], values },
              query: async () => [{ ok: 1 }],
            }),
        };
      },
    };

    const tapped = tapPrisma(prisma5, {
      captureAll: true,
      slowMs: 500,
      onEvent: (ev) => events.push(ev),
    }) as unknown as {
      $on: typeof prisma5.$on;
      user: {
        findUnique: (args: unknown) => Promise<unknown>;
        create: (args: unknown) => Promise<unknown>;
      };
      $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>;
    };

    // $on is preserved onto the extended client.
    expect(typeof tapped.$on).toBe("function");

    await runWithActionId("act-prisma-1", () =>
      tapped.user.findUnique({ where: { email: secret } }),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      engine: "prisma",
      actionId: "act-prisma-1",
      model: "User",
      operation: "findUnique",
      sql: 'SELECT "id" FROM "User" WHERE "email" = $1',
      paramTypes: ["string"],
    });

    await expect(
      tapped.user.create({ data: { email: secret, password: secret } }),
    ).rejects.toThrow("Unique constraint failed");
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({
      engine: "prisma",
      model: "User",
      operation: "create",
      errorCode: "P2002",
      paramTypes: ["data.email:string", "data.password:[REDACTED]"],
    });

    await tapped.$queryRaw`SELECT * FROM "User" WHERE "secret" = ${secret}`;
    expect(events).toHaveLength(3);
    expect(events[2]?.sql).toBe('SELECT * FROM "User" WHERE "secret" =  ?');
    expect(events[2]?.paramTypes).toEqual(["string"]);
    expect(JSON.stringify(events)).not.toContain(secret);

    // Prisma 4 $use fallback when $extends is absent and $on throws.
    const useEvents: DbQueryEvent[] = [];
    const middlewares: Array<
      (
        p: { model?: string; action?: string; args?: unknown },
        next: (p: unknown) => Promise<unknown>,
      ) => Promise<unknown>
    > = [];
    const prisma4 = {
      $on() {
        throw new Error("query event disabled");
      },
      $use(fn: (typeof middlewares)[number]) {
        middlewares.push(fn);
      },
    };
    tapPrisma(prisma4, {
      captureAll: true,
      slowMs: 500,
      onEvent: (ev) => useEvents.push(ev),
    });
    expect(middlewares).toHaveLength(1);
    await middlewares[0]!(
      { model: "Order", action: "findMany", args: { where: { id: 9 } } },
      async () => [{ id: 9 }],
    );
    expect(useEvents).toHaveLength(1);
    expect(useEvents[0]).toMatchObject({
      engine: "prisma",
      model: "Order",
      operation: "findMany",
      rowCount: 1,
      paramTypes: ["where.id:int"],
    });
  });

  it.skipIf(!hasNodeSqlite())(
    "taps real built-in node:sqlite DatabaseSync without leaking bound values",
    async () => {
      const { createRequire } = await import("node:module");
      const req = createRequire(import.meta.url);
      const sqlite = req("node:sqlite") as {
        DatabaseSync: new (filename: string) => {
          exec: (sql: string) => void;
          prepare: (sql: string) => {
            run: (...args: unknown[]) => { changes: number };
            all: (...args: unknown[]) => Array<Record<string, unknown>>;
          };
          close: () => void;
        };
      };

      const events: DbQueryEvent[] = [];
      const secret = "real-node-sqlite-secret-555";
      const db = new sqlite.DatabaseSync(":memory:");
      tapSqlite(db, {
        captureAll: true,
        slowMs: 500,
        onEvent: (ev) => events.push(ev),
      });

      try {
        db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT UNIQUE)");
        const insert = db.prepare("INSERT INTO users (email) VALUES (?)");
        insert.run(secret);
        expect(() => insert.run(secret)).toThrow();
        const rows = db.prepare("SELECT id, email FROM users WHERE email = ?").all(secret);
        expect(rows).toHaveLength(1);
      } finally {
        db.close();
      }

      const failEv = events.find((e) => Boolean(e.error));
      expect(failEv).toBeDefined();
      expect(failEv?.engine).toBe("sqlite");
      expect(failEv?.paramTypes).toEqual(["string"]);
      expect(JSON.stringify(events)).not.toContain(secret);
    },
  );
});

describe("db-tap proxy ingestion and child-process --import preload", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  it("gates db_query ingestion by token, preserves unauthenticated browser ingest, and returns 503 before setTarget()", async () => {
    const tmpDir = createTempDir("xray-db-gate-");
    cleanups.push(() => removeTempDir(tmpDir));

    const upstream = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("upstream-ok");
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const upstreamPort = (upstream.address() as AddressInfo).port;
    cleanups.push(() => new Promise<void>((resolve) => upstream.close(() => resolve())));

    // 1. Disabled proxy rejects db_query with 403.
    const disabledStore = new RingBuffer({ dir: path.join(tmpDir, "disabled") });
    const disabledProxy = await startProxyServer({
      target: `http://127.0.0.1:${upstreamPort}`,
      port: 0,
      store: disabledStore,
    });
    cleanups.push(() => disabledProxy.close());

    const dbPayload = JSON.stringify({
      events: [
        {
          kind: "db_query",
          engine: "postgres",
          sql: "SELECT * FROM users WHERE token = 'sk-proj-secret1234567890'",
          durationMs: 15,
          paramTypes: ["string"],
          error: "permission denied",
          errorCode: "42501",
        },
      ],
    });

    const disabledRes = await fetch(`${disabledProxy.url}/__xray/ingest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: dbPayload,
    });
    expect(disabledRes.status).toBe(403);
    expect(disabledStore.readAll()).toHaveLength(0);

    // 2. Enabled proxy without initial target returns 503 until setTarget().
    const enabledStore = new RingBuffer({ dir: path.join(tmpDir, "enabled") });
    const enabledProxy: ProxyServerHandle = await startProxyServer({
      port: 0,
      store: enabledStore,
      dbTap: true,
    });
    cleanups.push(() => enabledProxy.close());

    expect(enabledProxy.dbTapToken).toBeTruthy();

    const preTargetRes = await fetch(`${enabledProxy.url}/hello`);
    expect(preTargetRes.status).toBe(503);

    enabledProxy.setTarget(`http://127.0.0.1:${upstreamPort}`);
    const postTargetRes = await fetch(`${enabledProxy.url}/hello`);
    expect(postTargetRes.status).toBe(200);
    expect(await postTargetRes.text()).toBe("upstream-ok");

    // Missing / wrong token -> 401.
    const noTokenRes = await fetch(`${enabledProxy.url}/__xray/ingest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: dbPayload,
    });
    expect(noTokenRes.status).toBe(401);

    const badTokenRes = await fetch(`${enabledProxy.url}/__xray/ingest`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Xray-Token": "wrong-token",
      },
      body: dbPayload,
    });
    expect(badTokenRes.status).toBe(401);

    // Browser ui_action still works without token.
    const uiRes = await fetch(`${enabledProxy.url}/__xray/ingest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        events: [
          {
            kind: "ui_action",
            actionId: "a1",
            actionType: "click",
            route: "/pay",
            target: "button#pay",
          },
        ],
      }),
    });
    expect(uiRes.status).toBe(204);

    // Valid token -> 204 and secret redacted pre-disk.
    const okRes = await fetch(`${enabledProxy.url}/__xray/ingest`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Xray-Token": enabledProxy.dbTapToken!,
      },
      body: dbPayload,
    });
    expect(okRes.status).toBe(204);

    const rawFile = fs.readFileSync(enabledStore.filePath, "utf8");
    expect(rawFile).not.toContain("sk-proj-secret1234567890");
    expect(rawFile).toContain("[REDACTED]");
    expect(enabledStore.readAll().some((e) => e.kind === "db_query")).toBe(true);
  });

  it("intercepts pg, better-sqlite3, and @prisma/client via NODE_OPTIONS --import preload and correlates X-Xray-Action", async () => {
    const tmpDir = createTempDir("xray-db-preload-");
    cleanups.push(() => removeTempDir(tmpDir));

    const nmDir = path.join(tmpDir, "node_modules");
    fs.mkdirSync(path.join(nmDir, "pg", "lib"), { recursive: true });
    fs.mkdirSync(path.join(nmDir, "better-sqlite3", "lib"), { recursive: true });
    fs.mkdirSync(path.join(nmDir, "@prisma", "client"), { recursive: true });

    fs.writeFileSync(
      path.join(nmDir, "pg", "package.json"),
      JSON.stringify({ name: "pg", main: "lib/index.js" }),
    );
    fs.writeFileSync(
      path.join(nmDir, "pg", "lib", "index.js"),
      `class Client {
        async query(sql, values) {
          if (String(sql).includes("FAIL_PG")) {
            const err = new Error('ERROR: column "stripe_customer_id" does not exist');
            err.code = "42703";
            throw err;
          }
          return { rowCount: 1, rows: [{ id: 1 }] };
        }
      }
      class Pool {
        async query(sql, values) {
          return new Client().query(sql, values);
        }
        async connect() { return new Client(); }
      }
      module.exports = { Pool, Client };`,
    );

    fs.writeFileSync(
      path.join(nmDir, "better-sqlite3", "package.json"),
      JSON.stringify({ name: "better-sqlite3", main: "lib/index.js" }),
    );
    fs.writeFileSync(
      path.join(nmDir, "better-sqlite3", "lib", "index.js"),
      `function Database() {}
      Database.prototype.exec = function exec() { return this; };
      Database.prototype.prepare = function prepare(sql) {
        return {
          run() {
            if (String(sql).includes("FAIL_SQLITE")) {
              const err = new Error("UNIQUE constraint failed: items.sku");
              err.code = "SQLITE_CONSTRAINT_UNIQUE";
              throw err;
            }
            return { changes: 1 };
          },
          get() { return { ok: 1 }; },
          all() { return []; },
        };
      };
      module.exports = Database;`,
    );

    fs.writeFileSync(
      path.join(nmDir, "@prisma", "client", "package.json"),
      JSON.stringify({ name: "@prisma/client", main: "index.js" }),
    );
    fs.writeFileSync(
      path.join(nmDir, "@prisma", "client", "index.js"),
      `class PrismaClient {
        $on() {}
        $extends(ext) {
          return {
            order: {
              create: (args) => ext.query.$allOperations({
                model: "Order",
                operation: "create",
                args,
                query: async () => {
                  const err = new Error("Unique constraint failed on Order");
                  err.code = "P2002";
                  throw err;
                },
              }),
            },
          };
        }
      }
      module.exports = { PrismaClient };`,
    );

    const secret = "child-proc-raw-secret-999111";
    const appPath = path.join(tmpDir, "app.mjs");
    fs.writeFileSync(
      appPath,
      `import http from "node:http";
      import pg from "pg";
      import Database from "better-sqlite3";
      import { PrismaClient } from "@prisma/client";

      const pool = new pg.Pool();
      const sqlite = new Database(":memory:");
      const prisma = new PrismaClient();

      const server = http.createServer(async (req, res) => {
        if (req.url === "/trigger") {
          try { await pool.query("SELECT stripe_customer_id FAIL_PG FROM users WHERE email = $1", [${JSON.stringify(secret)}]); } catch {}
          try { sqlite.prepare("INSERT INTO items (sku) VALUES (?) FAIL_SQLITE").run(${JSON.stringify(secret)}); } catch {}
          try { await prisma.order.create({ data: { secret: ${JSON.stringify(secret)} } }); } catch {}
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "db failed" }));
          return;
        }
        res.writeHead(200);
        res.end("ok");
      });
      server.listen(0, "127.0.0.1", () => {
        console.log("listening on http://127.0.0.1:" + server.address().port);
      });`,
    );

    const store = new RingBuffer({ dir: path.join(tmpDir, "store") });
    const proxy = await startProxyServer({ port: 0, store, dbTap: true });
    cleanups.push(() => proxy.close());

    const env = buildDbTapChildEnv(process.env, {
      ingestUrl: `${proxy.url}/__xray/ingest`,
      token: proxy.dbTapToken!,
      captureAll: false,
      slowMs: 200,
    });
    // Windows paths with spaces must be percent-encoded as a file:// URL.
    expect(env["NODE_OPTIONS"]).toContain("--import=file:///");
    expect(env["NODE_OPTIONS"]).not.toMatch(/--import=file:\/\/\/[^ ]* batch 1/);

    const runner = startProcessRunner({
      command: [process.execPath, appPath],
      cwd: tmpDir,
      env,
      store,
      passthroughOutput: false,
      excludePorts: [proxy.port],
    });
    cleanups.push(() => runner.stop().then(() => {}));

    const detected = await runner.waitForPort(10_000);
    proxy.setTarget(detected.url);

    store.append({
      id: "ui-preload-1",
      kind: "ui_action",
      ts: Date.now(),
      actionId: "a-preload",
      actionType: "click",
      route: "/checkout",
      target: "button#buy",
    });

    const res = await fetch(`${proxy.url}/trigger`, {
      headers: { "X-Xray-Action": "a-preload" },
    });
    expect(res.status).toBe(500);

    const dbEvents = await waitFor(
      () => {
        const list = store
          .readAll()
          .filter((e): e is DbQueryEvent => e.kind === "db_query");
        return list.length >= 3 ? list : null;
      },
      6000,
    );

    expect(dbEvents.map((e) => e.engine).sort()).toEqual([
      "postgres",
      "prisma",
      "sqlite",
    ]);
    for (const ev of dbEvents) {
      expect(ev.actionId).toBe("a-preload");
    }

    const rawNdjson = fs.readFileSync(store.filePath, "utf8");
    expect(rawNdjson).not.toContain(secret);

    const allEvents = store.readAll();
    const trace = correlateAction(allEvents, { actionId: "a-preload" });
    expect(trace).not.toBeNull();
    const formattedTrace = formatCausalTrace(trace);
    expect(formattedTrace).toContain("[db]");
    expect(formattedTrace).toContain("42703");
    expect(formattedTrace).toContain("SQLITE_CONSTRAINT_UNIQUE");
    expect(formattedTrace).toContain("P2002");

    const errGroups = groupErrors(allEvents, { sinceSeconds: 300 });
    expect(errGroups.groups.filter((g) => g.category === "db")).toHaveLength(3);
    expect(formatErrorGroups(errGroups)).toContain("DB [postgres 42703]");
  }, 20_000);
});
