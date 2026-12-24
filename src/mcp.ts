import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { groupErrors } from "./correlate/dedupe.js";
import { correlateAction } from "./correlate/timeline.js";
import { formatCausalTrace, formatErrorGroups } from "./format/compact.js";
import { RingBuffer, getStorePath } from "./store/ring-buffer.js";

export interface XrayMcpServerOptions {
  cwd?: string;
  store?: RingBuffer;
  storePath?: string;
  storeDir?: string;
  version?: string;
}

export interface XrayMcpServerHandle {
  server: McpServer;
  transport: StdioServerTransport;
  close: () => Promise<void>;
}

function resolveStore(options: XrayMcpServerOptions): RingBuffer {
  if (options.store !== undefined) {
    return options.store;
  }
  if (options.storePath !== undefined) {
    return new RingBuffer({ filePath: options.storePath });
  }
  if (options.storeDir !== undefined) {
    return new RingBuffer({ dir: options.storeDir });
  }
  return new RingBuffer({ filePath: getStorePath(options.cwd) });
}

function formatToolError(err: unknown): string {
  return `xray error: ${err instanceof Error ? err.message : String(err)}`;
}

export function createXrayMcpServer(
  options: XrayMcpServerOptions = {},
): McpServer {
  const store = resolveStore(options);
  const server = new McpServer({
    name: "xray",
    version: options.version ?? "0.1.0",
  });

  server.registerTool(
    "trace_last_action",
    {
      description:
        "Return the correlated causal trace (UI action, HTTP request/response, backend stack trace, console errors) for the latest or specified user action in the local dev server.",
      inputSchema: z.object({
        actionId: z
          .string()
          .optional()
          .describe(
            "Specific actionId from whats_broken; omit for most recent action.",
          ),
        includeBodies: z
          .boolean()
          .optional()
          .default(false)
          .describe("Include redacted request/response body snippets (truncated)."),
        maxLines: z
          .number()
          .int()
          .min(10)
          .max(120)
          .optional()
          .default(40)
          .describe("Maximum output lines."),
      }),
    },
    async ({ actionId, includeBodies, maxLines }) => {
      try {
        const events = store.readAll();
        const trace = correlateAction(
          events,
          actionId !== undefined ? { actionId } : {},
        );
        if (trace === null && actionId !== undefined) {
          return {
            content: [
              {
                type: "text",
                text: `No action found with actionId "${actionId}". Call whats_broken or omit actionId for the latest action.`,
              },
            ],
          };
        }
        const text = formatCausalTrace(trace, {
          includeBodies: includeBodies ?? false,
          maxLines: maxLines ?? 40,
        });
        return {
          content: [{ type: "text", text }],
        };
      } catch (err) {
        return {
          content: [{ type: "text", text: formatToolError(err) }],
          isError: true,
        };
      }
    },
  );

  server.registerTool(
    "whats_broken",
    {
      description:
        "Return deduplicated runtime failures (HTTP 4xx/5xx, backend exceptions, SQL errors, browser console errors, asset 404s) ranked by recency and frequency.",
      inputSchema: z.object({
        sinceSeconds: z
          .number()
          .int()
          .min(10)
          .max(86400)
          .optional()
          .default(300)
          .describe("Lookback window in seconds."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(25)
          .optional()
          .default(10)
          .describe("Max unique errors to return."),
      }),
    },
    async ({ sinceSeconds, limit }) => {
      try {
        const events = store.readAll();
        const result = groupErrors(events, {
          sinceSeconds: sinceSeconds ?? 300,
          limit: limit ?? 10,
        });
        return {
          content: [{ type: "text", text: formatErrorGroups(result) }],
        };
      } catch (err) {
        return {
          content: [{ type: "text", text: formatToolError(err) }],
          isError: true,
        };
      }
    },
  );

  return server;
}

export async function startXrayMcpServer(
  options: XrayMcpServerOptions = {},
): Promise<XrayMcpServerHandle> {
  const server = createXrayMcpServer(options);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  return {
    server,
    transport,
    close: () => server.close(),
  };
}
