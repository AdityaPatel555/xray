import {
  execFile,
  execFileSync,
  spawn,
  type ChildProcess,
} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import treeKill from "tree-kill";
import { buildDbTapChildEnv } from "../db/preload-env.js";
import type { RingBuffer } from "../store/ring-buffer.js";
import type { ServerLogEvent } from "../types.js";
import { LogParser, type LogParserOptions } from "./log-parser.js";
import { PortDetector, stripAnsi, type DetectedPort } from "./port-detect.js";

export interface DbTapProcessOptions {
  ingestUrl: string;
  token: string;
  captureAll?: boolean;
  slowMs?: number;
  preloadPath?: string;
}

export interface DevCommandSpec {
  command: string;
  args: string[];
  label: string;
}

export interface ProcessExitResult {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface ProcessRunnerOptions {
  command: string | string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  store?: RingBuffer;
  passthroughOutput?: boolean;
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
  shell?: boolean;
  excludePorts?: number[];
  dbTap?: DbTapProcessOptions;
  logParserOptions?: Omit<LogParserOptions, "onEvent">;
  onEvent?: (event: ServerLogEvent) => void;
  onPortDetected?: (detected: DetectedPort) => void;
  onExit?: (result: ProcessExitResult) => void;
  onError?: (err: Error) => void;
}

export interface ProcessRunnerHandle {
  child: ChildProcess;
  pid: number | undefined;
  detectedPort: DetectedPort | null;
  exited: Promise<ProcessExitResult>;
  waitForPort: (timeoutMs?: number) => Promise<DetectedPort>;
  stop: (timeoutMs?: number) => Promise<ProcessExitResult>;
  flushLogs: () => ServerLogEvent[];
}

const DEFAULT_PORT_TIMEOUT_MS = 30_000;
const DEFAULT_STOP_TIMEOUT_MS = 5_000;
const KILL_SAFETY_TIMEOUT_MS = 5_000;
const MAX_RECENT_OUTPUT_LINES = 15;

interface PackageJsonShape {
  packageManager?: unknown;
  scripts?: Record<string, unknown>;
}

function readPackageJson(cwd: string): PackageJsonShape | null {
  const pkgPath = path.join(cwd, "package.json");
  if (!fs.existsSync(pkgPath)) {
    return null;
  }
  const raw = fs.readFileSync(pkgPath, "utf8").replace(/^\uFEFF/, "");
  try {
    return JSON.parse(raw) as PackageJsonShape;
  } catch (err) {
    throw new Error(
      `Invalid package.json at ${pkgPath}: ${err instanceof Error ? err.message : String(err)}.`,
    );
  }
}

function resolvePackageManager(
  cwd: string,
  pkg: PackageJsonShape | null,
): "bun" | "pnpm" | "yarn" | "npm" {
  const pmField =
    typeof pkg?.packageManager === "string"
      ? pkg.packageManager.trim().toLowerCase()
      : "";
  if (pmField.startsWith("bun@") || pmField === "bun") {
    return "bun";
  }
  if (pmField.startsWith("pnpm@") || pmField === "pnpm") {
    return "pnpm";
  }
  if (pmField.startsWith("yarn@") || pmField === "yarn") {
    return "yarn";
  }
  if (pmField.startsWith("npm@") || pmField === "npm") {
    return "npm";
  }

  if (
    fs.existsSync(path.join(cwd, "bun.lockb")) ||
    fs.existsSync(path.join(cwd, "bun.lock"))
  ) {
    return "bun";
  }
  if (fs.existsSync(path.join(cwd, "pnpm-lock.yaml"))) {
    return "pnpm";
  }
  if (fs.existsSync(path.join(cwd, "yarn.lock"))) {
    return "yarn";
  }
  return "npm";
}

export function detectDevCommand(cwd = process.cwd()): DevCommandSpec {
  const resolvedCwd = path.resolve(cwd);
  const pkg = readPackageJson(resolvedCwd);

  if (pkg === null) {
    throw new Error(
      `No package.json found in ${resolvedCwd}. Run from a project directory with a "dev" script or pass an explicit command (e.g. "xray dev -- node server.js").`,
    );
  }

  const devScript = pkg.scripts?.["dev"];
  if (typeof devScript !== "string" || devScript.trim().length === 0) {
    throw new Error(
      `No "dev" script found in ${path.join(resolvedCwd, "package.json")}. Pass an explicit command after "-- <devCmd...>".`,
    );
  }

  const pm = resolvePackageManager(resolvedCwd, pkg);
  switch (pm) {
    case "bun":
      return { command: "bun", args: ["dev"], label: "bun dev" };
    case "pnpm":
      return { command: "pnpm", args: ["dev"], label: "pnpm dev" };
    case "yarn":
      return { command: "yarn", args: ["dev"], label: "yarn dev" };
    case "npm":
      return { command: "npm", args: ["run", "dev"], label: "npm run dev" };
  }
}

function isProcessNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return false;
  }
  const e = err as { code?: unknown; message?: unknown; stderr?: unknown };
  if (e.code === "ESRCH" || e.code === 128) {
    return true;
  }
  const combined = `${String(e.message ?? "")} ${String(e.stderr ?? "")}`.toLowerCase();
  return (
    combined.includes("not found") ||
    combined.includes("no running instance") ||
    combined.includes("esrch")
  );
}

function runTaskkillAsync(pid: number): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("taskkill", ["/pid", String(pid), "/T", "/F"], (err) => {
      if (err && !isProcessNotFoundError(err)) {
        reject(err);
        return;
      }
      resolve();
    });
  });
}

export async function killProcessTree(
  pid: number,
  signal: NodeJS.Signals | string = "SIGTERM",
): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) {
    return;
  }

  if (process.platform !== "win32") {
    try {
      process.kill(pid, 0);
    } catch (err) {
      if (isProcessNotFoundError(err)) {
        return;
      }
    }
  }

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      fn();
    };

    const timeout = setTimeout(() => {
      finish(resolve);
    }, KILL_SAFETY_TIMEOUT_MS);
    timeout.unref();

    treeKill(pid, signal, (err) => {
      if (!err || isProcessNotFoundError(err)) {
        finish(resolve);
        return;
      }

      if (process.platform === "win32") {
        runTaskkillAsync(pid).then(
          () => finish(resolve),
          (fallbackErr) => finish(() => reject(fallbackErr)),
        );
        return;
      }

      finish(() => reject(err));
    });
  });
}

export function killProcessTreeSync(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0) {
    return;
  }

  try {
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
      });
    } else {
      process.kill(pid, "SIGKILL");
    }
  } catch {
    // Process may already be dead during interpreter shutdown.
  }
}

function quoteWindowsCmdArg(arg: string): string {
  if (arg.length === 0) {
    return '""';
  }
  if (!/[\s"&|<>^()%!]/.test(arg)) {
    return arg;
  }
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
}

function formatWindowsCmdCommand(parts: readonly string[]): string {
  return `"${parts.map((part) => quoteWindowsCmdArg(part)).join(" ")}"`;
}

function isDirectWindowsExecutable(bin: string): boolean {
  if (bin === process.execPath) {
    return true;
  }
  const base = path.win32.basename(bin);
  return /^(?:node|bun)(?:\.exe)?$/i.test(base) || /\.exe$/i.test(base);
}

function spawnTargetCommand(
  command: string | string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    shell?: boolean;
    windowsHide: boolean;
  },
): ChildProcess {
  if (typeof command === "string") {
    return spawn(command, {
      cwd: options.cwd,
      env: options.env,
      shell: true,
      stdio: ["inherit", "pipe", "pipe"],
      windowsHide: options.windowsHide,
    });
  }

  const [bin, ...args] = command;
  if (!bin || bin.trim().length === 0) {
    throw new Error("Command array must contain a non-empty executable name.");
  }

  if (options.shell === true) {
    if (process.platform === "win32") {
      const comSpec = process.env["ComSpec"] || "cmd.exe";
      return spawn(
        comSpec,
        ["/d", "/s", "/c", formatWindowsCmdCommand([bin, ...args])],
        {
          cwd: options.cwd,
          env: options.env,
          shell: false,
          stdio: ["inherit", "pipe", "pipe"],
          windowsHide: options.windowsHide,
          windowsVerbatimArguments: true,
        },
      );
    }
    return spawn(bin, args, {
      cwd: options.cwd,
      env: options.env,
      shell: true,
      stdio: ["inherit", "pipe", "pipe"],
      windowsHide: options.windowsHide,
    });
  }

  if (process.platform === "win32" && !isDirectWindowsExecutable(bin)) {
    // Node 20.12+ throws EINVAL for .cmd shims when shell:false; wrap cleanly via cmd.exe without DEP0190.
    const comSpec = process.env["ComSpec"] || "cmd.exe";
    return spawn(
      comSpec,
      ["/d", "/s", "/c", formatWindowsCmdCommand([bin, ...args])],
      {
        cwd: options.cwd,
        env: options.env,
        shell: false,
        stdio: ["inherit", "pipe", "pipe"],
        windowsHide: options.windowsHide,
        windowsVerbatimArguments: true,
      },
    );
  }

  return spawn(bin, args, {
    cwd: options.cwd,
    env: options.env,
    shell: false,
    stdio: ["inherit", "pipe", "pipe"],
    windowsHide: options.windowsHide,
  });
}

export function startProcessRunner(
  options: ProcessRunnerOptions,
): ProcessRunnerHandle {
  const cwd = options.cwd ? path.resolve(options.cwd) : process.cwd();
  const baseEnv = options.env ?? process.env;
  const env = options.dbTap ? buildDbTapChildEnv(baseEnv, options.dbTap) : baseEnv;
  const passthrough = options.passthroughOutput ?? true;
  const stdoutDest = options.stdout ?? process.stdout;
  const stderrDest = options.stderr ?? process.stderr;

  const portDetector = new PortDetector(
    options.excludePorts !== undefined
      ? { excludePorts: options.excludePorts }
      : {},
  );

  const emitServerEvent = (event: ServerLogEvent): void => {
    const persisted = options.store ? options.store.append(event) : event;
    options.onEvent?.(persisted);
  };

  const logParser = new LogParser({
    ...options.logParserOptions,
    onEvent: emitServerEvent,
  });

  const child = spawnTargetCommand(options.command, {
    cwd,
    env,
    ...(options.shell !== undefined ? { shell: options.shell } : {}),
    windowsHide: !passthrough,
  });

  const recentLines: string[] = [];
  let closed = false;
  let exitResult: ProcessExitResult | null = null;
  let stopPromise: Promise<ProcessExitResult> | null = null;

  const portWaiters = new Set<{
    resolve: (detected: DetectedPort) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
  }>();

  const resolvePortWaiters = (detected: DetectedPort): void => {
    for (const waiter of portWaiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(detected);
    }
    portWaiters.clear();
  };

  const rejectPortWaiters = (err: Error): void => {
    for (const waiter of portWaiters) {
      clearTimeout(waiter.timer);
      waiter.reject(err);
    }
    portWaiters.clear();
  };

  const recordRecentOutput = (text: string): void => {
    const lines = stripAnsi(text).split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.length === 0) {
        continue;
      }
      recentLines.push(trimmed);
      if (recentLines.length > MAX_RECENT_OUTPUT_LINES) {
        recentLines.shift();
      }
    }
  };

  const formatRecentSnippet = (): string => {
    if (recentLines.length === 0) {
      return "(no output captured)";
    }
    return recentLines.join("\n");
  };

  const handleStreamChunk = (
    stream: "stdout" | "stderr",
    chunk: Buffer | string,
  ): void => {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    if (passthrough) {
      const dest = stream === "stdout" ? stdoutDest : stderrDest;
      try {
        dest.write(buf);
      } catch {
        // Ignore broken pipe writes to consumer stdout/stderr.
      }
    }

    const text = buf.toString("utf8");
    recordRecentOutput(text);

    const detected = portDetector.push(text);
    if (detected !== null) {
      options.onPortDetected?.(detected);
      resolvePortWaiters(detected);
    }

    logParser.push(stream, text);
  };

  child.stdout?.on("data", (chunk: Buffer | string) => {
    handleStreamChunk("stdout", chunk);
  });

  child.stderr?.on("data", (chunk: Buffer | string) => {
    handleStreamChunk("stderr", chunk);
  });

  const onProcessExit = (): void => {
    if (!closed && child.pid !== undefined) {
      killProcessTreeSync(child.pid);
    }
  };
  process.once("exit", onProcessExit);

  let resolveExited!: (result: ProcessExitResult) => void;
  const exited = new Promise<ProcessExitResult>((resolve) => {
    resolveExited = resolve;
  });

  child.on("error", (err) => {
    options.onError?.(err);
    rejectPortWaiters(err);
  });

  child.once("close", (code, signal) => {
    closed = true;
    process.removeListener("exit", onProcessExit);

    const finalDetected = portDetector.flush();
    if (finalDetected !== null) {
      options.onPortDetected?.(finalDetected);
      resolvePortWaiters(finalDetected);
    }

    logParser.flush();
    logParser.dispose();

    const result: ProcessExitResult = { code, signal };
    exitResult = result;

    if (portDetector.detected === null && portWaiters.size > 0) {
      const statusText =
        signal !== null ? `signal ${signal}` : `exit code ${code ?? "unknown"}`;
      rejectPortWaiters(
        new Error(
          `Process exited (${statusText}) before a listening port was detected.\nRecent output:\n${formatRecentSnippet()}`,
        ),
      );
    }

    options.onExit?.(result);
    resolveExited(result);
  });

  const waitForPort = (
    timeoutMs = DEFAULT_PORT_TIMEOUT_MS,
  ): Promise<DetectedPort> => {
    if (portDetector.detected !== null) {
      return Promise.resolve(portDetector.detected);
    }
    if (closed) {
      const statusText =
        exitResult?.signal !== null && exitResult?.signal !== undefined
          ? `signal ${exitResult.signal}`
          : `exit code ${exitResult?.code ?? "unknown"}`;
      return Promise.reject(
        new Error(
          `Process already exited (${statusText}) before a listening port was detected.\nRecent output:\n${formatRecentSnippet()}`,
        ),
      );
    }

    return new Promise<DetectedPort>((resolve, reject) => {
      const timer = setTimeout(() => {
        portWaiters.delete(waiter);
        reject(
          new Error(
            `Timed out after ${timeoutMs}ms waiting for a listening port.\nRecent output:\n${formatRecentSnippet()}`,
          ),
        );
      }, timeoutMs);
      timer.unref();

      const waiter = { resolve, reject, timer };
      portWaiters.add(waiter);
    });
  };

  const stop = (timeoutMs = DEFAULT_STOP_TIMEOUT_MS): Promise<ProcessExitResult> => {
    if (stopPromise !== null) {
      return stopPromise;
    }

    stopPromise = (async (): Promise<ProcessExitResult> => {
      process.removeListener("exit", onProcessExit);
      logParser.flush();

      if (closed) {
        return exitResult ?? { code: null, signal: null };
      }

      const pid = child.pid;
      if (pid === undefined) {
        return exited;
      }

      let escalateTimer: NodeJS.Timeout | undefined;
      if (process.platform !== "win32") {
        const escalateDelay = Math.max(250, Math.min(1500, Math.floor(timeoutMs / 2)));
        escalateTimer = setTimeout(() => {
          if (!closed) {
            void killProcessTree(pid, "SIGKILL").catch(() => {});
          }
        }, escalateDelay);
        escalateTimer.unref();
      }

      let hardTimeout: NodeJS.Timeout | undefined;
      try {
        await killProcessTree(pid, "SIGTERM").catch(() => {});
        const result = await Promise.race([
          exited,
          new Promise<ProcessExitResult>((resolve) => {
            hardTimeout = setTimeout(() => {
              resolve(exitResult ?? { code: null, signal: null });
            }, timeoutMs);
            hardTimeout.unref();
          }),
        ]);
        return result;
      } finally {
        if (escalateTimer !== undefined) {
          clearTimeout(escalateTimer);
        }
        if (hardTimeout !== undefined) {
          clearTimeout(hardTimeout);
        }
      }
    })();

    return stopPromise;
  };

  return {
    child,
    pid: child.pid,
    get detectedPort() {
      return portDetector.detected;
    },
    exited,
    waitForPort,
    stop,
    flushLogs: () => logParser.flush(),
  };
}
