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
import { fileURLToPath } from "node:url";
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
  const needsBuild =
    !fs.existsSync(DIST_CLI_PATH) ||
    fs.statSync(DIST_CLI_PATH).mtimeMs < collectSourceMtime(SRC_DIR);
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

describe("xray Phase 4 end-to-end", () => {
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

      // Verify HTML injection and client script endpoint.
      const htmlRes = await fetch(`${proxyUrl}/`);
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html).toContain('<script src="/__xray/client.js"></script>');
      expect(html).toContain('id="pay-btn"');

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
      mcpClient = new Client({ name: "xray-e2e-client", version: "0.1.0" });
      await mcpClient.connect(transport);

      const listResult = await mcpClient.listTools();
      const toolNames = listResult.tools.map((t) => t.name).sort();
      expect(toolNames).toEqual(["trace_last_action", "whats_broken"]);
      expect(JSON.stringify(listResult.tools).length).toBeLessThan(1600);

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
});
