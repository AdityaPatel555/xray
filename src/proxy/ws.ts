import type { IncomingMessage } from "node:http";
import net from "node:net";
import type { Duplex } from "node:stream";
import tls from "node:tls";

export interface WsProxyOptions {
  targetUrl: URL;
  activeSockets?: Set<Duplex>;
  changeOrigin?: boolean;
  onError?: (err: Error) => void;
}

function joinTargetPath(targetPathname: string, reqUrl: string): string {
  const normalizedBase =
    !targetPathname || targetPathname === "/"
      ? ""
      : targetPathname.replace(/\/+$/, "");
  if (!normalizedBase) {
    return reqUrl.startsWith("/") ? reqUrl : `/${reqUrl}`;
  }
  const suffix = reqUrl.startsWith("/") ? reqUrl : `/${reqUrl}`;
  return `${normalizedBase}${suffix}`;
}

function safeDestroy(socket: Duplex): void {
  try {
    if (!socket.destroyed) {
      socket.destroy();
    }
  } catch {
    // Ignore socket teardown errors.
  }
}

function safeWriteAndDestroy(socket: Duplex, response: string): void {
  try {
    if (socket.writable && !socket.destroyed) {
      socket.write(response, () => {
        safeDestroy(socket);
      });
      return;
    }
  } catch {
    // Ignore write failures during error teardown.
  }
  safeDestroy(socket);
}

function matchesIncomingProxyHost(
  originHeader: string,
  incomingHost: string | undefined,
): boolean {
  if (!incomingHost) {
    return false;
  }
  const lowerOrigin = originHeader.trim().toLowerCase();
  const lowerHost = incomingHost.trim().toLowerCase();
  return (
    lowerOrigin === `http://${lowerHost}` || lowerOrigin === `https://${lowerHost}`
  );
}

function buildUpgradeRequest(
  req: IncomingMessage,
  targetUrl: URL,
  changeOrigin: boolean,
): string {
  const upstreamPath = joinTargetPath(targetUrl.pathname, req.url ?? "/");
  const lines: string[] = [];
  let hasHost = false;

  const rawHeaders = req.rawHeaders;
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    const name = rawHeaders[i];
    const value = rawHeaders[i + 1];
    if (name === undefined || value === undefined) {
      continue;
    }

    const lower = name.toLowerCase();
    if (lower === "host") {
      lines.push(`${name}: ${targetUrl.host}`);
      hasHost = true;
    } else if (
      changeOrigin &&
      lower === "origin" &&
      matchesIncomingProxyHost(value, req.headers.host)
    ) {
      lines.push(`${name}: ${targetUrl.origin}`);
    } else {
      lines.push(`${name}: ${value}`);
    }
  }

  if (!hasHost) {
    lines.push(`Host: ${targetUrl.host}`);
  }

  const method = req.method ?? "GET";
  const httpVersion = req.httpVersion || "1.1";
  return `${method} ${upstreamPath} HTTP/${httpVersion}\r\n${lines.join("\r\n")}\r\n\r\n`;
}

export function handleWebSocketUpgrade(
  req: IncomingMessage,
  clientSocket: Duplex,
  head: Buffer,
  options: WsProxyOptions,
): void {
  const reqUrl = req.url ?? "/";
  if (reqUrl.startsWith("/__xray/")) {
    safeWriteAndDestroy(
      clientSocket,
      "HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n",
    );
    return;
  }

  clientSocket.pause();

  const { targetUrl, activeSockets, onError } = options;
  const changeOrigin = options.changeOrigin ?? true;
  const isSecure =
    targetUrl.protocol === "https:" || targetUrl.protocol === "wss:";
  const host = targetUrl.hostname;
  const port = Number(targetUrl.port) || (isSecure ? 443 : 80);

  if (activeSockets) {
    activeSockets.add(clientSocket);
    clientSocket.once("close", () => {
      activeSockets.delete(clientSocket);
    });
  }

  const upstreamSocket: net.Socket | tls.TLSSocket = isSecure
    ? tls.connect({ host, port, servername: host, rejectUnauthorized: false })
    : net.connect({ host, port });

  if (activeSockets) {
    activeSockets.add(upstreamSocket);
    upstreamSocket.once("close", () => {
      activeSockets.delete(upstreamSocket);
    });
  }

  if (clientSocket instanceof net.Socket) {
    clientSocket.setNoDelay(true);
  }
  upstreamSocket.setNoDelay(true);

  let connected = false;
  let closed = false;

  const teardown = (): void => {
    if (closed) {
      return;
    }
    closed = true;
    safeDestroy(clientSocket);
    safeDestroy(upstreamSocket);
  };

  clientSocket.on("error", (err) => {
    onError?.(err);
    teardown();
  });

  clientSocket.on("close", () => {
    teardown();
  });

  upstreamSocket.on("error", (err) => {
    onError?.(err);
    if (!connected && !closed) {
      closed = true;
      safeWriteAndDestroy(
        clientSocket,
        "HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n",
      );
      safeDestroy(upstreamSocket);
      return;
    }
    teardown();
  });

  upstreamSocket.on("close", () => {
    teardown();
  });

  const connectEvent = isSecure ? "secureConnect" : "connect";
  upstreamSocket.once(connectEvent, () => {
    if (closed) {
      return;
    }
    connected = true;

    try {
      const upgradeRequest = buildUpgradeRequest(req, targetUrl, changeOrigin);
      upstreamSocket.write(upgradeRequest);
      if (head.length > 0) {
        upstreamSocket.write(head);
      }

      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
      clientSocket.resume();
    } catch (err) {
      onError?.(err instanceof Error ? err : new Error(String(err)));
      teardown();
    }
  });
}
