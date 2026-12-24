import { describe, expect, it } from "vitest";
import {
  PortDetector,
  detectPortFromLine,
  stripAnsi,
} from "../src/capture/port-detect.js";

describe("port-detect", () => {
  it("strips ANSI CSI and OSC escape codes cleanly", () => {
    const raw =
      "\x1b]0;Vite Dev\x07  \x1b[32m➜\x1b[39m  \x1b[1mLocal\x1b[22m:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m";
    expect(stripAnsi(raw)).toBe("  ➜  Local:   http://localhost:5173/");
  });

  it("detects Vite ANSI-split, Next.js, Astro, Fastify IPv6, and 0.0.0.0 URLs", () => {
    expect(
      detectPortFromLine(
        "  \x1b[32m➜\x1b[39m  \x1b[1mLocal\x1b[22m:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m",
      ),
    ).toMatchObject({
      url: "http://localhost:5173",
      protocol: "http",
      host: "localhost",
      port: 5173,
    });

    expect(
      detectPortFromLine("   - Local:        http://localhost:3000"),
    ).toMatchObject({
      url: "http://localhost:3000",
      host: "localhost",
      port: 3000,
    });

    expect(
      detectPortFromLine("┃ Local    http://localhost:4321/"),
    ).toMatchObject({
      url: "http://localhost:4321",
      port: 4321,
    });

    expect(
      detectPortFromLine("Server listening at http://[::1]:3001"),
    ).toMatchObject({
      url: "http://[::1]:3001",
      host: "[::1]",
      port: 3001,
    });

    expect(
      detectPortFromLine("Server listening on http://0.0.0.0:8080"),
    ).toMatchObject({
      url: "http://127.0.0.1:8080",
      host: "127.0.0.1",
      port: 8080,
    });

    expect(
      detectPortFromLine("HTTPS server ready at https://127.0.0.1:8443/app"),
    ).toMatchObject({
      url: "https://127.0.0.1:8443",
      protocol: "https",
      host: "127.0.0.1",
      port: 8443,
    });
  });

  it("detects bare listening port keywords when no full URL is printed", () => {
    expect(detectPortFromLine("Listening on port 3000")).toMatchObject({
      url: "http://127.0.0.1:3000",
      host: "127.0.0.1",
      port: 3000,
    });

    expect(detectPortFromLine("Express server running on :4005")).toMatchObject({
      url: "http://127.0.0.1:4005",
      port: 4005,
    });

    expect(detectPortFromLine("Ready at 127.0.0.1:9000")).toMatchObject({
      url: "http://127.0.0.1:9000",
      port: 9000,
    });
  });

  it("ignores errors, non-HTTP schemes, external/LAN URLs, and excluded ports", () => {
    expect(
      detectPortFromLine("Error: listen EADDRINUSE: address already in use :::3000"),
    ).toBeNull();
    expect(
      detectPortFromLine("Error: connect ECONNREFUSED 127.0.0.1:5432"),
    ).toBeNull();
    expect(
      detectPortFromLine("FATAL: server failed on http://localhost:3000"),
    ).toBeNull();

    expect(
      detectPortFromLine("Connected to postgres://localhost:5432/app"),
    ).toBeNull();
    expect(
      detectPortFromLine("Redis ready at redis://127.0.0.1:6379"),
    ).toBeNull();
    expect(
      detectPortFromLine("HMR socket listening on ws://localhost:24678"),
    ).toBeNull();

    expect(
      detectPortFromLine("➜  Network: http://192.168.1.42:5173/"),
    ).toBeNull();
    expect(
      detectPortFromLine("Learn more: https://nextjs.org/docs/messages"),
    ).toBeNull();

    expect(
      detectPortFromLine("Local: http://localhost:4100/ | Ready: http://localhost:3000/", {
        excludePorts: [4100],
      }),
    ).toMatchObject({
      url: "http://localhost:3000",
      port: 3000,
    });

    expect(
      detectPortFromLine("Listening on port 99999"),
    ).toBeNull();
  });

  it("handles chunk splits mid-port and flush() without misdetection", () => {
    const detector = new PortDetector();

    expect(detector.push("  Local: http://localhost:30")).toBeNull();
    expect(detector.detected).toBeNull();
    expect(detector.push("00\n")).toMatchObject({
      url: "http://localhost:3000",
      port: 3000,
    });

    // Subsequent lines are ignored once detected.
    expect(detector.push("http://localhost:9999\n")).toBeNull();
    expect(detector.detected?.port).toBe(3000);

    detector.reset();
    expect(detector.detected).toBeNull();
    expect(detector.push("Listening on http://localhost:5174")).toBeNull();
    expect(detector.flush()).toMatchObject({
      url: "http://localhost:5174",
      port: 5174,
    });
  });

  it("detects early from incomplete chunk once URL ends with a non-digit delimiter", () => {
    const detector = new PortDetector();
    const detected = detector.push("Local: http://localhost:5173/ ");
    expect(detected).toMatchObject({
      url: "http://localhost:5173",
      port: 5173,
    });
  });
});
