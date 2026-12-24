import { performance } from "node:perf_hooks";
import {
  getPrismaSqlSlot,
  isEngineActive,
  runWithActiveEngine,
  runWithPrismaSqlSlot,
  getCurrentActionId,
} from "./context.js";
import {
  extractDbError,
  extractParamTypes,
  extractPrismaArgsTypes,
  extractPrismaParamsTypes,
  isPlainObject,
} from "./param-types.js";
import {
  createDbTapReporter,
  getDefaultDbTapReporter,
  type DbTapOptions,
  type DbTapReporter,
} from "./reporter.js";

const PATCHED_SYM = Symbol.for("xray.dbTap.patched");

type PatchedMarker = { [PATCHED_SYM]?: boolean };
type AnyFn = (...args: unknown[]) => unknown;
type AnyRecord = Record<string, unknown>;

function isMarkedPatched(target: unknown): boolean {
  return (
    target !== null &&
    (typeof target === "object" || typeof target === "function") &&
    (target as PatchedMarker)[PATCHED_SYM] === true
  );
}

function markPatched(target: object | AnyFn): void {
  try {
    Object.defineProperty(target, PATCHED_SYM, {
      value: true,
      enumerable: false,
      configurable: true,
    });
  } catch {
    // Ignore frozen/sealed objects.
  }
}

function resolveReporter(options?: DbTapOptions): DbTapReporter {
  if (options === undefined || Object.keys(options).length === 0) {
    return getDefaultDbTapReporter();
  }
  return createDbTapReporter(options);
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function getPgRowCount(result: unknown): number | undefined {
  if (result === null || typeof result !== "object") {
    return undefined;
  }
  const count = (result as AnyRecord)["rowCount"];
  return typeof count === "number" && Number.isFinite(count) && count >= 0
    ? count
    : undefined;
}

function getSqliteRowCount(result: unknown): number | undefined {
  if (Array.isArray(result)) {
    return result.length;
  }
  if (result !== null && typeof result === "object") {
    const changes = (result as AnyRecord)["changes"];
    if (typeof changes === "number" && Number.isFinite(changes) && changes >= 0) {
      return changes;
    }
    return 1;
  }
  if (result === undefined) {
    return 0;
  }
  return undefined;
}

function parsePgQueryArgs(args: unknown[]): {
  skip: boolean;
  sql: string;
  paramTypes?: string[];
  callbackIndex: number;
} {
  const first = args[0];
  if (first === null || first === undefined) {
    return { skip: true, sql: "", callbackIndex: -1 };
  }

  const lastIdx = args.length - 1;
  const callbackIndex =
    lastIdx >= 1 && typeof args[lastIdx] === "function" ? lastIdx : -1;

  if (typeof first === "object") {
    const config = first as AnyRecord;
    // Cursor / QueryStream submittables are handled outside normal query/result flow.
    if (typeof config["submit"] === "function") {
      return { skip: true, sql: "", callbackIndex };
    }
    const sql = typeof config["text"] === "string" ? config["text"] : "";
    const paramTypes = extractParamTypes(config["values"]);
    return {
      skip: sql.trim().length === 0,
      sql,
      ...(paramTypes !== undefined ? { paramTypes } : {}),
      callbackIndex,
    };
  }

  if (typeof first === "string") {
    const second = args[1];
    const values = Array.isArray(second) ? second : undefined;
    const paramTypes = extractParamTypes(values);
    return {
      skip: first.trim().length === 0,
      sql: first,
      ...(paramTypes !== undefined ? { paramTypes } : {}),
      callbackIndex,
    };
  }

  return { skip: true, sql: "", callbackIndex };
}

function patchPgTarget(target: object, options?: DbTapOptions): void {
  if (isMarkedPatched(target)) {
    return;
  }
  const obj = target as AnyRecord;
  if (typeof obj["query"] !== "function" && typeof obj["connect"] !== "function") {
    return;
  }
  markPatched(target);

  if (typeof obj["query"] === "function") {
    const origQuery = obj["query"] as AnyFn;
    obj["query"] = function xrayPgQuery(this: unknown, ...args: unknown[]): unknown {
      if (isEngineActive("postgres")) {
        return origQuery.apply(this, args);
      }

      const parsed = parsePgQueryArgs(args);
      if (parsed.skip) {
        return origQuery.apply(this, args);
      }

      const reporter = resolveReporter(options);
      const startTs = Date.now();
      const perfStart = performance.now();
      const actionId = getCurrentActionId();

      const recordOutcome = (err: unknown, hasErr: boolean, result?: unknown): void => {
        const endTs = Date.now();
        const durationMs = performance.now() - perfStart;
        const dbErr = hasErr ? extractDbError(err) : undefined;
        const rowCount = hasErr ? undefined : getPgRowCount(result);

        reporter.record({
          engine: "postgres",
          sql: parsed.sql,
          ...(parsed.paramTypes !== undefined ? { paramTypes: parsed.paramTypes } : {}),
          durationMs,
          startTs,
          endTs,
          ...(actionId !== undefined ? { actionId } : {}),
          ...(dbErr !== undefined ? { error: dbErr.message } : {}),
          ...(dbErr?.code !== undefined ? { errorCode: dbErr.code } : {}),
          ...(rowCount !== undefined ? { rowCount } : {}),
        });
      };

      if (parsed.callbackIndex >= 0) {
        const origCallback = args[parsed.callbackIndex] as AnyFn;
        let called = false;
        const wrappedArgs = args.slice();
        wrappedArgs[parsed.callbackIndex] = function xrayPgCallback(
          this: unknown,
          err: unknown,
          res?: unknown,
        ): unknown {
          if (!called) {
            called = true;
            recordOutcome(err, err !== null && err !== undefined, res);
          }
          return origCallback.apply(this, arguments as unknown as unknown[]);
        };

        return runWithActiveEngine("postgres", () => {
          try {
            return origQuery.apply(this, wrappedArgs);
          } catch (err) {
            if (!called) {
              called = true;
              recordOutcome(err, true);
            }
            throw err;
          }
        });
      }

      return runWithActiveEngine("postgres", () => {
        let result: unknown;
        try {
          result = origQuery.apply(this, args);
        } catch (err) {
          recordOutcome(err, true);
          throw err;
        }

        if (isThenable(result)) {
          return result.then(
            (res: unknown) => {
              recordOutcome(undefined, false, res);
              return res;
            },
            (err: unknown) => {
              recordOutcome(err, true);
              throw err;
            },
          );
        }

        recordOutcome(undefined, false, result);
        return result;
      });
    };
  }

  if (typeof obj["connect"] === "function") {
    const origConnect = obj["connect"] as AnyFn;
    obj["connect"] = function xrayPgConnect(this: unknown, ...args: unknown[]): unknown {
      const lastIdx = args.length - 1;
      if (lastIdx >= 0 && typeof args[lastIdx] === "function") {
        const origCb = args[lastIdx] as AnyFn;
        const wrappedArgs = args.slice();
        wrappedArgs[lastIdx] = function xrayPgConnectCallback(
          this: unknown,
          err: unknown,
          client: unknown,
          release: unknown,
        ): unknown {
          if (!err && client !== null && typeof client === "object") {
            patchPgTarget(client, options);
          }
          return origCb.call(this, err, client, release);
        };
        return origConnect.apply(this, wrappedArgs);
      }

      const result = origConnect.apply(this, args);
      if (isThenable(result)) {
        return result.then((client: unknown) => {
          if (client !== null && typeof client === "object") {
            patchPgTarget(client, options);
          }
          return client;
        });
      }
      return result;
    };
  }
}

export function tapPg<T extends object>(target: T, options?: DbTapOptions): T {
  const rec = target as AnyRecord;
  const poolCtor = rec["Pool"] as { prototype?: object } | undefined;
  const clientCtor = rec["Client"] as { prototype?: object } | undefined;
  const isModuleNamespace =
    (poolCtor?.prototype !== undefined &&
      typeof (poolCtor.prototype as AnyRecord)["query"] === "function") ||
    (clientCtor?.prototype !== undefined &&
      typeof (clientCtor.prototype as AnyRecord)["query"] === "function");

  if (isModuleNamespace) {
    if (poolCtor?.prototype) {
      patchPgTarget(poolCtor.prototype, options);
    }
    if (clientCtor?.prototype) {
      patchPgTarget(clientCtor.prototype, options);
    }
    return target;
  }

  patchPgTarget(target, options);
  return target;
}

export function patchPgModule<T extends object>(exportsObj: T, options?: DbTapOptions): T {
  return tapPg(exportsObj, options);
}

function extractSqliteCallParamTypes(
  args: unknown[],
  boundParamTypes: string[] | undefined,
): string[] | undefined {
  if (args.length === 0) {
    return boundParamTypes;
  }
  if (args.length === 1 && (Array.isArray(args[0]) || isPlainObject(args[0]))) {
    return extractParamTypes(args[0]);
  }
  return extractParamTypes(args);
}

function wrapSqliteStatement(
  stmt: unknown,
  sql: string,
  options?: DbTapOptions,
): unknown {
  if (stmt === null || typeof stmt !== "object" || isMarkedPatched(stmt)) {
    return stmt;
  }
  markPatched(stmt);

  const stmtObj = stmt as AnyRecord;
  let boundParamTypes: string[] | undefined;

  if (typeof stmtObj["bind"] === "function") {
    const origBind = stmtObj["bind"] as AnyFn;
    stmtObj["bind"] = function xraySqliteBind(this: unknown, ...args: unknown[]): unknown {
      boundParamTypes = extractSqliteCallParamTypes(args, undefined);
      return origBind.apply(this, args);
    };
  }

  for (const method of ["run", "get", "all"] as const) {
    if (typeof stmtObj[method] !== "function") {
      continue;
    }
    const origMethod = stmtObj[method] as AnyFn;
    stmtObj[method] = function xraySqliteStmtMethod(
      this: unknown,
      ...args: unknown[]
    ): unknown {
      if (isEngineActive("sqlite")) {
        return origMethod.apply(this, args);
      }

      const paramTypes = extractSqliteCallParamTypes(args, boundParamTypes);
      const reporter = resolveReporter(options);
      const startTs = Date.now();
      const perfStart = performance.now();
      const actionId = getCurrentActionId();

      return runWithActiveEngine("sqlite", () => {
        try {
          const result = origMethod.apply(this, args);
          const endTs = Date.now();
          const durationMs = performance.now() - perfStart;
          const rowCount = getSqliteRowCount(result);
          reporter.record({
            engine: "sqlite",
            sql,
            ...(paramTypes !== undefined ? { paramTypes } : {}),
            durationMs,
            startTs,
            endTs,
            ...(actionId !== undefined ? { actionId } : {}),
            ...(rowCount !== undefined ? { rowCount } : {}),
          });
          return result;
        } catch (err) {
          const endTs = Date.now();
          const durationMs = performance.now() - perfStart;
          const dbErr = extractDbError(err);
          reporter.record({
            engine: "sqlite",
            sql,
            ...(paramTypes !== undefined ? { paramTypes } : {}),
            durationMs,
            startTs,
            endTs,
            ...(actionId !== undefined ? { actionId } : {}),
            error: dbErr.message,
            ...(dbErr.code !== undefined ? { errorCode: dbErr.code } : {}),
          });
          throw err;
        }
      });
    };
  }

  if (typeof stmtObj["iterate"] === "function") {
    const origIterate = stmtObj["iterate"] as AnyFn;
    stmtObj["iterate"] = function xraySqliteIterate(
      this: unknown,
      ...args: unknown[]
    ): unknown {
      if (isEngineActive("sqlite")) {
        return origIterate.apply(this, args);
      }

      const paramTypes = extractSqliteCallParamTypes(args, boundParamTypes);
      const reporter = resolveReporter(options);
      const startTs = Date.now();
      const perfStart = performance.now();
      const actionId = getCurrentActionId();

      let iter: unknown;
      try {
        iter = runWithActiveEngine("sqlite", () => origIterate.apply(this, args));
      } catch (err) {
        const dbErr = extractDbError(err);
        reporter.record({
          engine: "sqlite",
          sql,
          ...(paramTypes !== undefined ? { paramTypes } : {}),
          durationMs: performance.now() - perfStart,
          startTs,
          endTs: Date.now(),
          ...(actionId !== undefined ? { actionId } : {}),
          error: dbErr.message,
          ...(dbErr.code !== undefined ? { errorCode: dbErr.code } : {}),
        });
        throw err;
      }

      if (iter === null || typeof iter !== "object") {
        return iter;
      }
      const iterObj = iter as AnyRecord;
      if (typeof iterObj["next"] !== "function") {
        return iter;
      }

      const origNext = iterObj["next"] as AnyFn;
      let finished = false;
      let rowCount = 0;

      const finish = (err?: unknown, hasErr = false): void => {
        if (finished) {
          return;
        }
        finished = true;
        const dbErr = hasErr ? extractDbError(err) : undefined;
        reporter.record({
          engine: "sqlite",
          sql,
          ...(paramTypes !== undefined ? { paramTypes } : {}),
          durationMs: performance.now() - perfStart,
          startTs,
          endTs: Date.now(),
          ...(actionId !== undefined ? { actionId } : {}),
          ...(dbErr !== undefined ? { error: dbErr.message } : {}),
          ...(dbErr?.code !== undefined ? { errorCode: dbErr.code } : {}),
          ...(!hasErr ? { rowCount } : {}),
        });
      };

      iterObj["next"] = function xraySqliteNext(this: unknown, ...nextArgs: unknown[]) {
        try {
          const step = origNext.apply(this, nextArgs) as IteratorResult<unknown>;
          if (step.done) {
            finish(undefined, false);
          } else {
            rowCount += 1;
          }
          return step;
        } catch (err) {
          finish(err, true);
          throw err;
        }
      };

      if (typeof iterObj["return"] === "function") {
        const origReturn = iterObj["return"] as AnyFn;
        iterObj["return"] = function xraySqliteReturn(
          this: unknown,
          ...retArgs: unknown[]
        ) {
          finish(undefined, false);
          return origReturn.apply(this, retArgs);
        };
      }

      if (typeof iterObj["throw"] === "function") {
        const origThrow = iterObj["throw"] as AnyFn;
        iterObj["throw"] = function xraySqliteThrow(
          this: unknown,
          ...throwArgs: unknown[]
        ) {
          finish(throwArgs[0], true);
          return origThrow.apply(this, throwArgs);
        };
      }

      if (typeof iterObj[Symbol.iterator as unknown as string] !== "function") {
        iterObj[Symbol.iterator as unknown as string] = function () {
          return this;
        };
      }

      return iter;
    };
  }

  return stmt;
}

export function tapSqlite<T extends object>(target: T, options?: DbTapOptions): T {
  if (isMarkedPatched(target)) {
    return target;
  }

  const obj = target as AnyRecord;
  if (typeof obj["exec"] !== "function" && typeof obj["prepare"] !== "function") {
    return target;
  }
  markPatched(target);

  if (typeof obj["exec"] === "function") {
    const origExec = obj["exec"] as AnyFn;
    obj["exec"] = function xraySqliteExec(this: unknown, ...args: unknown[]): unknown {
      if (isEngineActive("sqlite")) {
        return origExec.apply(this, args);
      }

      const sql = typeof args[0] === "string" ? args[0] : "";
      const reporter = resolveReporter(options);
      const startTs = Date.now();
      const perfStart = performance.now();
      const actionId = getCurrentActionId();

      return runWithActiveEngine("sqlite", () => {
        try {
          const result = origExec.apply(this, args);
          reporter.record({
            engine: "sqlite",
            sql,
            durationMs: performance.now() - perfStart,
            startTs,
            endTs: Date.now(),
            ...(actionId !== undefined ? { actionId } : {}),
          });
          return result;
        } catch (err) {
          const dbErr = extractDbError(err);
          reporter.record({
            engine: "sqlite",
            sql,
            durationMs: performance.now() - perfStart,
            startTs,
            endTs: Date.now(),
            ...(actionId !== undefined ? { actionId } : {}),
            error: dbErr.message,
            ...(dbErr.code !== undefined ? { errorCode: dbErr.code } : {}),
          });
          throw err;
        }
      });
    };
  }

  if (typeof obj["prepare"] === "function") {
    const origPrepare = obj["prepare"] as AnyFn;
    obj["prepare"] = function xraySqlitePrepare(
      this: unknown,
      ...args: unknown[]
    ): unknown {
      const sql = typeof args[0] === "string" ? args[0] : "";
      const startTs = Date.now();
      const perfStart = performance.now();
      const actionId = getCurrentActionId();

      try {
        const stmt = origPrepare.apply(this, args);
        return wrapSqliteStatement(stmt, sql, options);
      } catch (err) {
        if (!isEngineActive("sqlite")) {
          const reporter = resolveReporter(options);
          const dbErr = extractDbError(err);
          reporter.record({
            engine: "sqlite",
            sql,
            durationMs: performance.now() - perfStart,
            startTs,
            endTs: Date.now(),
            ...(actionId !== undefined ? { actionId } : {}),
            error: dbErr.message,
            ...(dbErr.code !== undefined ? { errorCode: dbErr.code } : {}),
          });
        }
        throw err;
      }
    };
  }

  return target;
}

export function patchBetterSqlite3Module<T>(
  exportsObj: T,
  options?: DbTapOptions,
): T {
  if (typeof exportsObj === "function" && exportsObj.prototype) {
    tapSqlite(exportsObj.prototype as object, options);
  } else if (exportsObj !== null && typeof exportsObj === "object") {
    const rec = exportsObj as AnyRecord;
    const def = rec["default"];
    if (typeof def === "function" && def.prototype) {
      tapSqlite(def.prototype as object, options);
    } else if (typeof rec["prototype"] === "object" && rec["prototype"] !== null) {
      tapSqlite(rec["prototype"] as object, options);
    }
  }
  return exportsObj;
}

export function patchNodeSqliteModule<T>(
  exportsObj: T,
  options?: DbTapOptions,
): T {
  if (exportsObj !== null && typeof exportsObj === "object") {
    const rec = exportsObj as AnyRecord;
    const dbSync = rec["DatabaseSync"];
    if (typeof dbSync === "function" && dbSync.prototype) {
      tapSqlite(dbSync.prototype as object, options);
    }
  }
  return exportsObj;
}

function formatPrismaQueryFallback(
  model: string | undefined,
  operation: string,
  args: unknown,
): { sql: string; paramTypes?: string[] } {
  if (operation === "$queryRaw" || operation === "$executeRaw") {
    if (isPlainObject(args) && Array.isArray(args["strings"])) {
      const strings = args["strings"] as unknown[];
      const sql = strings.map((s) => String(s)).join(" ? ");
      const paramTypes = extractParamTypes(args["values"]);
      return {
        sql,
        ...(paramTypes !== undefined ? { paramTypes } : {}),
      };
    }
    if (Array.isArray(args) && Array.isArray(args[0])) {
      const strings = args[0] as unknown[];
      const sql = strings.map((s) => String(s)).join(" ? ");
      const values = args.slice(1);
      const paramTypes = extractParamTypes(values);
      return {
        sql,
        ...(paramTypes !== undefined ? { paramTypes } : {}),
      };
    }
  }

  if (operation === "$queryRawUnsafe" || operation === "$executeRawUnsafe") {
    if (Array.isArray(args) && typeof args[0] === "string") {
      const paramTypes = extractParamTypes(args.slice(1));
      return {
        sql: args[0],
        ...(paramTypes !== undefined ? { paramTypes } : {}),
      };
    }
    if (isPlainObject(args) && typeof args["query"] === "string") {
      const paramTypes = extractParamTypes(args["parameters"] ?? args["values"]);
      return {
        sql: args["query"],
        ...(paramTypes !== undefined ? { paramTypes } : {}),
      };
    }
  }

  const sql = model ? `Prisma ${model}.${operation}` : `Prisma ${operation}`;
  const paramTypes = extractPrismaArgsTypes(args);
  return {
    sql,
    ...(paramTypes !== undefined ? { paramTypes } : {}),
  };
}

export function tapPrisma<T extends object>(prisma: T, options?: DbTapOptions): T {
  if (isMarkedPatched(prisma)) {
    return prisma;
  }

  const obj = prisma as AnyRecord;
  const origOn = typeof obj["$on"] === "function" ? (obj["$on"] as AnyFn) : undefined;
  const hasExtends = typeof obj["$extends"] === "function";
  const hasUse = typeof obj["$use"] === "function";

  if (!origOn && !hasExtends && !hasUse) {
    return prisma;
  }

  const reporter = resolveReporter(options);

  if (origOn) {
    try {
      origOn.call(prisma, "query", (event: unknown) => {
        if (event === null || typeof event !== "object") {
          return;
        }
        const rec = event as AnyRecord;
        const sql = typeof rec["query"] === "string" ? rec["query"] : "";
        const paramTypes = extractPrismaParamsTypes(rec["params"]);
        const slot = getPrismaSqlSlot();
        if (slot) {
          if (sql.trim().length > 0) {
            slot.sql = sql;
          }
          if (paramTypes !== undefined) {
            slot.paramTypes = paramTypes;
          }
          slot.captured = true;
          return;
        }
        if (sql.trim().length > 0) {
          const duration =
            typeof rec["duration"] === "number" && Number.isFinite(rec["duration"])
              ? rec["duration"]
              : 0;
          const actionId = getCurrentActionId();
          reporter.record({
            engine: "prisma",
            sql,
            ...(paramTypes !== undefined ? { paramTypes } : {}),
            durationMs: duration,
            ...(actionId !== undefined ? { actionId } : {}),
          });
        }
      });
    } catch {
      // Query event logging may not be enabled on this PrismaClient instance.
    }
  }

  if (hasExtends) {
    markPatched(prisma);
    const origExtends = obj["$extends"] as AnyFn;
    const extended = origExtends.call(prisma, {
      name: "xray-db-tap",
      query: {
        async $allOperations(params: {
          model?: string;
          operation: string;
          args: unknown;
          query: (args: unknown) => Promise<unknown>;
        }): Promise<unknown> {
          const model =
            typeof params.model === "string" && params.model.length > 0
              ? params.model
              : undefined;
          const operation =
            typeof params.operation === "string" ? params.operation : "query";
          const fallback = formatPrismaQueryFallback(model, operation, params.args);
          const slot: { sql?: string; paramTypes?: string[]; captured?: boolean } = {};
          const startTs = Date.now();
          const perfStart = performance.now();
          const actionId = getCurrentActionId();

          try {
            const res = await runWithPrismaSqlSlot(slot, () =>
              params.query(params.args),
            );
            const sql = slot.sql ?? fallback.sql;
            const paramTypes = slot.paramTypes ?? fallback.paramTypes;
            const rowCount = Array.isArray(res) ? res.length : undefined;
            reporter.record({
              engine: "prisma",
              sql,
              ...(paramTypes !== undefined ? { paramTypes } : {}),
              durationMs: performance.now() - perfStart,
              startTs,
              endTs: Date.now(),
              ...(actionId !== undefined ? { actionId } : {}),
              ...(model !== undefined ? { model } : {}),
              operation,
              ...(rowCount !== undefined ? { rowCount } : {}),
            });
            return res;
          } catch (err) {
            const dbErr = extractDbError(err);
            const sql = slot.sql ?? fallback.sql;
            const paramTypes = slot.paramTypes ?? fallback.paramTypes;
            reporter.record({
              engine: "prisma",
              sql,
              ...(paramTypes !== undefined ? { paramTypes } : {}),
              durationMs: performance.now() - perfStart,
              startTs,
              endTs: Date.now(),
              ...(actionId !== undefined ? { actionId } : {}),
              ...(model !== undefined ? { model } : {}),
              operation,
              error: dbErr.message,
              ...(dbErr.code !== undefined ? { errorCode: dbErr.code } : {}),
            });
            throw err;
          }
        },
      },
    }) as T;

    if (extended !== null && typeof extended === "object") {
      markPatched(extended);
      const extObj = extended as AnyRecord;
      if (origOn && typeof extObj["$on"] !== "function") {
        try {
          Object.defineProperty(extObj, "$on", {
            value: origOn.bind(prisma),
            enumerable: false,
            configurable: true,
          });
        } catch {
          // Ignore if extended client is sealed/frozen.
        }
      }
      return extended;
    }
    return prisma;
  }

  if (hasUse) {
    markPatched(prisma);
    const origUse = obj["$use"] as AnyFn;
    origUse.call(
      prisma,
      async (
        params: { model?: string; action?: string; args?: unknown },
        next: (p: unknown) => Promise<unknown>,
      ): Promise<unknown> => {
        const model =
          typeof params.model === "string" && params.model.length > 0
            ? params.model
            : undefined;
        const operation =
          typeof params.action === "string" ? params.action : "query";
        const fallback = formatPrismaQueryFallback(model, operation, params.args);
        const slot: { sql?: string; paramTypes?: string[]; captured?: boolean } = {};
        const startTs = Date.now();
        const perfStart = performance.now();
        const actionId = getCurrentActionId();

        try {
          const res = await runWithPrismaSqlSlot(slot, () => next(params));
          const sql = slot.sql ?? fallback.sql;
          const paramTypes = slot.paramTypes ?? fallback.paramTypes;
          const rowCount = Array.isArray(res) ? res.length : undefined;
          reporter.record({
            engine: "prisma",
            sql,
            ...(paramTypes !== undefined ? { paramTypes } : {}),
            durationMs: performance.now() - perfStart,
            startTs,
            endTs: Date.now(),
            ...(actionId !== undefined ? { actionId } : {}),
            ...(model !== undefined ? { model } : {}),
            operation,
            ...(rowCount !== undefined ? { rowCount } : {}),
          });
          return res;
        } catch (err) {
          const dbErr = extractDbError(err);
          const sql = slot.sql ?? fallback.sql;
          const paramTypes = slot.paramTypes ?? fallback.paramTypes;
          reporter.record({
            engine: "prisma",
            sql,
            ...(paramTypes !== undefined ? { paramTypes } : {}),
            durationMs: performance.now() - perfStart,
            startTs,
            endTs: Date.now(),
            ...(actionId !== undefined ? { actionId } : {}),
            ...(model !== undefined ? { model } : {}),
            operation,
            error: dbErr.message,
            ...(dbErr.code !== undefined ? { errorCode: dbErr.code } : {}),
          });
          throw err;
        }
      },
    );
    return prisma;
  }

  markPatched(prisma);
  return prisma;
}

export function patchPrismaModule<T>(exportsObj: T, options?: DbTapOptions): T {
  if (exportsObj === null || typeof exportsObj !== "object") {
    return exportsObj;
  }
  const rec = exportsObj as AnyRecord;
  const origCtor = rec["PrismaClient"];
  if (typeof origCtor !== "function" || isMarkedPatched(origCtor)) {
    return exportsObj;
  }

  const wrappedCtor = new Proxy(origCtor as new (...args: unknown[]) => object, {
    construct(target, args, newTarget) {
      const instance = Reflect.construct(target, args, newTarget) as object;
      return tapPrisma(instance, options);
    },
  });
  markPatched(wrappedCtor);

  const desc = Object.getOwnPropertyDescriptor(exportsObj, "PrismaClient");
  if (desc && desc.writable) {
    try {
      rec["PrismaClient"] = wrappedCtor;
      return exportsObj;
    } catch {
      // Fall through to defineProperty / clone.
    }
  }
  if (desc && desc.configurable) {
    try {
      Object.defineProperty(exportsObj, "PrismaClient", {
        value: wrappedCtor,
        enumerable: desc.enumerable ?? true,
        configurable: true,
        writable: true,
      });
      return exportsObj;
    } catch {
      // Fall through to shallow clone.
    }
  }

  const clone = Object.create(Object.getPrototypeOf(exportsObj)) as AnyRecord;
  for (const key of Reflect.ownKeys(exportsObj)) {
    if (key === "PrismaClient") {
      Object.defineProperty(clone, key, {
        value: wrappedCtor,
        enumerable: true,
        configurable: true,
        writable: true,
      });
      continue;
    }
    const keyDesc = Object.getOwnPropertyDescriptor(exportsObj, key);
    if (keyDesc) {
      Object.defineProperty(clone, key, keyDesc);
    }
  }
  return clone as T;
}
