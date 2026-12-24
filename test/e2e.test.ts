import {
  spawn,
  spawnSync,
  type ChildProcess,
} from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { killProcessTree } from "../src/capture/process-runner.js";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const DIST_CLI_PATH = path.join(REPO_ROOT, "dist", "cli.js");
const DIST_DB_TAP_PATH = path.join(REPO_ROOT, "dist", "db-tap.js");
const DIST_DB_TAP_PRELOAD_PATH = path.join(REPO_ROOT, "dist", "db-tap-preload.js");
const SRC_DIR = path.join(REPO_ROOT, "src");
const FIXTURE_SERVER_PATH = path.join(
  REPO_ROOT,
  "test",
  "fixture-app",
  "server.mjs",
);

const SECRET_VALUES = [
  "secret-test-token",
  "super-secret-password",
  "secret-cookie-req",
  "secret-cookie-value",
];

function collectSourceMtime(dir: string): number {
  let latest = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      latest = Math.max(latest, collectSourceMtime(full));
    } else if (entry.name.endsWith(".ts")) {
      latest = Math.max(latest, fs.statSync(full).mtimeMs);
    }
  }
  return latest;
}

function ensureBuiltCli(): void {
  const latestSrcMtime = collectSourceMtime(SRC_DIR);
  const artifacts = [DIST_CLI_PATH, DIST_DB_TAP_PATH, DIST_DB_TAP_PRELOAD_PATH];
  const needsBuild = artifacts.some(
    (artifactPath) =>
      !fs.existsSync(artifactPath) ||
      fs.statSync(artifactPath).mtimeMs < latestSrcMtime,
  );
  if (!needsBuild) {
    return;
  }
  const result = spawnSync("npm run build", {
    cwd: REPO_ROOT,
    shell: true,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(
      `npm run build failed (exit ${result.status}):\n${result.stdout}\n${result.stderr}`,
    );
  }
}

function waitForStderrMatch(
  child: ChildProcess,
  regex: RegExp,
  timeoutMs = 15_000,
): Promise<RegExpExecArray> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    let settled = false;

    const cleanup = (): void => {
      clearTimeout(timer);
      child.stderr?.removeListener("data", onData);
      child.removeListener("exit", onExit);
      child.removeListener("error", onError);
    };

    const finishReject = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(err);
    };

    const onData = (chunk: Buffer | string): void => {
      buffer += chunk.toString();
      const match = regex.exec(buffer);
      if (match && !settled) {
        settled = true;
        cleanup();
        resolve(match);
      }
    };

    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      finishReject(
        new Error(
          `Process exited (code=${code}, signal=${signal}) before matching ${regex}.\nStderr:\n${buffer}`,
        ),
      );
    };

    const onError = (err: Error): void => {
      finishReject(err);
    };

    const timer = setTimeout(() => {
      finishReject(
        new Error(
          `Timed out after ${timeoutMs}ms waiting for ${regex}.\nStderr:\n${buffer}`,
        ),
      );
    }, timeoutMs);
    timer.unref();

    child.stderr?.on("data", onData);
    child.once("exit", onExit);
    child.once("error", onError);
  });
}

function runCli(
  args: string[],
  cwd: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [DIST_CLI_PATH, ...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.once("error", reject);
    child.once("close", (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

async function waitForFileContent(
  filePath: string,
  predicate: (content: string) => boolean,
  timeoutMs = 3_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, "utf8");
      if (predicate(content)) {
        return content;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  const finalContent = fs.existsSync(filePath)
    ? fs.readFileSync(filePath, "utf8")
    : "<file missing>";
  throw new Error(
    `Timed out waiting for ${filePath} to satisfy predicate.\nContent:\n${finalContent}`,
  );
}

async function assertPortFree(port: number, host = "127.0.0.1"): Promise<void> {
  const deadline = Date.now() + 2_500;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      await new Promise<void>((resolve, reject) => {
        const probe = net.createServer();
        probe.once("error", reject);
        probe.listen(port, host, () => {
          probe.close((closeErr) => {
            if (closeErr) {
              reject(closeErr);
              return;
            }
            resolve();
          });
        });
      });
      return;
    } catch (err) {
      lastErr = err;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw new Error(
    `Expected port ${host}:${port} to be free, but probe failed: ${String(lastErr)}`,
  );
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (
      err !== null &&
      typeof err === "object" &&
      "code" in err &&
      (err as { code?: unknown }).code === "ESRCH"
    ) {
      return false;
    }
    return true;
  }
}

async function waitForPidGone(pid: number, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Expected PID ${pid} to terminate within ${timeoutMs}ms.`);
}

async function stopCliProcess(
  child: ChildProcess,
  timeoutMs = 5_000,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return { code: child.exitCode, signal: child.signalCode };
  }

  const exitPromise = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve) => {
    child.once("exit", (code, signal) => {
      resolve({ code, signal });
    });
  });

  if (child.connected) {
    try {
      child.send("xray:shutdown");
    } catch {
      // Fall through to timeout-based kill.
    }
  }

  let timer: NodeJS.Timeout | undefined;
  const timedOut = await Promise.race([
    exitPromise.then(() => false),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), timeoutMs);
      timer.unref();
    }),
  ]);
  if (timer !== undefined) {
    clearTimeout(timer);
  }

  if (timedOut && child.pid !== undefined) {
    await killProcessTree(child.pid, "SIGKILL").catch(() => {});
  }

  return exitPromise;
}

function extractFirstText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> })
    .content;
  const first = content?.[0];
  if (!first || first.type !== "text" || typeof first.text !== "string") {
    throw new Error(`Expected text tool content, got: ${JSON.stringify(result)}`);
  }
  return first.text;
}

function openSseStream(
  url: string,
): Promise<{
  req: http.ClientRequest;
  res: http.IncomingMessage;
  getBuffer: () => string;
  waitFor: (needle: string, timeoutMs?: number) => Promise<string>;
  close: () => void;
}> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const waiters: Array<{
      needle: string;
      resolve: (buf: string) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    }> = [];

    const flushWaiters = (): void => {
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        const w = waiters[i];
        if (w && buffer.includes(w.needle)) {
          clearTimeout(w.timer);
          waiters.splice(i, 1);
          w.resolve(buffer);
        }
      }
    };

    const failWaiters = (err: Error): void => {
      for (const w of waiters.splice(0, waiters.length)) {
        clearTimeout(w.timer);
        w.reject(err);
      }
    };

    const req = http.get(
      url,
      { headers: { Accept: "text/event-stream" } },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`Expected SSE 200 from ${url}, got ${res.statusCode}`));
          return;
        }
        const contentType = String(res.headers["content-type"] ?? "");
        if (!contentType.includes("text/event-stream")) {
          res.destroy();
          reject(new Error(`Expected text/event-stream, got ${contentType}`));
          return;
        }
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          buffer += chunk;
          flushWaiters();
        });
        res.on("error", (err) => {
          failWaiters(err instanceof Error ? err : new Error(String(err)));
        });

        resolve({
          req,
          res,
          getBuffer: () => buffer,
          waitFor: (needle: string, timeoutMs = 5_000) => {
            if (buffer.includes(needle)) {
              return Promise.resolve(buffer);
            }
            return new Promise<string>((resWait, rejWait) => {
              const timer = setTimeout(() => {
                const idx = waiters.findIndex((item) => item.timer === timer);
                if (idx >= 0) {
                  waiters.splice(idx, 1);
                }
                rejWait(
                  new Error(
                    `Timed out waiting for SSE frame "${needle}". Buffer:\n${buffer}`,
                  ),
                );
              }, timeoutMs);
              timer.unref();
              waiters.push({ needle, resolve: resWait, reject: rejWait, timer });
            });
          },
          close: () => {
            failWaiters(new Error("SSE stream closed"));
            res.destroy();
            req.destroy();
          },
        });
      },
    );

    req.once("error", (err) => {
      failWaiters(err instanceof Error ? err : new Error(String(err)));
      reject(err);
    });
  });
}

function captureChildStderr(child: ChildProcess): {
  getStderr: () => string;
  waitFor: (regex: RegExp, timeoutMs?: number) => Promise<RegExpExecArray>;
} {
  let buffer = "";
  const onData = (chunk: Buffer | string): void => {
    buffer += chunk.toString();
  };
  child.stderr?.on("data", onData);
  return {
    getStderr: () => buffer,
    waitFor: (regex: RegExp, timeoutMs = 15_000) => {
      const immediate = regex.exec(buffer);
      if (immediate) {
        return Promise.resolve(immediate);
      }
      return new Promise<RegExpExecArray>((resolve, reject) => {
        let settled = false;
        const cleanup = (): void => {
          clearTimeout(timer);
          child.stderr?.removeListener("data", onWaitData);
          child.removeListener("exit", onExit);
          child.removeListener("error", onError);
        };
        const finishReject = (err: Error): void => {
          if (settled) {
            return;
          }
          settled = true;
          cleanup();
          reject(err);
        };
        const onWaitData = (): void => {
          const match = regex.exec(buffer);
          if (match && !settled) {
            settled = true;
            cleanup();
            resolve(match);
          }
        };
        const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
          finishReject(
            new Error(
              `Process exited (code=${code}, signal=${signal}) before matching ${regex}.\nStderr:\n${buffer}`,
            ),
          );
        };
        const onError = (err: Error): void => {
          finishReject(err);
        };
        const timer = setTimeout(() => {
          finishReject(
            new Error(
              `Timed out after ${timeoutMs}ms waiting for ${regex}.\nStderr:\n${buffer}`,
            ),
          );
        }, timeoutMs);
        timer.unref();
        child.stderr?.on("data", onWaitData);
        child.once("exit", onExit);
        child.once("error", onError);
      });
    },
  };
}

describe("xray end-to-end", () => {
  const tempDirs: string[] = [];

  beforeAll(() => {
    ensureBuiltCli();
  }, 30_000);

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xray-e2e-"));
    tempDirs.push(dir);
    return dir;
  }

  it("correlates full-stack checkout failure over stdio MCP and CLI, redacts secrets, and cleans up ports", async () => {
    const tmpDir = makeTempDir();
    const storePath = path.join(tmpDir, ".xray", "events.ndjson");
    const xrayProc = spawn(
      process.execPath,
      [
        DIST_CLI_PATH,
        "dev",
        "--port",
        "0",
        "--no-open",
        "--",
        process.execPath,
        FIXTURE_SERVER_PATH,
      ],
      {
        cwd: tmpDir,
        env: { ...process.env, PORT: "0" },
        stdio: ["pipe", "pipe", "pipe", "ipc"],
        windowsHide: true,
      },
    );

    const listeningPromise = waitForStderrMatch(
      xrayProc,
      /\[xray\] listening on (http:\/\/[^\s]+) -> (http:\/\/[^\s]+)/,
    );
    xrayProc.stdout?.resume();

    let proxyUrl = "";
    let proxyPort = 0;
    let targetPort = 0;
    let fixturePid = 0;
    let mcpClient: Client | null = null;

    try {
      const match = await listeningPromise;
      proxyUrl = match[1] ?? "";
      const targetUrl = match[2] ?? "";
      proxyPort = Number(new URL(proxyUrl).port);
      targetPort = Number(new URL(targetUrl).port);
      expect(proxyPort).toBeGreaterThan(0);
      expect(targetPort).toBeGreaterThan(0);

      // Verify HTML injection, default-off badge/db-tap gates, and client script endpoint.
      const versionCli = await runCli(["--version"], tmpDir);
      expect(versionCli.code).toBe(0);
      expect(versionCli.stdout.trim()).toBe("0.2.0");

      const htmlRes = await fetch(`${proxyUrl}/`);
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html).toContain('<script src="/__xray/client.js"></script>');
      expect(html).not.toContain("/__xray/badge.js");
      expect(html).toContain('id="pay-btn"');

      const badgeDefaultRes = await fetch(`${proxyUrl}/__xray/badge.js`);
      expect(badgeDefaultRes.status).toBe(404);

      const dbTapDefaultRes = await fetch(`${proxyUrl}/__xray/ingest`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify([
          {
            kind: "db_query",
            engine: "postgres",
            sql: "SELECT 1",
            durationMs: 5,
          },
        ]),
      });
      expect(dbTapDefaultRes.status).toBe(403);

      const clientJsRes = await fetch(`${proxyUrl}/__xray/client.js`);
      expect(clientJsRes.status).toBe(200);
      expect(await clientJsRes.text()).toContain("__XRAY_INSTALLED__");

      const healthRes = await fetch(`${proxyUrl}/health`);
      expect(healthRes.status).toBe(200);
      const healthBody = (await healthRes.json()) as { ok: boolean; pid: number };
      expect(healthBody.ok).toBe(true);
      fixturePid = healthBody.pid;

      // Drive the deliberate-bug checkout flow.
      const uiIngestRes = await fetch(`${proxyUrl}/__xray/ingest`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify([
          {
            kind: "ui_action",
            actionId: "a1",
            actionType: "click",
            route: "/checkout",
            target: "button#pay-btn",
            label: "Pay $49",
          },
        ]),
      });
      expect(uiIngestRes.status).toBe(204);

      const payRes = await fetch(`${proxyUrl}/api/pay`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Xray-Action": "a1",
          Authorization: "Bearer secret-test-token",
          Cookie: "session=secret-cookie-req",
        },
        body: JSON.stringify({
          plan: "pro",
          password: "super-secret-password",
        }),
      });
      expect(payRes.status).toBe(500);

      const assetRes = await fetch(`${proxyUrl}/icons/card-badge.svg`);
      expect(assetRes.status).toBe(404);

      const followUpIngest = await fetch(`${proxyUrl}/__xray/ingest`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify([
          {
            kind: "asset_error",
            actionId: "a1",
            route: "/checkout",
            url: "/icons/card-badge.svg",
            tagName: "IMG",
            status: 404,
          },
          {
            kind: "console_error",
            actionId: "a1",
            source: "unhandledrejection",
            route: "/checkout",
            message: "TypeError: Cannot read properties of undefined (reading 'url')",
            stack: ["at onPayClick (http://127.0.0.1/checkout:42:31)"],
          },
        ]),
      });
      expect(followUpIngest.status).toBe(204);

      // Wait for LogParser idle flush to persist the backend stack trace.
      const rawStore = await waitForFileContent(storePath, (content) =>
        content.includes("stripe_customer_id"),
      );
      for (const secret of SECRET_VALUES) {
        expect(rawStore).not.toContain(secret);
      }

      // Query through the real stdio MCP server.
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [DIST_CLI_PATH, "mcp"],
        cwd: tmpDir,
        stderr: "pipe",
      });
      mcpClient = new Client({ name: "xray-e2e-client", version: "0.2.0" });
      await mcpClient.connect(transport);

      expect(mcpClient.getServerVersion()).toMatchObject({
        name: "xray",
        version: "0.2.0",
      });
      const listResult = await mcpClient.listTools();
      const toolNames = listResult.tools.map((t) => t.name).sort();
      expect(toolNames).toEqual(["trace_last_action", "whats_broken"]);
      expect(Buffer.byteLength(JSON.stringify(listResult.tools), "utf8")).toBeLessThanOrEqual(1400);

      const traceRes = await mcpClient.callTool({
        name: "trace_last_action",
        arguments: {},
      });
      const traceText = extractFirstText(traceRes);
      expect(traceText.length).toBeLessThan(1500);
      expect(traceText).toContain("ACTION a1");
      expect(traceText).toContain("[ui]");
      expect(traceText).toContain("button#pay-btn");
      expect(traceText).toContain("POST /api/pay");
      expect(traceText).toContain("500");
      expect(traceText).toContain("[server]");
      expect(traceText).toContain("stripe_customer_id");
      expect(traceText).toContain("server.mjs");
      expect(traceText).toContain("[console]");
      expect(traceText).toContain("TypeError");
      expect(traceText).toContain("reading 'url'");
      expect(traceText).toContain("[REDACTED]");
      for (const secret of SECRET_VALUES) {
        expect(traceText).not.toContain(secret);
      }

      const traceBodiesRes = await mcpClient.callTool({
        name: "trace_last_action",
        arguments: { includeBodies: true },
      });
      const traceBodiesText = extractFirstText(traceBodiesRes);
      expect(traceBodiesText).toContain("plan");
      expect(traceBodiesText).toContain("[REDACTED]");
      for (const secret of SECRET_VALUES) {
        expect(traceBodiesText).not.toContain(secret);
      }

      const missingRes = await mcpClient.callTool({
        name: "trace_last_action",
        arguments: { actionId: "missing-id" },
      });
      expect(extractFirstText(missingRes)).toContain("missing-id");

      const errorsRes = await mcpClient.callTool({
        name: "whats_broken",
        arguments: { sinceSeconds: 300, limit: 10 },
      });
      const errorsText = extractFirstText(errorsRes);
      expect(errorsText.length).toBeLessThan(1500);
      expect(errorsText).toContain("ERRORS");
      expect(errorsText).toContain("POST /api/pay");
      expect(errorsText).toContain("stripe_customer_id");
      expect(errorsText).toContain("TypeError");
      expect(errorsText).toContain("card-badge.svg");
      expect(errorsText).toContain("action:a1");

      // Verify CLI commands against the same store.
      const lastCli = await runCli(["last"], tmpDir);
      expect(lastCli.code).toBe(0);
      expect(lastCli.stdout.length).toBeLessThan(1500);
      expect(lastCli.stdout).toContain("ACTION a1");
      expect(lastCli.stdout).toContain("stripe_customer_id");
      expect(lastCli.stdout).toContain("TypeError");

      const lastFullCli = await runCli(["last", "--full"], tmpDir);
      expect(lastFullCli.code).toBe(0);
      expect(lastFullCli.stdout).toContain("ACTION a1");

      const lastJsonCli = await runCli(["last", "--json"], tmpDir);
      expect(lastJsonCli.code).toBe(0);
      expect((JSON.parse(lastJsonCli.stdout) as { actionId: string }).actionId).toBe("a1");

      const errorsCli = await runCli(["errors", "--since", "5m", "--limit", "5"], tmpDir);
      expect(errorsCli.code).toBe(0);
      expect(errorsCli.stdout).toContain("POST /api/pay");
      expect(errorsCli.stdout).toContain("TypeError");

      const errorsJsonCli = await runCli(["errors", "--json"], tmpDir);
      expect(errorsJsonCli.code).toBe(0);
      expect((JSON.parse(errorsJsonCli.stdout) as { groups: unknown[] }).groups.length).toBeGreaterThanOrEqual(2);

      // Clear store and verify empty states in CLI and MCP.
      const clearCli = await runCli(["clear"], tmpDir);
      expect(clearCli.code).toBe(0);
      expect(fs.existsSync(storePath)).toBe(false);

      const emptyLastCli = await runCli(["last"], tmpDir);
      expect(emptyLastCli.code).toBe(0);
      expect(emptyLastCli.stdout).toContain("No recorded actions found");

      const emptyTraceMcp = await mcpClient.callTool({
        name: "trace_last_action",
        arguments: {},
      });
      expect(emptyTraceMcp.isError).not.toBe(true);
      expect(extractFirstText(emptyTraceMcp)).toContain("No recorded actions found");

      const emptyErrorsMcp = await mcpClient.callTool({
        name: "whats_broken",
        arguments: {},
      });
      expect(emptyErrorsMcp.isError).not.toBe(true);
      expect(extractFirstText(emptyErrorsMcp)).toContain("0 unique groups");
    } finally {
      if (mcpClient !== null) {
        await mcpClient.close().catch(() => {});
      }
      await stopCliProcess(xrayProc);
    }

    expect(fixturePid).toBeGreaterThan(0);
    await waitForPidGone(fixturePid);
    await assertPortFree(proxyPort);
    await assertPortFree(targetPort);
  }, 30_000);

  it("supports standalone xray proxy mode with WebSocket pass-through", async () => {
    const tmpDir = makeTempDir();
    const targetServer = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
    });
    const wss = new WebSocketServer({ server: targetServer, path: "/ws" });
    wss.on("connection", (socket) => {
      socket.on("message", (data) => {
        socket.send(data.toString());
      });
    });

    await new Promise<void>((resolve) => {
      targetServer.listen(0, "127.0.0.1", () => resolve());
    });
    const targetPort = (targetServer.address() as AddressInfo).port;

    const proxyProc = spawn(
      process.execPath,
      [
        DIST_CLI_PATH,
        "proxy",
        `http://127.0.0.1:${targetPort}`,
        "--port",
        "0",
      ],
      {
        cwd: tmpDir,
        stdio: ["pipe", "pipe", "pipe", "ipc"],
        windowsHide: true,
      },
    );
    proxyProc.stdout?.resume();

    let proxyPort = 0;
    try {
      const match = await waitForStderrMatch(
        proxyProc,
        /\[xray\] listening on (http:\/\/[^\s]+) ->/,
      );
      proxyPort = Number(new URL(match[1] ?? "").port);
      expect(proxyPort).toBeGreaterThan(0);

      const echoed = await new Promise<string>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${proxyPort}/ws`);
        const timer = setTimeout(() => {
          ws.terminate();
          reject(new Error("WebSocket echo timed out"));
        }, 5_000);
        timer.unref();
        ws.once("open", () => {
          ws.send("hmr-reload");
        });
        ws.once("message", (msg) => {
          clearTimeout(timer);
          ws.close();
          resolve(msg.toString());
        });
        ws.once("error", (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });

      expect(echoed).toBe("hmr-reload");
    } finally {
      await stopCliProcess(proxyProc);
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => targetServer.close(() => resolve()));
    }

    await assertPortFree(proxyPort);
  }, 20_000);

  it("updates .gitignore and writes agent configs idempotently with xray init", async () => {
    const tmpDir = makeTempDir();
    const gitignorePath = path.join(tmpDir, ".gitignore");
    const cursorDir = path.join(tmpDir, ".cursor");
    const cursorConfigPath = path.join(cursorDir, "mcp.json");
    const agentsPath = path.join(tmpDir, "AGENTS.md");

    fs.writeFileSync(gitignorePath, "node_modules/\n", "utf8");
    fs.mkdirSync(cursorDir, { recursive: true });
    fs.writeFileSync(
      cursorConfigPath,
      JSON.stringify({ mcpServers: { other: { command: "echo", args: ["hi"] } } }, null, 2),
      "utf8",
    );

    const dryInit = await runCli(["init"], tmpDir);
    expect(dryInit.code).toBe(0);
    expect(dryInit.stdout).toContain("claude mcp add xray -- npx -y @adityapatel555/xray mcp");
    expect(dryInit.stdout).toContain(".cursor/mcp.json");
    expect(dryInit.stdout).toContain("AGENTS.md");
    expect(fs.readFileSync(gitignorePath, "utf8")).toContain(".xray/");
    expect(fs.existsSync(agentsPath)).toBe(false);

    const writeInit1 = await runCli(["init", "--write"], tmpDir);
    expect(writeInit1.code).toBe(0);

    const cursorJson = JSON.parse(fs.readFileSync(cursorConfigPath, "utf8")) as {
      mcpServers: Record<string, { command: string; args: string[] }>;
    };
    expect(cursorJson.mcpServers["other"]).toEqual({
      command: "echo",
      args: ["hi"],
    });
    expect(cursorJson.mcpServers["xray"]).toEqual({
      command: "npx",
      args: ["-y", "@adityapatel555/xray", "mcp"],
    });

    const agentsText1 = fs.readFileSync(agentsPath, "utf8");
    expect(agentsText1).toContain("trace_last_action");
    expect(agentsText1).toContain("whats_broken");

    const writeInit2 = await runCli(["init", "--write"], tmpDir);
    expect(writeInit2.code).toBe(0);

    const gitignoreLines = fs
      .readFileSync(gitignorePath, "utf8")
      .split(/\r?\n/)
      .filter((line) => line.trim() === ".xray/" || line.trim() === ".xray");
    expect(gitignoreLines).toHaveLength(1);

    const agentsText2 = fs.readFileSync(agentsPath, "utf8");
    expect(agentsText2.match(/<!-- xray:start -->/g)).toHaveLength(1);
  });

  it("handles clean empty directories and UTF-8 BOM files in xray init --write", async () => {
    const emptyDir = makeTempDir();
    const initEmpty = await runCli(["init", "--write"], emptyDir);
    expect(initEmpty.code).toBe(0);
    expect(fs.readFileSync(path.join(emptyDir, ".gitignore"), "utf8")).toBe(".xray/\n");
    const emptyCursor = JSON.parse(
      fs.readFileSync(path.join(emptyDir, ".cursor", "mcp.json"), "utf8"),
    ) as { mcpServers: Record<string, { command: string; args: string[] }> };
    expect(emptyCursor.mcpServers["xray"]).toEqual({
      command: "npx",
      args: ["-y", "@adityapatel555/xray", "mcp"],
    });
    expect(fs.readFileSync(path.join(emptyDir, "AGENTS.md"), "utf8")).toContain(
      "<!-- xray:start -->",
    );

    const bomDir = makeTempDir();
    fs.writeFileSync(path.join(bomDir, ".gitignore"), "\uFEFF.xray/\r\nnode_modules/\r\n", "utf8");
    fs.mkdirSync(path.join(bomDir, ".cursor"), { recursive: true });
    fs.writeFileSync(
      path.join(bomDir, ".cursor", "mcp.json"),
      `\uFEFF${JSON.stringify({ mcpServers: { other: { command: "echo", args: ["ok"] } } }, null, 2)}\r\n`,
      "utf8",
    );

    const initBom1 = await runCli(["init", "--write"], bomDir);
    expect(initBom1.code).toBe(0);
    const initBom2 = await runCli(["init", "--write"], bomDir);
    expect(initBom2.code).toBe(0);

    const gitignoreLines = fs
      .readFileSync(path.join(bomDir, ".gitignore"), "utf8")
      .split(/\r?\n/)
      .filter((line) => {
        const t = line.replace(/^\uFEFF/, "").trim();
        return t === ".xray/" || t === ".xray";
      });
    expect(gitignoreLines).toHaveLength(1);

    const bomCursor = JSON.parse(
      fs.readFileSync(path.join(bomDir, ".cursor", "mcp.json"), "utf8"),
    ) as { mcpServers: Record<string, { command: string; args: string[] }> };
    expect(bomCursor.mcpServers["other"]).toEqual({ command: "echo", args: ["ok"] });
    expect(bomCursor.mcpServers["xray"]).toEqual({
      command: "npx",
      args: ["-y", "@adityapatel555/xray", "mcp"],
    });
  });

  it("runs full V2 cross-feature flow with --badge, --db-tap, /__xray/ui SSE, repro prompt, and MCP", async () => {
    const tmpDir = makeTempDir();
    const storePath = path.join(tmpDir, ".xray", "events.ndjson");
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
          if (String(sql).includes("stripe_customer_id")) {
            const err = new Error('ERROR: column "stripe_customer_id" does not exist');
            err.code = "42703";
            throw err;
          }
          return { rowCount: 1, rows: [{ id: 1 }] };
        }
      }
      class Pool {
        async query(sql, values) { return new Client().query(sql, values); }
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
            if (String(sql).includes("items")) {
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

    const v2Secrets = [
      "secret-pg-email@example.com",
      "secret-sqlite-sku",
      "secret-prisma-email@example.com",
      "secret-v2-bearer",
      "secret-v2-password",
      "secret-v2-cookie",
    ];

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
        if (req.method === "GET" && req.url === "/") {
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'",
          });
          res.end('<!doctype html><html><head><title>V2</title></head><body><button id="pay-btn">Pay $49</button></body></html>');
          return;
        }
        if (req.method === "POST" && req.url === "/api/pay") {
          req.resume();
          req.once("end", async () => {
            try { await pool.query("SELECT stripe_customer_id FROM users WHERE email = $1", ["secret-pg-email@example.com"]); } catch {}
            try { sqlite.prepare("INSERT INTO items (sku) VALUES (?)").run("secret-sqlite-sku"); } catch {}
            try { await prisma.order.create({ data: { email: "secret-prisma-email@example.com", totalCents: 4900 } }); } catch {}
            const err = new Error("Checkout DB pipeline failed");
            console.error(err.stack);
            res.writeHead(500, {
              "Content-Type": "application/json; charset=utf-8",
              "Set-Cookie": "session=secret-v2-cookie; HttpOnly",
            });
            res.end(JSON.stringify({ error: "checkout failed" }));
          });
          return;
        }
        res.writeHead(404);
        res.end("Not Found");
      });

      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        console.log("V2 app listening on http://127.0.0.1:" + addr.port);
      });`,
    );

    const xrayProc = spawn(
      process.execPath,
      [
        DIST_CLI_PATH,
        "dev",
        "--port",
        "0",
        "--no-open",
        "--badge",
        "--db-tap",
        "--",
        process.execPath,
        appPath,
      ],
      {
        cwd: tmpDir,
        stdio: ["pipe", "pipe", "pipe", "ipc"],
        windowsHide: true,
      },
    );
    xrayProc.stdout?.resume();
    const stderrCap = captureChildStderr(xrayProc);

    let proxyUrl = "";
    let proxyPort = 0;
    let targetPort = 0;
    let sse: Awaited<ReturnType<typeof openSseStream>> | null = null;
    let mcpClient: Client | null = null;

    try {
      const listenMatch = await stderrCap.waitFor(
        /\[xray\] listening on (http:\/\/[^\s]+) -> (http:\/\/[^\s]+)/,
      );
      await stderrCap.waitFor(/\[xray\] db-tap: enabled/);
      const fullStderr = stderrCap.getStderr();
      expect(fullStderr).toContain("[xray] listening on");
      expect(fullStderr).toContain("[xray] timeline UI:");
      expect(fullStderr).toContain("[xray] corner badge: enabled (--badge)");
      expect(fullStderr).toContain("[xray] db-tap: enabled (errors + slow >=200ms)");

      proxyUrl = listenMatch[1] ?? "";
      const targetUrl = listenMatch[2] ?? "";
      proxyPort = Number(new URL(proxyUrl).port);
      targetPort = Number(new URL(targetUrl).port);
      expect(proxyPort).toBeGreaterThan(0);
      expect(targetPort).toBeGreaterThan(0);

      // Verify --badge injection & CSP safety.
      const htmlRes = await fetch(`${proxyUrl}/`);
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html).toContain('<script src="/__xray/client.js"></script>');
      expect(html).toContain('<script src="/__xray/badge.js" defer></script>');
      const csp = htmlRes.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("style-src");
      expect(csp).toContain("'self'");
      expect(csp).not.toContain("'unsafe-inline'");

      const badgeJsRes = await fetch(`${proxyUrl}/__xray/badge.js`);
      expect(badgeJsRes.status).toBe(200);
      expect(await badgeJsRes.text()).toContain("__XRAY_BADGE_INSTALLED__");

      const badgeCssRes = await fetch(`${proxyUrl}/__xray/badge.css`);
      expect(badgeCssRes.status).toBe(200);
      expect(await badgeCssRes.text()).toContain(":host");

      // Verify /__xray/ui assets.
      const uiHtmlRes = await fetch(`${proxyUrl}/__xray/ui`);
      expect(uiHtmlRes.status).toBe(200);
      expect(uiHtmlRes.headers.get("content-type")).toContain("text/html");

      const uiCssRes = await fetch(`${proxyUrl}/__xray/ui.css`);
      expect(uiCssRes.status).toBe(200);
      expect(uiCssRes.headers.get("content-type")).toContain("text/css");

      const uiJsRes = await fetch(`${proxyUrl}/__xray/ui.js`);
      expect(uiJsRes.status).toBe(200);
      expect(uiJsRes.headers.get("content-type")).toContain("application/javascript");

      // Open live SSE stream before driving the failing action.
      sse = await openSseStream(`${proxyUrl}/__xray/api/stream`);
      await sse.waitFor("event: ready");

      const uiIngestRes = await fetch(`${proxyUrl}/__xray/ingest`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify([
          {
            kind: "ui_action",
            actionId: "a-v2",
            actionType: "click",
            route: "/checkout",
            target: "button#pay-btn",
            label: "Pay $49",
            component: "CheckoutButton",
            componentFile: "src/components/CheckoutButton.tsx:42",
          },
        ]),
      });
      expect(uiIngestRes.status).toBe(204);

      const payRes = await fetch(`${proxyUrl}/api/pay`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Xray-Action": "a-v2",
          Authorization: "Bearer secret-v2-bearer",
        },
        body: JSON.stringify({
          plan: "pro",
          password: "secret-v2-password",
        }),
      });
      expect(payRes.status).toBe(500);

      const consoleIngestRes = await fetch(`${proxyUrl}/__xray/ingest`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify([
          {
            kind: "console_error",
            actionId: "a-v2",
            source: "unhandledrejection",
            route: "/checkout",
            message: "TypeError: Cannot read properties of undefined (reading 'url')",
            stack: ["at onPayClick (http://127.0.0.1/checkout:42:31)"],
          },
        ]),
      });
      expect(consoleIngestRes.status).toBe(204);

      await sse.waitFor("event: events");
      const rawStore = await waitForFileContent(
        storePath,
        (content) =>
          content.includes("42703") &&
          content.includes("SQLITE_CONSTRAINT_UNIQUE") &&
          content.includes("P2002"),
        6_000,
      );

      for (const secret of v2Secrets) {
        expect(rawStore).not.toContain(secret);
      }
      expect(rawStore).toContain('"string"');
      expect(rawStore).toContain("data.email:string");
      expect(rawStore).toContain("data.totalCents:int");

      // Verify /__xray/api/* endpoints.
      const actionsRes = await fetch(`${proxyUrl}/__xray/api/actions`);
      expect(actionsRes.status).toBe(200);
      const actionsJson = (await actionsRes.json()) as {
        actions: Array<{
          actionId: string;
          component?: string;
          componentFile?: string;
          hasErrors: boolean;
        }>;
      };
      const v2Action = actionsJson.actions.find((a) => a.actionId === "a-v2");
      expect(v2Action).toMatchObject({
        actionId: "a-v2",
        component: "CheckoutButton",
        componentFile: "src/components/CheckoutButton.tsx:42",
        hasErrors: true,
      });

      const traceApiRes = await fetch(`${proxyUrl}/__xray/api/trace?actionId=a-v2`);
      expect(traceApiRes.status).toBe(200);
      const traceApiJson = (await traceApiRes.json()) as {
        trace: {
          steps: Array<{
            channel: string;
            timeCorrelated?: boolean;
            event: { kind: string; engine?: string; actionId?: string };
          }>;
        };
        formatted: string;
        reproPrompt: string;
      };
      const channels = new Set(traceApiJson.trace.steps.map((s) => s.channel));
      expect(channels.has("ui")).toBe(true);
      expect(channels.has("http")).toBe(true);
      expect(channels.has("db")).toBe(true);
      expect(channels.has("console")).toBe(true);
      const dbSteps = traceApiJson.trace.steps.filter(
        (s) => s.event.kind === "db_query",
      );
      expect(dbSteps.map((s) => s.event.engine).sort()).toEqual([
        "postgres",
        "prisma",
        "sqlite",
      ]);
      for (const dbStep of dbSteps) {
        expect(dbStep.event.actionId).toBe("a-v2");
        expect(dbStep.timeCorrelated).not.toBe(true);
      }
      for (const output of [traceApiJson.formatted, traceApiJson.reproPrompt]) {
        expect(output).toContain("CheckoutButton");
        expect(output).toContain("src/components/CheckoutButton.tsx:42");
        expect(output).toContain("[db]");
        expect(output).toContain("42703");
        expect(output).toContain("SQLITE_CONSTRAINT_UNIQUE");
        expect(output).toContain("P2002");
        for (const secret of v2Secrets) {
          expect(output).not.toContain(secret);
        }
      }

      const errorsApiRes = await fetch(`${proxyUrl}/__xray/api/errors`);
      expect(errorsApiRes.status).toBe(200);
      const errorsApiJson = (await errorsApiRes.json()) as {
        groups: Array<{ category: string; summary: string }>;
        formatted: string;
      };
      expect(errorsApiJson.groups.filter((g) => g.category === "db")).toHaveLength(3);
      for (const secret of v2Secrets) {
        expect(errorsApiJson.formatted).not.toContain(secret);
      }

      // Verify CLI last, last --prompt, and errors.
      const lastCli = await runCli(["last"], tmpDir);
      expect(lastCli.code).toBe(0);
      expect(lastCli.stdout).toContain("<CheckoutButton>");
      expect(lastCli.stdout).toContain("src/components/CheckoutButton.tsx:42");
      expect(lastCli.stdout).toContain("[db]");
      expect(lastCli.stdout).toContain("42703");
      expect(lastCli.stdout).toContain("SQLITE_CONSTRAINT_UNIQUE");
      expect(lastCli.stdout).toContain("P2002");
      for (const secret of v2Secrets) {
        expect(lastCli.stdout).not.toContain(secret);
      }

      const promptCli = await runCli(["last", "--prompt"], tmpDir);
      expect(promptCli.code).toBe(0);
      expect(promptCli.stdout).toContain("Fix this runtime bug");
      expect(promptCli.stdout).toContain("CheckoutButton");
      expect(promptCli.stdout).toContain("src/components/CheckoutButton.tsx:42");
      expect(promptCli.stdout).toContain("### Causal Trace");
      expect(promptCli.stdout).toContain("[db]");
      for (const secret of v2Secrets) {
        expect(promptCli.stdout).not.toContain(secret);
      }

      const errorsCli = await runCli(["errors"], tmpDir);
      expect(errorsCli.code).toBe(0);
      expect(errorsCli.stdout).toContain("DB [postgres 42703]");
      expect(errorsCli.stdout).toContain("DB [sqlite SQLITE_CONSTRAINT_UNIQUE]");
      expect(errorsCli.stdout).toContain("DB [prisma P2002]");
      for (const secret of v2Secrets) {
        expect(errorsCli.stdout).not.toContain(secret);
      }

      // Verify stdio MCP against the V2 store with unchanged 2-tool schema budget.
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [DIST_CLI_PATH, "mcp"],
        cwd: tmpDir,
        stderr: "pipe",
      });
      mcpClient = new Client({ name: "xray-v2-e2e-client", version: "0.2.0" });
      await mcpClient.connect(transport);

      const listResult = await mcpClient.listTools();
      expect(listResult.tools.map((t) => t.name).sort()).toEqual([
        "trace_last_action",
        "whats_broken",
      ]);
      expect(Buffer.byteLength(JSON.stringify(listResult.tools), "utf8")).toBeLessThanOrEqual(1400);

      const mcpTrace = extractFirstText(
        await mcpClient.callTool({ name: "trace_last_action", arguments: {} }),
      );
      expect(mcpTrace).toContain("<CheckoutButton>");
      expect(mcpTrace).toContain("src/components/CheckoutButton.tsx:42");
      expect(mcpTrace).toContain("[db]");
      expect(mcpTrace).toContain("42703");
      expect(mcpTrace).toContain("SQLITE_CONSTRAINT_UNIQUE");
      expect(mcpTrace).toContain("P2002");
      expect(mcpTrace).toContain("[REDACTED]");
      for (const secret of v2Secrets) {
        expect(mcpTrace).not.toContain(secret);
      }

      const mcpErrors = extractFirstText(
        await mcpClient.callTool({ name: "whats_broken", arguments: {} }),
      );
      expect(mcpErrors).toContain("DB [postgres 42703]");
      expect(mcpErrors).toContain("DB [sqlite SQLITE_CONSTRAINT_UNIQUE]");
      expect(mcpErrors).toContain("DB [prisma P2002]");
      for (const secret of v2Secrets) {
        expect(mcpErrors).not.toContain(secret);
      }

      // Verify /__xray/api/clear origin protection and SSE cleared frame.
      const crossOriginClear = await fetch(`${proxyUrl}/__xray/api/clear`, {
        method: "POST",
        headers: { Origin: "http://evil.example" },
      });
      expect(crossOriginClear.status).toBe(403);

      const sameOriginClear = await fetch(`${proxyUrl}/__xray/api/clear`, {
        method: "POST",
        headers: { Origin: proxyUrl },
      });
      expect(sameOriginClear.status).toBe(200);
      await sse.waitFor("event: cleared");
      expect(fs.existsSync(storePath)).toBe(false);
    } finally {
      sse?.close();
      if (mcpClient !== null) {
        await mcpClient.close().catch(() => {});
      }
      await stopCliProcess(xrayProc);
    }

    await assertPortFree(proxyPort);
    await assertPortFree(targetPort);
  }, 30_000);

  it("supports standalone xray proxy --badge --db-tap with built db-tap programmatic export", async () => {
    const tmpDir = makeTempDir();
    const storePath = path.join(tmpDir, ".xray", "events.ndjson");
    const targetServer = http.createServer((req, res) => {
      if (req.url === "/") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<!doctype html><html><head></head><body><h1>Proxy V2</h1></body></html>");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
    });

    await new Promise<void>((resolve) => {
      targetServer.listen(0, "127.0.0.1", () => resolve());
    });
    const targetPort = (targetServer.address() as AddressInfo).port;

    const proxyProc = spawn(
      process.execPath,
      [
        DIST_CLI_PATH,
        "proxy",
        `http://127.0.0.1:${targetPort}`,
        "--port",
        "0",
        "--badge",
        "--db-tap",
        "--db-tap-token",
        "proxy-e2e-token",
      ],
      {
        cwd: tmpDir,
        stdio: ["pipe", "pipe", "pipe", "ipc"],
        windowsHide: true,
      },
    );
    proxyProc.stdout?.resume();
    const stderrCap = captureChildStderr(proxyProc);

    let proxyPort = 0;
    try {
      const listenMatch = await stderrCap.waitFor(
        /\[xray\] listening on (http:\/\/[^\s]+) ->/,
      );
      await stderrCap.waitFor(/\[xray\] db-tap: enabled/);
      const proxyUrl = listenMatch[1] ?? "";
      proxyPort = Number(new URL(proxyUrl).port);
      expect(proxyPort).toBeGreaterThan(0);

      const stderrText = stderrCap.getStderr();
      expect(stderrText).toContain(`XRAY_INGEST_URL=${proxyUrl}/__xray/ingest`);
      expect(stderrText).toContain("XRAY_DB_TAP_TOKEN=proxy-e2e-token");

      const htmlRes = await fetch(`${proxyUrl}/`);
      expect(htmlRes.status).toBe(200);
      expect(await htmlRes.text()).toContain('<script src="/__xray/badge.js" defer></script>');

      const badgeCssRes = await fetch(`${proxyUrl}/__xray/badge.css`);
      expect(badgeCssRes.status).toBe(200);

      // Token-gated db_query ingestion rejects missing or wrong tokens.
      const dbPayload = JSON.stringify([
        {
          kind: "db_query",
          engine: "postgres",
          sql: "SELECT 1",
          durationMs: 5,
        },
      ]);
      const noTokenRes = await fetch(`${proxyUrl}/__xray/ingest`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: dbPayload,
      });
      expect(noTokenRes.status).toBe(401);

      const wrongTokenRes = await fetch(`${proxyUrl}/__xray/ingest`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Xray-Token": "wrong-token",
        },
        body: dbPayload,
      });
      expect(wrongTokenRes.status).toBe(401);

      // Dynamically import built dist/db-tap.js programmatic subpath export.
      const dbTapMod = (await import(pathToFileURL(DIST_DB_TAP_PATH).href)) as {
        tapPg: <T>(
          client: T,
          opts?: { ingestUrl?: string; token?: string },
        ) => T;
        tapSqlite: <T>(
          db: T,
          opts?: { ingestUrl?: string; token?: string },
        ) => T;
        runWithActionId: <T>(actionId: string, fn: () => T) => T;
      };

      const tapOpts = {
        ingestUrl: `${proxyUrl}/__xray/ingest`,
        token: "proxy-e2e-token",
      };

      const pgSecret = "proxy-pg-secret-value-123";
      const pgPool = dbTapMod.tapPg(
        {
          async query(_sql: string, _values?: unknown[]) {
            const err = new Error('ERROR: relation "invoices" does not exist') as Error & {
              code?: string;
            };
            err.code = "42P01";
            throw err;
          },
        },
        tapOpts,
      );

      await dbTapMod.runWithActionId("a-proxy", async () => {
        await pgPool
          .query("SELECT * FROM invoices WHERE token = $1", [pgSecret])
          .catch(() => {});
      });

      // Also exercise real node:sqlite DatabaseSync on Node 22.5+/26+.
      let usedNodeSqlite = false;
      const sqliteSecret = "proxy-sqlite-secret-value-456";
      try {
        const nodeSqlite = (await import("node:sqlite")) as {
          DatabaseSync: new (filename: string) => {
            exec: (sql: string) => void;
            prepare: (sql: string) => { get: (...params: unknown[]) => unknown };
            close: () => void;
          };
        };
        const db = dbTapMod.tapSqlite(
          new nodeSqlite.DatabaseSync(":memory:"),
          tapOpts,
        );
        db.exec("CREATE TABLE orders (id INTEGER PRIMARY KEY)");
        dbTapMod.runWithActionId("a-proxy", () => {
          try {
            db.prepare("SELECT missing_col FROM orders WHERE note = ?").get(
              sqliteSecret,
            );
          } catch {
            // Expected failing SQLite query.
          }
        });
        db.close();
        usedNodeSqlite = true;
      } catch {
        // node:sqlite unavailable on Node 20.
      }

      const rawStore = await waitForFileContent(
        storePath,
        (content) =>
          content.includes("42P01") &&
          (!usedNodeSqlite || content.includes("missing_col")),
        5_000,
      );
      expect(rawStore).toContain('"a-proxy"');
      expect(rawStore).toContain('"string"');
      expect(rawStore).not.toContain(pgSecret);
      expect(rawStore).not.toContain(sqliteSecret);
    } finally {
      await stopCliProcess(proxyProc);
      await new Promise<void>((resolve) => targetServer.close(() => resolve()));
    }

    await assertPortFree(proxyPort);
  }, 25_000);
});
