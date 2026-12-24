import { createRequire } from "node:module";
import {
  patchBetterSqlite3Module,
  patchNodeSqliteModule,
  patchPgModule,
  patchPrismaModule,
} from "./adapters.js";
import { installHttpActionContextHook } from "./context.js";
import { getDefaultDbTapReporter } from "./reporter.js";

const PRELOAD_INSTALLED_SYM = Symbol.for("xray.dbTap.preloadInstalled");

const PG_PATH_RE = /(?:^|\/)node_modules\/pg(?:\/lib)?\/index\.c?js$/i;
const BETTER_SQLITE3_PATH_RE =
  /(?:^|\/)node_modules\/better-sqlite3(?:\/lib)?\/index\.c?js$/i;
const PRISMA_PATH_RE =
  /(?:^|\/)node_modules\/(?:@prisma\/client|\.prisma\/client)\/(?:index|default)\.c?js$/i;

function normalizeRequestPath(request: string): string {
  return request.replace(/\\/g, "/");
}

function installPreload(): void {
  const g = globalThis as Record<PropertyKey, unknown>;
  if (g[PRELOAD_INSTALLED_SYM] === true) {
    return;
  }

  const ingestUrl = process.env["XRAY_INGEST_URL"]?.trim();
  if (!ingestUrl) {
    return;
  }

  g[PRELOAD_INSTALLED_SYM] = true;

  installHttpActionContextHook();
  getDefaultDbTapReporter();

  const req = createRequire(import.meta.url);
  const moduleMod = req("node:module") as {
    _load?: (request: string, parent: unknown, isMain: boolean) => unknown;
    registerHooks?: (hooks: {
      load?: (
        url: string,
        context: unknown,
        nextLoad: (url: string, context: unknown) => unknown,
      ) => unknown;
    }) => unknown;
  };

  let nodeSqlitePatched = false;

  if (typeof moduleMod._load === "function") {
    const origLoad = moduleMod._load;
    moduleMod._load = function xrayDbTapLoad(
      this: unknown,
      request: string,
      parent: unknown,
      isMain: boolean,
    ): unknown {
      const exported = origLoad.call(this, request, parent, isMain);
      if (typeof request !== "string" || exported === null || exported === undefined) {
        return exported;
      }

      try {
        const norm = normalizeRequestPath(request);
        if (request === "pg" || PG_PATH_RE.test(norm)) {
          if (typeof exported === "object") {
            return patchPgModule(exported as object);
          }
          return exported;
        }
        if (request === "better-sqlite3" || BETTER_SQLITE3_PATH_RE.test(norm)) {
          return patchBetterSqlite3Module(exported);
        }
        if (request === "@prisma/client" || PRISMA_PATH_RE.test(norm)) {
          return patchPrismaModule(exported);
        }
        if (request === "node:sqlite" && !nodeSqlitePatched) {
          nodeSqlitePatched = true;
          return patchNodeSqliteModule(exported);
        }
      } catch {
        // Never break module loading if patching fails.
      }

      return exported;
    };
  }

  if (typeof moduleMod.registerHooks === "function") {
    try {
      moduleMod.registerHooks({
        load(url, context, nextLoad) {
          const result = nextLoad(url, context);
          if (url === "node:sqlite" && !nodeSqlitePatched) {
            nodeSqlitePatched = true;
            try {
              patchNodeSqliteModule(req("node:sqlite"));
            } catch {
              // Ignore on runtimes where node:sqlite is unavailable or locked.
            }
          }
          return result;
        },
      });
    } catch {
      // Ignore if registerHooks is unsupported or disallowed.
    }
  }
}

try {
  installPreload();
} catch {
  // Preload must never crash the user's application.
}
