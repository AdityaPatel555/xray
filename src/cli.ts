import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Command, InvalidArgumentError } from "commander";
import {
  detectDevCommand,
  startProcessRunner,
  type ProcessRunnerHandle,
} from "./capture/process-runner.js";
import { groupErrors } from "./correlate/dedupe.js";
import { correlateAction } from "./correlate/timeline.js";
import { formatCausalTrace, formatErrorGroups } from "./format/compact.js";
import { formatReproPrompt } from "./format/repro.js";
import { startXrayMcpServer } from "./mcp.js";
import {
  DEFAULT_PROXY_HOST,
  DEFAULT_PROXY_PORT,
  startProxyServer,
  type ProxyServerHandle,
} from "./proxy/server.js";
import { RingBuffer, getStorePath } from "./store/ring-buffer.js";

const VERSION = "0.2.0";
const MAX_DURATION_SECONDS = 86_400 * 30;
const XRAY_MCP_ENTRY = {
  command: "npx",
  args: ["-y", "@adityapatel555/xray", "mcp"],
};
const AGENTS_START_MARKER = "<!-- xray:start -->";
const AGENTS_END_MARKER = "<!-- xray:end -->";
const AGENTS_SNIPPET = `${AGENTS_START_MARKER}
## Debugging Local Web Apps with \`xray\`
- When the user reports a runtime bug, broken button, failed API request, or console/server error, call \`trace_last_action\` (or run \`npx @adityapatel555/xray last\`) before guessing across files.
- To scan all recent failures across HTTP 4xx/5xx, server stack traces, SQL errors, console errors, and asset 404s, call \`whats_broken\` (or run \`npx @adityapatel555/xray errors\`).
- Pass \`actionId\` from \`whats_broken\` to \`trace_last_action\` to inspect a specific failing flow.
- Keep default compact output first; only request \`includeBodies: true\` or \`--full\` when the compact trace omits needed payload detail.
- Start the app with \`npx @adityapatel555/xray dev\` (or attach via \`npx @adityapatel555/xray proxy <targetUrl>\`) if no recorded actions are found.
${AGENTS_END_MARKER}`;

const CLAUDE_INSTALL_CMD = "claude mcp add xray -- npx -y @adityapatel555/xray mcp";

function parsePort(raw: string): number {
  if (!/^\d+$/.test(raw.trim())) {
    throw new InvalidArgumentError(`Invalid port "${raw}". Expected an integer between 0 and 65535.`);
  }
  const value = Number(raw.trim());
  if (!Number.isInteger(value) || value < 0 || value > 65535) {
    throw new InvalidArgumentError(`Invalid port "${raw}". Expected an integer between 0 and 65535.`);
  }
  return value;
}

function parsePositiveInt(
  raw: string,
  label: string,
  min: number,
  max: number,
): number {
  if (!/^\d+$/.test(raw.trim())) {
    throw new InvalidArgumentError(`Invalid ${label} "${raw}". Expected an integer between ${min} and ${max}.`);
  }
  const value = Number(raw.trim());
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new InvalidArgumentError(`Invalid ${label} "${raw}". Expected an integer between ${min} and ${max}.`);
  }
  return value;
}

function parseDurationSeconds(raw: string): number {
  const trimmed = raw.trim();
  const match = /^(\d+)([smhd])?$/i.exec(trimmed);
  if (!match) {
    throw new InvalidArgumentError(
      `Invalid duration "${raw}". Use seconds or a unit suffix like 60s, 5m, 1h, or 1d.`,
    );
  }
  const amountText = match[1];
  if (amountText === undefined) {
    throw new InvalidArgumentError(`Invalid duration "${raw}".`);
  }
  const amount = Number(amountText);
  const unit = (match[2] ?? "s").toLowerCase();
  const multiplier =
    unit === "d" ? 86_400 : unit === "h" ? 3600 : unit === "m" ? 60 : 1;
  const seconds = amount * multiplier;
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > MAX_DURATION_SECONDS) {
    throw new InvalidArgumentError(
      `Invalid duration "${raw}". Expected between 1s and 30d.`,
    );
  }
  return seconds;
}

function normalizeTargetUrl(raw: string): string {
  const trimmed = raw.trim();
  const candidate = /^[a-zA-Z0-9.-]+:\d+/.test(trimmed)
    ? `http://${trimmed}`
    : trimmed;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`Invalid target URL "${raw}". Expected an http:// or https:// URL.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Unsupported target URL protocol "${parsed.protocol}". Expected http:// or https://.`,
    );
  }
  return parsed.toString();
}

function collectOrigins(raw: string, prev: string[]): string[] {
  const parts = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return [...prev, ...parts];
}

function openBrowser(url: string): void {
  if (!process.stdout.isTTY || process.env["CI"] || process.env["VITEST"]) {
    return;
  }
  try {
    const child =
      process.platform === "win32"
        ? spawn("cmd.exe", ["/c", "start", "", url], {
            detached: true,
            stdio: "ignore",
            windowsHide: true,
          })
        : process.platform === "darwin"
          ? spawn("open", [url], {
              detached: true,
              stdio: "ignore",
            })
          : spawn("xdg-open", [url], {
              detached: true,
              stdio: "ignore",
            });
    child.on("error", () => {
      // Best-effort browser launch only.
    });
    child.unref();
  } catch {
    // Best-effort browser launch only.
  }
}

function ensureGitignoreEntry(cwd: string): "updated" | "unchanged" {
  const gitignorePath = path.join(cwd, ".gitignore");
  if (!fs.existsSync(gitignorePath)) {
    fs.writeFileSync(gitignorePath, ".xray/\n", "utf8");
    return "updated";
  }
  const existing = fs.readFileSync(gitignorePath, "utf8");
  const hasEntry = existing
    .split(/\r?\n/)
    .some((line) => {
      const trimmed = line.replace(/^\uFEFF/, "").trim();
      return trimmed === ".xray" || trimmed === ".xray/";
    });
  if (hasEntry) {
    return "unchanged";
  }
  const prefix = existing.length === 0 || existing.endsWith("\n") ? "" : "\n";
  fs.writeFileSync(gitignorePath, `${existing}${prefix}.xray/\n`, "utf8");
  return "updated";
}

function mergeCursorMcpConfig(cwd: string): string {
  const cursorDir = path.join(cwd, ".cursor");
  const configPath = path.join(cursorDir, "mcp.json");
  let config: Record<string, unknown> = {};

  if (fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, "utf8").replace(/^\uFEFF/, "");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(
        `Cannot update ${configPath}: invalid JSON (${err instanceof Error ? err.message : String(err)}).`,
      );
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`Cannot update ${configPath}: root JSON value must be an object.`);
    }
    config = parsed as Record<string, unknown>;
  }

  const existingServers = config["mcpServers"];
  let mcpServers: Record<string, unknown> = {};
  if (existingServers !== undefined) {
    if (
      existingServers === null ||
      typeof existingServers !== "object" ||
      Array.isArray(existingServers)
    ) {
      throw new Error(`Cannot update ${configPath}: "mcpServers" must be an object.`);
    }
    mcpServers = { ...(existingServers as Record<string, unknown>) };
  }

  mcpServers["xray"] = { ...XRAY_MCP_ENTRY };
  config["mcpServers"] = mcpServers;

  fs.mkdirSync(cursorDir, { recursive: true });
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  return configPath;
}

function ensureAgentsSnippet(cwd: string): { path: string; status: "updated" | "unchanged" } {
  const agentsPath = path.join(cwd, "AGENTS.md");
  if (!fs.existsSync(agentsPath)) {
    fs.writeFileSync(agentsPath, `${AGENTS_SNIPPET}\n`, "utf8");
    return { path: agentsPath, status: "updated" };
  }
  const existing = fs.readFileSync(agentsPath, "utf8");
  if (
    existing.includes(AGENTS_START_MARKER) ||
    existing.includes("trace_last_action")
  ) {
    return { path: agentsPath, status: "unchanged" };
  }
  const separator = existing.length === 0 ? "" : existing.endsWith("\n\n") ? "" : existing.endsWith("\n") ? "\n" : "\n\n";
  fs.writeFileSync(agentsPath, `${existing}${separator}${AGENTS_SNIPPET}\n`, "utf8");
  return { path: agentsPath, status: "updated" };
}

function createShutdownListener(shutdown: (exitCode: number) => Promise<void>): () => void {
  const onSigint = (): void => {
    void shutdown(0);
  };
  const onSigterm = (): void => {
    void shutdown(0);
  };
  const onMessage = (msg: unknown): void => {
    if (msg === "xray:shutdown") {
      void shutdown(0);
    }
  };

  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
  process.on("message", onMessage);

  return () => {
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
    process.removeListener("message", onMessage);
  };
}

const program = new Command();

program
  .name("xray")
  .version(VERSION)
  .description("Full-stack causal flight recorder for local web development")
  .enablePositionalOptions();

program
  .command("dev")
  .description("Run a dev server behind the xray reverse proxy and capture full-stack traces")
  .passThroughOptions()
  .option("--port <proxyPort>", "Port for the xray proxy", parsePort, DEFAULT_PROXY_PORT)
  .option("--host <host>", "Host for the xray proxy", DEFAULT_PROXY_HOST)
  .option("--target <url>", "Explicit upstream dev server URL (skip port auto-detection)")
  .option(
    "--allow-header-origins <origins>",
    "Comma-separated extra origins allowed to receive X-Xray-Action",
    collectOrigins,
    [],
  )
  .option("--badge", "Inject an optional floating corner badge into proxied HTML pages", false)
  .option(
    "--db-tap",
    "Enable Postgres/SQLite/Prisma query tap (failing + slow >=200ms queries)",
    false,
  )
  .option(
    "--db-tap-all",
    "Enable DB query tap and capture every query (implies --db-tap)",
    false,
  )
  .option(
    "--db-tap-slow-ms <ms>",
    "Slow-query threshold in milliseconds for --db-tap",
    (raw) => parsePositiveInt(raw, "db-tap-slow-ms", 1, 60_000),
    200,
  )
  .option("--no-open", "Do not auto-open the proxy URL in the default browser")
  .argument("[devCmd...]", "Dev server command to run (auto-detected if omitted)")
  .action(
    async (
      devCmd: string[],
      options: {
        port: number;
        host: string;
        target?: string;
        allowHeaderOrigins: string[];
        badge: boolean;
        dbTap: boolean;
        dbTapAll: boolean;
        dbTapSlowMs: number;
        open: boolean;
      },
    ) => {
      const cwd = process.cwd();
      const store = new RingBuffer({ filePath: getStorePath(cwd) });
      let proxy: ProxyServerHandle | null = null;
      let runner: ProcessRunnerHandle | null = null;
      let shuttingDown = false;
      let shutdownPromise: Promise<void> | null = null;

      const shutdown = (exitCode: number): Promise<void> => {
        if (shutdownPromise !== null) {
          return shutdownPromise;
        }
        shuttingDown = true;
        shutdownPromise = (async () => {
          detachSignals();
          const activeProxy = proxy;
          const activeRunner = runner;
          proxy = null;
          runner = null;

          if (activeProxy !== null) {
            await activeProxy.close().catch(() => {});
          }
          if (activeRunner !== null) {
            activeRunner.flushLogs();
            await activeRunner.stop().catch(() => {});
          }
          process.exit(exitCode);
        })();
        return shutdownPromise;
      };

      const detachSignals = createShutdownListener(shutdown);

      try {
        let command: string[];
        let cmdLabel: string;
        if (devCmd.length > 0) {
          command = devCmd;
          cmdLabel = devCmd.join(" ");
        } else {
          const spec = detectDevCommand(cwd);
          command = [spec.command, ...spec.args];
          cmdLabel = spec.label;
        }

        const dbTapEnabled = options.dbTap || options.dbTapAll;
        if (dbTapEnabled) {
          proxy = await startProxyServer({
            ...(options.target !== undefined
              ? { target: normalizeTargetUrl(options.target) }
              : {}),
            port: options.port,
            host: options.host,
            store,
            dbTap: true,
            ...(options.allowHeaderOrigins.length > 0
              ? { allowHeaderOrigins: options.allowHeaderOrigins }
              : {}),
            ...(options.badge ? { badge: true } : {}),
          });

          runner = startProcessRunner({
            command,
            cwd,
            store,
            passthroughOutput: true,
            excludePorts: [proxy.port],
            dbTap: {
              ingestUrl: `${proxy.url}/__xray/ingest`,
              token: proxy.dbTapToken!,
              captureAll: options.dbTapAll,
              slowMs: options.dbTapSlowMs,
            },
          });

          if (options.target === undefined) {
            process.stderr.write(
              `[xray] starting ${cmdLabel}, waiting for listening port...\n`,
            );
            const detected = await runner.waitForPort();
            if (detected.port === proxy.port) {
              throw new Error(
                `Dev server bound to port ${detected.port}, which matches the xray proxy port. Re-run with a different --port.`,
              );
            }
            proxy.setTarget(detected.url);
          }
        } else {
          runner = startProcessRunner({
            command,
            cwd,
            store,
            passthroughOutput: true,
            excludePorts: options.port > 0 ? [options.port] : [],
          });

          let targetUrl: string;
          if (options.target !== undefined) {
            targetUrl = normalizeTargetUrl(options.target);
          } else {
            process.stderr.write(
              `[xray] starting ${cmdLabel}, waiting for listening port...\n`,
            );
            const detected = await runner.waitForPort();
            if (options.port !== 0 && detected.port === options.port) {
              throw new Error(
                `Dev server bound to port ${detected.port}, which matches the xray proxy port. Re-run with a different --port.`,
              );
            }
            targetUrl = detected.url;
          }

          proxy = await startProxyServer({
            target: targetUrl,
            port: options.port,
            host: options.host,
            store,
            ...(options.allowHeaderOrigins.length > 0
              ? { allowHeaderOrigins: options.allowHeaderOrigins }
              : {}),
            ...(options.badge ? { badge: true } : {}),
          });
        }

        process.stderr.write(
          `[xray] listening on ${proxy.url} -> ${proxy.targetUrl.origin}\n`,
        );
        process.stderr.write(`[xray] timeline UI: ${proxy.url}/__xray/ui\n`);
        if (options.badge) {
          process.stderr.write("[xray] corner badge: enabled (--badge)\n");
        }
        if (dbTapEnabled) {
          process.stderr.write(
            `[xray] db-tap: enabled (${options.dbTapAll ? "all queries" : `errors + slow >=${options.dbTapSlowMs}ms`})\n`,
          );
        }

        if (options.open) {
          openBrowser(proxy.url);
        }

        const exitResult = await runner.exited;
        if (!shuttingDown) {
          await shutdown(exitResult.code ?? (exitResult.signal ? 1 : 0));
        }
      } catch (err) {
        if (!shuttingDown) {
          process.stderr.write(
            `[xray] ${err instanceof Error ? err.message : String(err)}\n`,
          );
          await shutdown(1);
        }
      }
    },
  );

program
  .command("proxy")
  .description("Run xray reverse proxy in front of an already-running dev server")
  .argument("<targetUrl>", "Target dev server URL (e.g. http://localhost:3000)")
  .option("--port <proxyPort>", "Port for the xray proxy", parsePort, DEFAULT_PROXY_PORT)
  .option("--host <host>", "Host for the xray proxy", DEFAULT_PROXY_HOST)
  .option(
    "--allow-header-origins <origins>",
    "Comma-separated extra origins allowed to receive X-Xray-Action",
    collectOrigins,
    [],
  )
  .option("--badge", "Inject an optional floating corner badge into proxied HTML pages", false)
  .option(
    "--db-tap",
    "Enable token-gated db_query ingestion for @adityapatel555/xray/db-tap",
    false,
  )
  .option(
    "--db-tap-token <token>",
    "Explicit X-Xray-Token for --db-tap ingestion (implies --db-tap)",
  )
  .action(
    async (
      rawTargetUrl: string,
      options: {
        port: number;
        host: string;
        allowHeaderOrigins: string[];
        badge: boolean;
        dbTap: boolean;
        dbTapToken?: string;
      },
    ) => {
      const cwd = process.cwd();
      const store = new RingBuffer({ filePath: getStorePath(cwd) });
      let proxy: ProxyServerHandle | null = null;
      let shutdownPromise: Promise<void> | null = null;

      const shutdown = (exitCode: number): Promise<void> => {
        if (shutdownPromise !== null) {
          return shutdownPromise;
        }
        shutdownPromise = (async () => {
          detachSignals();
          const activeProxy = proxy;
          proxy = null;
          if (activeProxy !== null) {
            await activeProxy.close().catch(() => {});
          }
          process.exit(exitCode);
        })();
        return shutdownPromise;
      };

      const detachSignals = createShutdownListener(shutdown);

      try {
        const targetUrl = normalizeTargetUrl(rawTargetUrl);
        const dbTapEnabled = options.dbTap || options.dbTapToken !== undefined;
        proxy = await startProxyServer({
          target: targetUrl,
          port: options.port,
          host: options.host,
          store,
          ...(options.allowHeaderOrigins.length > 0
            ? { allowHeaderOrigins: options.allowHeaderOrigins }
            : {}),
          ...(options.badge ? { badge: true } : {}),
          ...(dbTapEnabled ? { dbTap: true } : {}),
          ...(options.dbTapToken !== undefined
            ? { dbTapToken: options.dbTapToken }
            : {}),
        });
        process.stderr.write(
          `[xray] listening on ${proxy.url} -> ${proxy.targetUrl.origin}\n`,
        );
        process.stderr.write(`[xray] timeline UI: ${proxy.url}/__xray/ui\n`);
        if (options.badge) {
          process.stderr.write("[xray] corner badge: enabled (--badge)\n");
        }
        if (dbTapEnabled) {
          process.stderr.write(
            `[xray] db-tap: enabled (XRAY_INGEST_URL=${proxy.url}/__xray/ingest XRAY_DB_TAP_TOKEN=${proxy.dbTapToken})\n`,
          );
        }
      } catch (err) {
        process.stderr.write(
          `[xray] ${err instanceof Error ? err.message : String(err)}\n`,
        );
        await shutdown(1);
      }
    },
  );

program
  .command("last")
  .description("Show the causal trace for the most recent or specified action")
  .option("--action <id>", "Specific actionId to inspect")
  .option("--full", "Include larger payload snippets and more stack frames (up to 16 KB)")
  .option("--prompt", "Format as a copy-pasteable AI debugging repro prompt")
  .option("--json", "Output raw correlated trace JSON")
  .option(
    "--max-lines <n>",
    "Maximum output lines",
    (raw) => parsePositiveInt(raw, "max-lines", 10, 500),
  )
  .action(
    (options: {
      action?: string;
      full?: boolean;
      prompt?: boolean;
      json?: boolean;
      maxLines?: number;
    }) => {
      const store = new RingBuffer({ filePath: getStorePath(process.cwd()) });
      const events = store.readAll();
      const trace = correlateAction(
        events,
        options.action !== undefined ? { actionId: options.action } : {},
      );
      if (options.json) {
        console.log(JSON.stringify(trace, null, 2));
        return;
      }
      if (trace === null && options.action !== undefined) {
        console.log(`No action found with actionId "${options.action}".`);
        return;
      }
      if (options.prompt) {
        console.log(
          formatReproPrompt(trace, {
            full: Boolean(options.full),
            ...(options.maxLines !== undefined ? { maxLines: options.maxLines } : {}),
            ...(trace === null ? { errors: groupErrors(events) } : {}),
          }),
        );
        return;
      }
      console.log(
        formatCausalTrace(trace, {
          full: Boolean(options.full),
          ...(options.maxLines !== undefined ? { maxLines: options.maxLines } : {}),
        }),
      );
    },
  );

program
  .command("errors")
  .description("Show deduplicated runtime failures ranked by recency and count")
  .option("--since <duration>", "Lookback window (e.g. 60s, 5m, 1h)", parseDurationSeconds, 300)
  .option(
    "--limit <n>",
    "Maximum unique error groups to return",
    (raw) => parsePositiveInt(raw, "limit", 1, 100),
    10,
  )
  .option("--json", "Output raw deduplicated error groups JSON")
  .action(
    (options: {
      since: number;
      limit: number;
      json?: boolean;
    }) => {
      const store = new RingBuffer({ filePath: getStorePath(process.cwd()) });
      const events = store.readAll();
      const result = groupErrors(events, {
        sinceSeconds: options.since,
        limit: options.limit,
      });
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log(formatErrorGroups(result));
    },
  );

program
  .command("clear")
  .description("Clear the local .xray/ event store")
  .action(() => {
    const store = new RingBuffer({ filePath: getStorePath(process.cwd()) });
    store.clear();
    console.log("Cleared xray event store (.xray/events.ndjson).");
  });

program
  .command("mcp")
  .description("Start the stdio MCP server (trace_last_action, whats_broken)")
  .action(async () => {
    const handle = await startXrayMcpServer({ cwd: process.cwd() });
    let closing = false;
    const shutdown = (): void => {
      if (closing) {
        return;
      }
      closing = true;
      void handle.close().finally(() => process.exit(0));
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });

program
  .command("init")
  .description("Configure .gitignore and print or write agent MCP setup snippets")
  .option("--write", "Write/merge .cursor/mcp.json and append AGENTS.md snippet")
  .action((options: { write?: boolean }) => {
    const cwd = process.cwd();
    const gitignoreStatus = ensureGitignoreEntry(cwd);
    const cursorConfigSnippet = JSON.stringify(
      { mcpServers: { xray: XRAY_MCP_ENTRY } },
      null,
      2,
    );

    const lines: string[] = [
      `.gitignore: ${gitignoreStatus === "updated" ? "updated (added .xray/)" : "already includes .xray/"}`,
    ];

    if (options.write) {
      const cursorPath = mergeCursorMcpConfig(cwd);
      const agentsResult = ensureAgentsSnippet(cwd);
      lines.push(`.cursor/mcp.json: updated (${cursorPath})`);
      lines.push(
        `AGENTS.md: ${agentsResult.status === "updated" ? `updated (${agentsResult.path})` : `already includes xray snippet (${agentsResult.path})`}`,
      );
    }

    lines.push(
      "",
      "Claude Code:",
      `  ${CLAUDE_INSTALL_CMD}`,
      "",
      "Cursor (.cursor/mcp.json) / Windsurf:",
      cursorConfigSnippet,
      "",
      "AGENTS.md / SKILL.md snippet:",
      AGENTS_SNIPPET,
    );

    console.log(lines.join("\n"));
  });

program.parseAsync(process.argv).catch((err: unknown) => {
  process.stderr.write(
    `[xray] ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
