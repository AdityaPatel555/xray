# xray

> Stop copy-pasting Chrome DevTools and server logs into Claude—`xray` correlates clicks, UI components, network calls, Postgres/SQLite/Prisma queries, backend stack traces, and console errors into one compact causal trace.

![Node >=20](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)
![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)
![MCP Schema: ~317 tokens (1,267 B)](https://img.shields.io/badge/MCP_schema-~317_tokens_(1%2C267_B)-6f42c1)
![0 API keys](https://img.shields.io/badge/API_keys-0-success)
![Windows | macOS | Linux](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-informational)

![xray 15-second demo — click Pay $49, trace_last_action, one-pass fix](https://raw.githubusercontent.com/AdityaPatel555/xray/main/docs/demo.gif)

`xray` is a local, zero-API-key, dual-mode **CLI + MCP** causal flight recorder for web development. It sits in front of your dev server as a lightweight HTTP/WebSocket reverse proxy, resolves clicked React/Vue/Svelte component names, optionally taps Postgres/SQLite/Prisma queries (parameter types only), serves a local timeline viewer at `/__xray/ui` (plus an optional `--badge` overlay), redacts secrets before writing to disk, and returns compact causal traces under 4 KB.

## Quickstart (Copy-Paste)

```bash
# CLI only (zero persistent MCP schema cost)
npx @adityapatel555/xray dev

# With optional corner badge and DB query tap
npx @adityapatel555/xray dev --badge --db-tap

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

## Before vs. After (Measured on v0.2.0)

| Metric | Without `xray` | With `xray` (measured) |
| :--- | :--- | :--- |
| MCP tool schema overhead | Multi-tool browser/log MCPs or screenshots | **2 tools · 1,267 B (~317 tokens)** |
| Single failure trace (`xray last`) | Copy-paste DevTools Network + Console + server terminal | **< 1.5 KB compact causal trace** (capped at 4 KB; `--full` up to 16 KB) |
| Deduplicated error scan (`xray errors`) | Manual log grepping across browser, SQL & backend | **Ranked unique groups** (HTTP, DB, server, console, asset) |
| Screenshots / vision tokens | Required to show broken clicks & UI state | **0 screenshots** |
| External API keys / cloud backend | Often required | **0 API keys · 100% local** |
| Secret leakage (`Authorization`, `password`, `Set-Cookie`, SQL params) | Easy to paste raw credentials or query values | **0 leaked secrets** (redacted pre-disk; DB param types only) |
| Tarball size (`npm pack`) | — | **178.6 kB packed · 804.2 kB unpacked** (9 files) |

## How It Works

```text
Browser (/__xray/client.js + optional /__xray/badge.js & /__xray/badge.css)
  ├─ mints actionId on click / submit / route change
  ├─ resolves dev-mode React / Vue / Svelte component name & source file
  ├─ stamps X-Xray-Action on same-origin fetch / XHR
  └─ beacons console errors, unhandled rejections, and asset 404s to /__xray/ingest
                │
                ▼ HTTP + transparent WebSocket pass-through (HMR safe)
xray Reverse Proxy (default http://127.0.0.1:4100)
  ├─ injects /__xray/client.js (and deferred /__xray/badge.js when --badge is set)
  ├─ updates Content-Length & CSP safely (style-src 'self' for badge, zero 'unsafe-inline')
  ├─ records redacted HTTP requests, responses, timings, and actionId
  ├─ serves local timeline viewer (/__xray/ui) & JSON/SSE APIs (/__xray/api/*)
  └─ accepts token-gated db_query events from optional --db-tap (X-Xray-Token)
                │
                ▼ Secret Redactor -> Bounded NDJSON Ring Buffer (.xray/events.ndjson)
Process Runner (stdout/stderr stack traces + optional NODE_OPTIONS --import DB tap preload)
CLI (`xray last [--prompt]` / `xray errors`) & stdio MCP (`trace_last_action` / `whats_broken`)
```

## 15-Second Demo Walkthrough

Try the included deliberate-bug checkout app right now:

```bash
npm run build
node dist/cli.js dev --badge --db-tap --no-open -- node test/fixture-app/server.mjs
```

1. Open the printed `http://127.0.0.1:4100` URL (or open `http://127.0.0.1:4100/__xray/ui` in a second tab).
2. Click **Pay $49** (stubbed as React `<CheckoutButton>` at `src/components/CheckoutButton.tsx:42`; triggers `POST /api/pay` → 500, a `node:sqlite` failing query on Node 22.5+, backend stack trace, asset 404, and frontend `TypeError`).
3. Inspect via CLI, copy a repro prompt from the corner badge / timeline UI, or ask your MCP-connected coding agent `"fix what just broke"`:

```bash
node dist/cli.js last
node dist/cli.js last --prompt
node dist/cli.js errors
```

## V2 Features

### Local Timeline Viewer (`/__xray/ui`)

Always available on the local proxy at `http://127.0.0.1:4100/__xray/ui` (zero extra dependencies, strict CSP). Includes live SSE updates, action list with component metadata, causal step timeline (`ui` → `http` → `db` → `server` → `console` → `asset`), deduplicated error groups, store clear, and one-click **Copy Repro Prompt**.

Backed by local JSON/SSE endpoints:
- `GET /__xray/api/actions` — recent action summaries with error flags and component metadata
- `GET /__xray/api/trace[?actionId=&full=&includeBodies=&maxLines=]` — correlated trace, formatted text, and repro prompt
- `GET /__xray/api/errors[?since=&limit=]` — deduplicated failure groups
- `GET /__xray/api/stream` — live Server-Sent Events (`ready`, `events`, `sync`, `cleared`)
- `POST /__xray/api/clear` — same-origin protected store clear

### Component Resolution & Repro Prompts

On clicked DOM nodes, `xray` inspects dev-mode framework metadata with zero runtime dependencies:
- **React**: `__reactFiber$` / `__reactInternalInstance$` (`_debugSource`, React 19 `_debugStack`, `forwardRef`/`memo` unwrapping)
- **Vue 2 & 3**: `__vueParentComponent` (skipping `Transition` wrappers) and `__vue__`
- **Svelte**: `__svelte_meta` (including SvelteKit `+page.svelte` parent-folder naming)

Run `xray last --prompt` (or click **Copy Repro Prompt** in `/__xray/ui` or the corner badge) to emit a concise markdown prompt ready to paste into any coding agent.

### Optional Corner Badge (`--badge`)

Opt-in via `--badge` on `xray dev` or `xray proxy` (default **OFF** so proxied apps have zero visual overlay unless requested). Injects a deferred Shadow-DOM corner badge styled via external `/__xray/badge.css` (CSP-safe `style-src 'self'`, zero `'unsafe-inline'`), displaying live error counts via SSE, a quick link to `/__xray/ui`, and one-click **Copy Repro**.

### Optional DB Query Tap (`--db-tap` & `@adityapatel555/xray/db-tap`)

Captures structured `db_query` events for **Postgres (`pg`)**, **SQLite (`better-sqlite3` and built-in `node:sqlite`)**, and **Prisma (`@prisma/client`)** with **bound parameter types only** (never raw values).

- **Zero-code preload (`xray dev`)**:
  - `xray dev --db-tap` — injects Node `--import` preload (`dist/db-tap-preload.js`, percent-encoded `file://` URL safe on Windows paths with spaces) capturing **failing queries and slow queries (`>= 200ms`)**.
  - `xray dev --db-tap-all` — captures every query (implies `--db-tap`).
  - `xray dev --db-tap --db-tap-slow-ms <ms>` — overrides the slow-query threshold (`1`–`60000`).
  - Propagates `X-Xray-Action` across HTTP handlers including `req.once("end")` / stream body listeners via `AsyncLocalStorage`.
- **Programmatic API (`@adityapatel555/xray/db-tap`)** for `xray proxy --db-tap` or custom servers:

```js
import {
  installHttpActionContextHook,
  tapPg,
  tapPrisma,
  tapSqlite,
} from "@adityapatel555/xray/db-tap";

installHttpActionContextHook(); // correlate X-Xray-Action across async HTTP handlers

// Uses XRAY_INGEST_URL & XRAY_DB_TAP_TOKEN printed by `xray proxy --db-tap`,
// or pass { ingestUrl, token, captureAll, slowMs } explicitly.
const pool = tapPg(rawPool, {
  ingestUrl: process.env.XRAY_INGEST_URL,
  token: process.env.XRAY_DB_TAP_TOKEN,
});
const sqlite = tapSqlite(rawDb);
const prisma = tapPrisma(rawPrisma);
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
| `xray dev [--port 4100] [--host 127.0.0.1] [--target <url>] [--allow-header-origins <origins>] [--badge] [--db-tap] [--db-tap-all] [--db-tap-slow-ms <ms>] [--no-open] [-- <devCmd...>]` | Spawn your dev server (auto-detects `npm`/`pnpm`/`yarn`/`bun` `dev` script if omitted), detect its listening port, proxy HTTP + WebSockets, and capture redacted full-stack events. |
| `xray proxy <targetUrl> [--port 4100] [--host 127.0.0.1] [--allow-header-origins <origins>] [--badge] [--db-tap] [--db-tap-token <token>]` | Proxy-only mode for an already-running dev server (supports optional `--badge` and token-gated `--db-tap` ingestion). |
| `xray last [--action <id>] [--full] [--prompt] [--json] [--max-lines <n>]` | Print the causal trace for the most recent or specified action. `--full` expands bodies and stack frames up to 16 KB; `--prompt` formats a copy-pasteable AI repro prompt. |
| `xray errors [--since <60s\|5m\|1h>] [--limit 10] [--json]` | Print deduplicated runtime failures (HTTP, DB, server, console, asset) ranked by recency and count. |
| `xray clear` | Wipe `.xray/events.ndjson`. |
| `xray mcp` | Start the thin `stdio` MCP server (`stdout` reserved strictly for JSON-RPC frames). |
| `xray init [--write]` | Ensure `.xray/` is in `.gitignore` and print setup snippets. With `--write`, merges `.cursor/mcp.json` and appends the `AGENTS.md` snippet idempotently. |

## MCP Tools (~317-Token Schema Footprint · 1,267 B)

`xray mcp` preserves the exact **2-tool** schema budget in v0.2.0—enriching trace and error text output with component names and failing SQL without adding extra tools or tokens:

1. **`trace_last_action`** — `{ actionId?, includeBodies?: false, maxLines?: 40 }`
   Returns the correlated timeline (`ui` → `http` → `db` → `server` → `console` → `asset`).
2. **`whats_broken`** — `{ sinceSeconds?: 300, limit?: 10 }`
   Returns deduplicated failure groups ranked by recency and frequency.

Example `trace_last_action` output (with V2 component resolution and `--db-tap`):

```text
ACTION a1 (2s ago) | route: /checkout | <CheckoutButton> button#pay-btn "Pay $49"
1. [ui]      click <CheckoutButton> button#pay-btn ("Pay $49") [src/components/CheckoutButton.tsx:42]
2. [http]    POST /api/pay -> 500 (7ms) req:{"plan":"pro","password":"[REDACTED]"}
             authorization: [REDACTED]
             res: {"error":"Internal server error"}
3. [db]      postgres ERROR (42703, 1ms) params:[string]
             sql: SELECT stripe_customer_id FROM users WHERE email = $1
             err: ERROR: column "stripe_customer_id" does not exist
4. [server]  Error: ERROR: column "stripe_customer_id" does not exist
             at createCheckout (test/fixture-app/server.mjs:39:9)
5. [console] TypeError: Cannot read properties of undefined (reading 'url')
             at HTMLButtonElement.onPayClick (http://127.0.0.1:4100/checkout:32:46)
```

Example `whats_broken` output:

```text
ERRORS (last 300s) | 4 unique groups
1. [x1 | 2s ago | action:a1] console TypeError: Cannot read properties of undefined (reading 'url') (checkout:32:46)
2. [x1 | 2s ago | action:a1] DB [postgres 42703] ERROR: column "stripe_customer_id" does not exist
3. [x1 | 2s ago | action:a1] HTTP 500 POST /api/pay -> ERROR: column "stripe_customer_id" does not exist (test/fixture-app/server.mjs:39:9)
4. [x1 | 9s ago] asset 404 GET http://127.0.0.1:4100/icons/card-badge.svg
```

## Privacy & Security

- **Local-only:** Zero cloud backend, zero telemetry upload, zero LLM API keys.
- **Pre-disk secret redaction:** Sensitive headers (`Authorization`, `Cookie`, `Set-Cookie`, `X-API-Key`, `Proxy-Authorization`), sensitive JSON/form keys (`password`, `secret`, `token`, `api_key`, etc.), Bearer tokens, JWTs, and common key prefixes (`sk-`, `ghp_`, `AKIA`) are replaced with `[REDACTED]` **before** persisting to `.xray/events.ndjson`.
- **Parameter types only for DB queries:** `--db-tap` and `@adityapatel555/xray/db-tap` record SQL parameter **types** (e.g. `string`, `int`, `data.email:string`), never raw parameter values, and redact SQL/error text pre-disk.
- **Token-gated DB ingestion:** `db_query` payloads sent to `POST /__xray/ingest` return `403` when `--db-tap` is disabled and `401` when `X-Xray-Token` is missing or invalid (verified with constant-time comparison).
- **Same-origin UI mutations & strict CSP:** `POST /__xray/api/clear` rejects cross-origin requests with `403`. The optional `--badge` injects an external stylesheet (`/__xray/badge.css`) with `style-src 'self'` relaxation and never adds `'unsafe-inline'`.
- **Bounded storage:** Rotated ring buffer capped at 2,000 events / 200 actions.
- **CORS-safe:** `X-Xray-Action` is stamped only on same-origin requests unless `--allow-header-origins` is explicitly provided.

## Development

```bash
npm run typecheck
npm run build
npm test
```

## Requirements

- Node.js `>= 20.0.0` (Windows, macOS, Linux; `node:sqlite` supported automatically on Node `>= 22.5`)

## License

[MIT](./LICENSE)
