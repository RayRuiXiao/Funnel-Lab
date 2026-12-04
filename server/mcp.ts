// MCP server: brings the brand-tracking data into Claude (Desktop / Code) or any MCP client.
// Run with `npm run mcp` (stdio). Tools come from server/tools.ts, shared with the in-app chat.
//
// In Claude, the client asks the user to approve each tool call, so request_sample_boost files
// a lead directly here (requested_via: "mcp"). The in-app chat proposes it and waits for a click.

import "./env.ts"; // first: loads .env before anything reads process.env
import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { SYNTHETIC_NOTICE } from "../lib/domain.ts";
import { INSTRUCTIONS, TOOLS, runTool } from "./tools.ts";

export function createMcpServer() {
  const server = new McpServer({ name: "funnel-lab", version: "0.1.0" }, { instructions: INSTRUCTIONS });
  for (const def of TOOLS.filter((t) => !t.surfaces || t.surfaces.includes("mcp"))) {
    server.registerTool(
      def.name,
      {
        title: def.title,
        description: def.description,
        inputSchema: def.input,
        annotations: { readOnlyHint: def.readOnly, destructiveHint: false, idempotentHint: def.readOnly, openWorldHint: false },
      },
      async (input: unknown) => {
        const result = await runTool(def, input, { surface: "mcp", pending: [] });
        const isError = typeof result === "object" && result !== null && "error" in result;
        return { content: [{ type: "text" as const, text: JSON.stringify({ result, notice: SYNTHETIC_NOTICE }) }], isError };
      },
    );
  }
  return server;
}

// Started directly (npm run mcp): log to stderr only — stdout is the MCP channel.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await createMcpServer().connect(new StdioServerTransport());
  console.error("funnel-lab MCP server ready (stdio)");
}
