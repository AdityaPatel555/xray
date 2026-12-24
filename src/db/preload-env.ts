import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DEFAULT_DB_TAP_SLOW_MS } from "./reporter.js";

export interface DbTapChildEnvConfig {
  ingestUrl: string;
  token: string;
  captureAll?: boolean;
  slowMs?: number;
  preloadPath?: string;
}

export function resolveDbTapPreloadPath(overridePath?: string): string {
  if (overridePath !== undefined && overridePath.trim().length > 0) {
    const resolved = path.resolve(overridePath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`db-tap preload script not found at ${resolved}`);
    }
    return resolved;
  }

  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, "db-tap-preload.js"),
    path.resolve(currentDir, "../dist/db-tap-preload.js"),
    path.resolve(currentDir, "../../dist/db-tap-preload.js"),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `Could not locate built db-tap-preload.js (checked: ${candidates.join(", ")}). Run "npm run build" first.`,
  );
}

export function buildDbTapChildEnv(
  baseEnv: NodeJS.ProcessEnv,
  config: DbTapChildEnvConfig,
): NodeJS.ProcessEnv {
  const preloadPath = resolveDbTapPreloadPath(config.preloadPath);
  const preloadUrl = pathToFileURL(preloadPath).href;
  const importFlag = `--import=${preloadUrl}`;

  const existingNodeOptions = baseEnv["NODE_OPTIONS"]?.trim() ?? "";
  const nodeOptions = existingNodeOptions.includes(preloadUrl)
    ? existingNodeOptions
    : existingNodeOptions.length > 0
      ? `${existingNodeOptions} ${importFlag}`
      : importFlag;

  const slowMs =
    config.slowMs !== undefined && Number.isFinite(config.slowMs) && config.slowMs > 0
      ? Math.round(config.slowMs)
      : DEFAULT_DB_TAP_SLOW_MS;

  return {
    ...baseEnv,
    NODE_OPTIONS: nodeOptions,
    XRAY_INGEST_URL: config.ingestUrl,
    XRAY_DB_TAP_TOKEN: config.token,
    XRAY_DB_TAP_MODE: config.captureAll ? "all" : "errors-and-slow",
    XRAY_DB_TAP_SLOW_MS: String(slowMs),
  };
}
