import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const INDEX_PATH = fileURLToPath(new URL("./index.html", import.meta.url));
const INDEX_HTML = fs.readFileSync(INDEX_PATH, "utf8");
const HOST = "127.0.0.1";
const PORT =
  process.env["PORT"] !== undefined ? Number(process.env["PORT"]) : 3456;

let sqliteDb;

function maybeRunSqliteCheckout(email) {
  if (!process.env["XRAY_DB_TAP_TOKEN"]) {
    return;
  }
  try {
    if (!sqliteDb) {
      const req = createRequire(import.meta.url);
      const { DatabaseSync } = req("node:sqlite");
      sqliteDb = new DatabaseSync(":memory:");
      sqliteDb.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT)");
    }
    sqliteDb
      .prepare("SELECT stripe_customer_id FROM users WHERE email = ?")
      .get(email);
  } catch (err) {
    const code =
      err !== null && typeof err === "object" && "code" in err
        ? err.code
        : undefined;
    if (code === "ERR_UNKNOWN_BUILTIN_MODULE" || code === "MODULE_NOT_FOUND") {
      return;
    }
    throw err;
  }
}

function createCheckout(email) {
  maybeRunSqliteCheckout(email);
  throw new Error('ERROR: column "stripe_customer_id" does not exist');
}

function handlePost(res, email = "demo@example.com") {
  try {
    createCheckout(email);
  } catch (err) {
    console.error(err instanceof Error && err.stack ? err.stack : String(err));
    res.writeHead(500, {
      "Content-Type": "application/json; charset=utf-8",
      "Set-Cookie": "session=secret-cookie-value; HttpOnly",
    });
    res.end(JSON.stringify({ error: "Internal server error" }));
  }
}

const server = http.createServer((req, res) => {
  const method = (req.method || "GET").toUpperCase();
  const pathname = new URL(req.url || "/", `http://${HOST}`).pathname;

  if (method === "GET" && (pathname === "/" || pathname === "/checkout")) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(INDEX_HTML);
    return;
  }

  if (method === "GET" && pathname === "/health") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: true, pid: process.pid }));
    return;
  }

  if (method === "GET" && pathname === "/api/ok") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (method === "POST" && pathname === "/api/pay") {
    req.resume();
    req.once("end", () => {
      handlePost(res);
    });
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Not Found");
});

server.listen(PORT, HOST, () => {
  const addr = server.address();
  const boundPort = typeof addr === "object" && addr !== null ? addr.port : PORT;
  console.log(`Fixture app listening on http://${HOST}:${boundPort}`);
});

function shutdown() {
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => {
    process.exit(0);
  }, 1500).unref();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
