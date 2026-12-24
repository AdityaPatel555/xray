import { AsyncLocalStorage } from "node:async_hooks";
import http from "node:http";
import https from "node:https";
import type { DbEngine } from "../types.js";

const ACTION_CTX_SYM = Symbol.for("xray.dbTap.actionContext");
const ACTIVE_ENGINES_SYM = Symbol.for("xray.dbTap.activeEngines");
const PRISMA_SLOT_SYM = Symbol.for("xray.dbTap.prismaSqlSlot");
const HTTP_HOOK_SYM = Symbol.for("xray.dbTap.httpHookInstalled");
const EMIT_WRAPPED_SYM = Symbol.for("xray.dbTap.emitWrapped");

export interface PrismaSqlSlot {
  sql?: string;
  paramTypes?: string[];
  captured?: boolean;
}

type GlobalStores = Record<PropertyKey, unknown>;

function getActionStorage(): AsyncLocalStorage<string> {
  const g = globalThis as GlobalStores;
  let store = g[ACTION_CTX_SYM] as AsyncLocalStorage<string> | undefined;
  if (!store) {
    store = new AsyncLocalStorage<string>();
    g[ACTION_CTX_SYM] = store;
  }
  return store;
}

function getActiveEnginesStorage(): AsyncLocalStorage<Set<DbEngine>> {
  const g = globalThis as GlobalStores;
  let store = g[ACTIVE_ENGINES_SYM] as AsyncLocalStorage<Set<DbEngine>> | undefined;
  if (!store) {
    store = new AsyncLocalStorage<Set<DbEngine>>();
    g[ACTIVE_ENGINES_SYM] = store;
  }
  return store;
}

function getPrismaSlotStorage(): AsyncLocalStorage<PrismaSqlSlot> {
  const g = globalThis as GlobalStores;
  let store = g[PRISMA_SLOT_SYM] as AsyncLocalStorage<PrismaSqlSlot> | undefined;
  if (!store) {
    store = new AsyncLocalStorage<PrismaSqlSlot>();
    g[PRISMA_SLOT_SYM] = store;
  }
  return store;
}

export function getCurrentActionId(): string | undefined {
  return getActionStorage().getStore();
}

export function runWithActionId<T>(actionId: string, fn: () => T): T {
  const trimmed = actionId.trim();
  if (trimmed.length === 0) {
    return fn();
  }
  return getActionStorage().run(trimmed.slice(0, 64), fn);
}

export function isEngineActive(engine: DbEngine): boolean {
  const set = getActiveEnginesStorage().getStore();
  return set !== undefined && set.has(engine);
}

export function runWithActiveEngine<T>(engine: DbEngine, fn: () => T): T {
  const storage = getActiveEnginesStorage();
  const prev = storage.getStore();
  if (prev?.has(engine)) {
    return fn();
  }
  const next = new Set<DbEngine>(prev);
  next.add(engine);
  return storage.run(next, fn);
}

export function getPrismaSqlSlot(): PrismaSqlSlot | undefined {
  return getPrismaSlotStorage().getStore();
}

export function runWithPrismaSqlSlot<T>(slot: PrismaSqlSlot, fn: () => T): T {
  return getPrismaSlotStorage().run(slot, fn);
}

function extractRequestActionId(req: unknown): string | undefined {
  if (req === null || typeof req !== "object") {
    return undefined;
  }
  const headers = (req as { headers?: unknown }).headers;
  if (headers === null || typeof headers !== "object") {
    return undefined;
  }
  const raw = (headers as Record<string, unknown>)["x-xray-action"];
  const candidate = Array.isArray(raw) ? raw[0] : raw;
  if (typeof candidate !== "string") {
    return undefined;
  }
  const trimmed = candidate.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  return trimmed.slice(0, 64);
}

function bindEmitterToActionId(emitter: unknown, actionId: string): void {
  if (emitter === null || typeof emitter !== "object") {
    return;
  }
  const rec = emitter as Record<PropertyKey, unknown>;
  if (rec[EMIT_WRAPPED_SYM] === true || typeof rec["emit"] !== "function") {
    return;
  }
  try {
    Object.defineProperty(rec, EMIT_WRAPPED_SYM, {
      value: true,
      enumerable: false,
      configurable: true,
    });
  } catch {
    return;
  }
  const origEmit = rec["emit"] as (...args: unknown[]) => boolean;
  rec["emit"] = function xrayBoundEmit(
    this: unknown,
    ...args: unknown[]
  ): boolean {
    const storage = getActionStorage();
    if (storage.getStore() !== undefined) {
      return origEmit.apply(this, args);
    }
    return storage.run(actionId, () => origEmit.apply(this, args));
  };
}

function wrapServerPrototypeEmit(proto: { emit: (...args: unknown[]) => boolean }): void {
  const origEmit = proto.emit;
  proto.emit = function xrayActionContextEmit(
    this: unknown,
    ...args: unknown[]
  ): boolean {
    if (args[0] === "request" && args.length >= 2) {
      let actionId: string | undefined;
      try {
        actionId = extractRequestActionId(args[1]);
      } catch {
        actionId = undefined;
      }
      if (actionId !== undefined) {
        bindEmitterToActionId(args[1], actionId);
        bindEmitterToActionId(args[2], actionId);
        return getActionStorage().run(actionId, () =>
          origEmit.apply(this, args),
        );
      }
    }
    return origEmit.apply(this, args);
  };
}

export function installHttpActionContextHook(): void {
  const g = globalThis as GlobalStores;
  if (g[HTTP_HOOK_SYM] === true) {
    return;
  }
  g[HTTP_HOOK_SYM] = true;

  try {
    wrapServerPrototypeEmit(
      http.Server.prototype as unknown as { emit: (...args: unknown[]) => boolean },
    );
  } catch {
    // Ignore prototype wrap errors in restricted environments.
  }

  try {
    wrapServerPrototypeEmit(
      https.Server.prototype as unknown as { emit: (...args: unknown[]) => boolean },
    );
  } catch {
    // Ignore prototype wrap errors in restricted environments.
  }
}
