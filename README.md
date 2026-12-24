# xray

> Stop copy-pasting Chrome DevTools and server logs into Claude—`xray` correlates clicks, network calls, backend stack traces, and console errors into one compact causal trace.

![Node >=20](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)
![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)
![MCP Schema: ~317 tokens (1,267 B)](https://img.shields.io/badge/MCP_schema-~317_tokens_(1%2C267_B)-6f42c1)
![0 API keys](https://img.shields.io/badge/API_keys-0-success)
![Windows | macOS | Linux](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-informational)

`xray` is a local, zero-API-key, dual-mode **CLI + MCP** flight recorder for web development. It sits in front of your dev server as a lightweight HTTP/WebSocket reverse proxy, captures browser actions and errors alongside server `stdout`/`stderr`, redacts secrets before writing to disk, and serves compact causal traces under 4 KB.

## Quickstart (Copy-Paste)

```bash
# CLI only (zero persistent MCP schema cost)
npx @adityapatel555/xray dev

# Claude Code
claude mcp add xray -- npx -y @adityapatel555/xray mcp
```

```json
// Cursor (.cursor/mcp.json) / Windsurf
{
  "mcpServers": {
    "xray": {
      "command": "npx",
      "args": ["-y", "@adityapatel555/xray", "mcp"]
    }
  }
}
```

## Before vs. After (Measured on Included Fixture App)

Measured in a real Chromium browser against `test/fixture-app` (`POST /api/pay` → 500 + DB error + frontend `TypeError` + missing SVG asset):

| Metric | Without `xray` | With `xray` (measured) |
| :--- | :--- | :--- |
| Tool schema overhead | Multi-tool browser/log MCPs or screenshots | **2 tools · 1,267 B (~317 tokens)** |
| Single failure trace (`xray last`) | Copy-paste DevTools Network + Console + server terminal | **869 chars · 12 lines** (`--full`: 1,082 chars · 15 lines) |
| Deduplicated error scan (`xray errors`) | Manual log grepping across browser & backend | **414 chars · 5 lines** (4 unique groups) |
| Screenshots / vision tokens | Required to show broken clicks & UI state | **0 screenshots** |
| External API keys / cloud backend | Often required | **0 API keys · 100% local** |
| Secret leakage (`Authorization`, `password`, `Set-Cookie`) | Easy to paste raw credentials into chat | **0 leaked secrets** (redacted pre-disk) |
| Tarball size (`npm pack`) | — | **78.7 kB packed · 320.9 kB unpacked** |

## How It Works

```text
Browser (/__xray/client.js)
  ├─ mints actionId on click / submit / route change
  ├─ stamps X-Xray-Action on same-origin fetch / XHR
  └─ beacons console errors, unhandled rejections, and asset 404s to /__xray/ingest
                │
                ▼ HTTP + transparent WebSocket pass-through (HMR safe)
xray Reverse Proxy (default http://127.0.0.1:4100)
  ├─ injects /__xray/client.js safely into text/html (identity encoding, CSP & Content-Length updated)
  ├─ records redacted HTTP requests, responses, timings, and actionId
  └─ pairs with Process Runner capturing dev-server stdout/stderr stack traces & SQL errors
                │
                ▼ Secret Redactor -> Bounded NDJSON Ring Buffer (.xray/events.ndjson)
CLI (`xray last` / `xray errors`) & stdio MCP (`trace_last_action` / `whats_broken`)
```

## 15-Second Demo Walkthrough

- **0–3s:** Run `xray dev` wrapping your app and open the proxied URL (`http://127.0.0.1:4100`).
- **3–6s:** Click a broken **Pay** button; the UI fails silently.
- **6–9s:** Ask your coding agent `"fix what just broke"`.
- **9–12s:** The agent calls `trace_last_action()` and receives a compact causal trace linking the button click → `POST /api/pay -> 500` → backend stack trace → frontend `TypeError` with secrets redacted.
- **12–15s:** The agent fixes backend and frontend in one pass.

Try it right now with the included deliberate-bug fixture app:

```bash
npm run build
node dist/cli.js dev --no-open -- node test/fixture-app/server.mjs
```

Open the printed `http://127.0.0.1:4100` URL, click **Pay $49**, then run:

```bash
node dist/cli.js last
node dist/cli.js errors
```

## Install & Agent Setup

Run `xray init` (or `xray init --write`) to add `.xray/` to `.gitignore` and configure your agent harness automatically.

### Claude Code

```bash
claude mcp add xray -- npx -y @adityapatel555/xray mcp
```

### Cursor (`.cursor/mcp.json`) / Windsurf

```json
{
  "mcpServers": {
    "xray": {
      "command": "npx",
      "args": ["-y", "@adityapatel555/xray", "mcp"]
    }
  }
}
```

### Drop-in `AGENTS.md` / `SKILL.md` Snippet

```markdown
<!-- xray:start -->
## Debugging Local Web Apps with `xray`
- When the user reports a runtime bug, broken button, failed API request, or console/server error, call `trace_last_action` (or run `npx @adityapatel555/xray last`) before guessing across files.
- To scan all recent failures across HTTP 4xx/5xx, server stack traces, SQL errors, console errors, and asset 404s, call `whats_broken` (or run `npx @adityapatel555/xray errors`).
- Pass `actionId` from `whats_broken` to `trace_last_action` to inspect a specific failing flow.
- Keep default compact output first; only request `includeBodies: true` or `--full` when the compact trace omits needed payload detail.
- Start the app with `npx @adityapatel555/xray dev` (or attach via `npx @adityapatel555/xray proxy <targetUrl>`) if no recorded actions are found.
<!-- xray:end -->
```

## CLI Commands

| Command | Description |
| :--- | :--- |
| `xray dev [--port 4100] [--host 127.0.0.1] [--target <url>] [--allow-header-origins <origins>] [--no-open] [-- <devCmd...>]` | Spawn your dev server (auto-detects `npm`/`pnpm`/`yarn`/`bun` `dev` script if omitted), detect its listening port, proxy HTTP + WebSockets, and capture redacted full-stack events. |
| `xray proxy <targetUrl> [--port 4100] [--host 127.0.0.1] [--allow-header-origins <origins>]` | Proxy-only mode for an already-running dev server (captures UI actions, network, console errors, and asset 404s). |
| `xray last [--action <id>] [--full] [--json] [--max-lines <n>]` | Print the causal trace for the most recent or specified action. `--full` expands bodies and stack frames up to 16 KB. |
| `xray errors [--since <60s\|5m\|1h>] [--limit 10] [--json]` | Print deduplicated runtime failures ranked by recency and count. |
| `xray clear` | Wipe `.xray/events.ndjson`. |
| `xray mcp` | Start the thin `stdio` MCP server (`stdout` reserved strictly for JSON-RPC frames). |
| `xray init [--write]` | Ensure `.xray/` is in `.gitignore` and print setup snippets. With `--write`, merges `.cursor/mcp.json` and appends the `AGENTS.md` snippet idempotently. |

## MCP Tools (~317-Token Schema Footprint · 1,267 B)

`xray mcp` exposes exactly **2 tools**:

1. **`trace_last_action`** — `{ actionId?, includeBodies?: false, maxLines?: 40 }`
   Returns the correlated timeline (`ui` → `http` → `server` → `console` → `asset`).
2. **`whats_broken`** — `{ sinceSeconds?: 300, limit?: 10 }`
   Returns deduplicated failure groups ranked by recency and frequency.

Example `trace_last_action` output (captured live from `test/fixture-app`, 869 chars · 12 lines):

```text
ACTION a1 (17s ago) | route: /checkout | button#pay-btn "Pay $49"
1. [ui]      click button#pay-btn ("Pay $49")
2. [http]    POST /api/pay -> 500 (2ms) req:{"plan":"pro","password":"[REDACTED]"}
             authorization: [REDACTED]
             res: {"error":"Internal server error"}
3. [server]  Error: ERROR: column "stripe_customer_id" does not exist
             at createCheckout (test/fixture-app/server.mjs:12:9)
             at handlePost (test/fixture-app/server.mjs:17:5)
             at IncomingMessage.<anonymous> (test/fixture-app/server.mjs:53:7)
4. [console] TypeError: Cannot read properties of undefined (reading 'url')
             at HTMLButtonElement.onPayClick (http://127.0.0.1:4100/checkout:32:46)
Hint: pass --full or includeBodies:true for larger payload snippets.
```

Example `whats_broken` output (414 chars · 5 lines):

```text
ERRORS (last 300s) | 4 unique groups
1. [x1 | 17s ago | action:a1] console TypeError: Cannot read properties of undefined (reading 'url') (checkout:32:46)
2. [x1 | 17s ago | action:a1] HTTP 500 POST /api/pay -> ERROR: column "stripe_customer_id" does not exist (test/fixture-app/server.mjs:12:9)
3. [x1 | 26s ago] HTTP 404 GET /favicon.ico
4. [x1 | 26s ago] asset 404 GET http://127.0.0.1:4100/icons/card-badge.svg
```

## Privacy & Security

- **Local-only:** Zero cloud backend, zero telemetry upload, zero LLM API keys.
- **Pre-disk secret redaction:** Sensitive headers (`Authorization`, `Cookie`, `Set-Cookie`, `X-API-Key`, `Proxy-Authorization`), sensitive JSON/form keys (`password`, `secret`, `token`, `api_key`, etc.), Bearer tokens, JWTs, and common key prefixes (`sk-`, `ghp_`, `AKIA`) are replaced with `[REDACTED]` **before** persisting to `.xray/events.ndjson`.
- **Bounded storage:** Rotated ring buffer capped at 2,000 events / 200 actions.
- **CORS-safe:** `X-Xray-Action` is stamped only on same-origin requests unless `--allow-header-origins` is explicitly provided.

## Development

```bash
npm run typecheck
npm run build
npm test
```

## V2 Roadmap

- Lightweight local timeline viewer at `http://localhost:4100/__xray/ui` for human inspection.
- React/Vue/Svelte dev-mode component-name resolution on clicked DOM nodes.
- Optional corner badge with one-click "copy repro prompt".
- Optional Postgres/SQLite/Prisma query tap showing failing SQL and bound parameter types.

## Requirements

- Node.js `>= 20.0.0` (Windows, macOS, Linux)

## License

[MIT](./LICENSE)
