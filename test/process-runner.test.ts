import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  detectDevCommand,
  startProcessRunner,
} from "../src/capture/process-runner.js";
import { RingBuffer } from "../src/store/ring-buffer.js";

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

function canConnectPort(port: number, host = "127.0.0.1"): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    const done = (ok: boolean): void => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(300);
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.once("timeout", () => done(false));
  });
}

async function waitUntil(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 5000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

describe("process-runner", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "xray-runner-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("detects package manager from packageManager field and lockfiles", () => {
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({ scripts: { dev: "vite" }, packageManager: "pnpm@9.0.0" }),
    );
    expect(detectDevCommand(tmpDir)).toEqual({
      command: "pnpm",
      args: ["dev"],
      label: "pnpm dev",
    });

    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({ scripts: { dev: "vite" } }),
    );
    fs.writeFileSync(path.join(tmpDir, "bun.lockb"), "");
    expect(detectDevCommand(tmpDir)).toEqual({
      command: "bun",
      args: ["dev"],
      label: "bun dev",
    });

    fs.rmSync(path.join(tmpDir, "bun.lockb"));
    fs.writeFileSync(path.join(tmpDir, "yarn.lock"), "");
    expect(detectDevCommand(tmpDir)).toEqual({
      command: "yarn",
      args: ["dev"],
      label: "yarn dev",
    });

    fs.rmSync(path.join(tmpDir, "yarn.lock"));
    expect(detectDevCommand(tmpDir)).toEqual({
      command: "npm",
      args: ["run", "dev"],
      label: "npm run dev",
    });
  });

  it("throws an actionable error when package.json lacks a dev script", () => {
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({ scripts: { start: "node server.js" } }),
    );
    expect(() => detectDevCommand(tmpDir)).toThrow(/No "dev" script found/);
  });

  it("throws an actionable error when package.json is missing", () => {
    expect(() => detectDevCommand(tmpDir)).toThrow(/No package\.json found/);
  });

  it("parses UTF-8 BOM package.json and reports invalid JSON clearly", () => {
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      `\uFEFF${JSON.stringify({ scripts: { dev: "vite" } })}`,
      "utf8",
    );
    expect(detectDevCommand(tmpDir)).toEqual({
      command: "npm",
      args: ["run", "dev"],
      label: "npm run dev",
    });

    fs.writeFileSync(path.join(tmpDir, "package.json"), "{ invalid json", "utf8");
    expect(() => detectDevCommand(tmpDir)).toThrow(/Invalid package\.json/);
  });

  it("detects ANSI-styled port, passes output untouched, and persists redacted server logs", async () => {
    const scriptPath = path.join(tmpDir, "mock-server.mjs");
    fs.writeFileSync(
      scriptPath,
      [
        "import http from 'node:http';",
        "const srv = http.createServer((_req, res) => res.end('ok'));",
        "srv.listen(0, '127.0.0.1', () => {",
        "  const { port } = srv.address();",
        "  process.stdout.write(`\\x1b[32mLocal:\\x1b[39m \\x1b[36mhttp://localhost:\\x1b[1m${port}\\x1b[22m/\\x1b[39m\\n`);",
        "  console.error('Error: token sk-secret1234567890abcdef failed\\n    at charge (src/pay.ts:12:5)');",
        "});",
      ].join("\n"),
    );

    const store = new RingBuffer({ dir: path.join(tmpDir, ".xray") });
    let capturedOut = "";
    let capturedErr = "";

    const runner = startProcessRunner({
      command: [process.execPath, scriptPath],
      cwd: tmpDir,
      store,
      passthroughOutput: true,
      stdout: {
        write: (chunk: Buffer | string) => {
          capturedOut += chunk.toString();
          return true;
        },
      } as unknown as NodeJS.WritableStream,
      stderr: {
        write: (chunk: Buffer | string) => {
          capturedErr += chunk.toString();
          return true;
        },
      } as unknown as NodeJS.WritableStream,
      logParserOptions: { flushDelayMs: 25 },
    });

    try {
      const detected = await runner.waitForPort(5000);
      expect(detected.protocol).toBe("http");
      expect(detected.host).toBe("localhost");
      expect(detected.port).toBeGreaterThan(0);

      await waitUntil(() => store.readAll().length >= 1, 3000);
      const events = store.readAll();
      expect(events).toHaveLength(1);
      expect(events[0]?.kind).toBe("server_log");
      if (events[0]?.kind === "server_log") {
        expect(events[0].category).toBe("stack_trace");
        expect(events[0].message).not.toContain("sk-secret1234567890abcdef");
        expect(events[0].message).toContain("[REDACTED]");
      }
      expect(capturedOut).toContain("\x1b[32mLocal:\x1b[39m");
      expect(capturedErr).toContain("sk-secret1234567890abcdef");
    } finally {
      await runner.stop(3000);
    }
  });

  it("terminates parent and grandchild process tree cleanly on stop()", async () => {
    const grandchildScript = path.join(tmpDir, "grandchild.mjs");
    const parentScript = path.join(tmpDir, "parent.mjs");
    const infoFile = path.join(tmpDir, "grandchild.json");

    fs.writeFileSync(
      grandchildScript,
      [
        "import fs from 'node:fs';",
        "import http from 'node:http';",
        `const infoFile = ${JSON.stringify(infoFile)};`,
        "const srv = http.createServer((_req, res) => res.end('alive'));",
        "srv.listen(0, '127.0.0.1', () => {",
        "  const { port } = srv.address();",
        "  fs.writeFileSync(infoFile, JSON.stringify({ pid: process.pid, port }));",
        "  console.log(`Server ready at http://127.0.0.1:${port}`);",
        "});",
      ].join("\n"),
    );

    fs.writeFileSync(
      parentScript,
      [
        "import { spawn } from 'node:child_process';",
        `const child = spawn(process.execPath, [${JSON.stringify(grandchildScript)}], { stdio: 'inherit' });`,
        "child.on('exit', (code) => process.exit(code ?? 0));",
        "setInterval(() => {}, 10_000);",
      ].join("\n"),
    );

    const runner = startProcessRunner({
      command: [process.execPath, parentScript],
      cwd: tmpDir,
      passthroughOutput: false,
    });

    const detected = await runner.waitForPort(5000);
    expect(detected.port).toBeGreaterThan(0);

    const ready = await waitUntil(() => fs.existsSync(infoFile), 3000);
    expect(ready).toBe(true);
    const info = JSON.parse(fs.readFileSync(infoFile, "utf8")) as {
      pid: number;
      port: number;
    };

    expect(await canConnectPort(info.port)).toBe(true);

    await runner.stop(5000);

    const portClosed = await waitUntil(
      async () => !(await canConnectPort(info.port)),
      5000,
    );
    const pidDead = await waitUntil(() => !isPidAlive(info.pid), 5000);
    expect(portClosed).toBe(true);
    expect(pidDead).toBe(true);
  });

  it("rejects waitForPort() with exit status and recent output when process exits early", async () => {
    const scriptPath = path.join(tmpDir, "crash.mjs");
    fs.writeFileSync(
      scriptPath,
      "console.error('fatal config missing'); process.exit(2);",
    );

    const runner = startProcessRunner({
      command: [process.execPath, scriptPath],
      cwd: tmpDir,
      passthroughOutput: false,
    });

    await expect(runner.waitForPort(5000)).rejects.toThrow(
      /exit code 2[\s\S]*fatal config missing/,
    );
    await runner.stop(2000);
  });
});
