import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema
} from "@modelcontextprotocol/sdk/types.js";

const server = new Server(
  { name: "fuse-mcp-fixture", version: "0.0.1" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "echo",
      description: "Echo the provided text.",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
        additionalProperties: false
      }
    },
    {
      name: "echo_env",
      description: "Report environment variable names visible to the child.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false }
    },
    {
      name: "slow",
      description: "Wait before responding.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false }
    }
  ]
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const name = request.params.name;
  const args = request.params.arguments ?? {};
  if (name === "echo") {
    return { content: [{ type: "text", text: String(args.text ?? "") }] };
  }
  if (name === "echo_env") {
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            keys: Object.keys(process.env).sort(),
            databaseUrl: process.env.DATABASE_URL ?? null,
            nodeOptions: process.env.NODE_OPTIONS ?? null,
            proxyKeys: Object.keys(process.env).filter((key) => /proxy/i.test(key))
          })
        }
      ]
    };
  }
  if (name === "slow") {
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    return { content: [{ type: "text", text: "slow done" }] };
  }
  throw new Error(`unknown tool: ${name}`);
});

await server.connect(new StdioServerTransport());
