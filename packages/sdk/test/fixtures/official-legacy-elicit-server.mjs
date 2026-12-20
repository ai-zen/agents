#!/usr/bin/env node

import {
  McpServer,
  acceptedContent,
  fromJsonSchema,
  inputRequired,
  inputResponse,
} from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";

const FORM_SCHEMA = {
  type: "object",
  properties: {
    confirm: { type: "boolean", title: "Confirm" },
    note: { type: "string", title: "Note" },
    email: { type: "string", format: "email", title: "Email" },
    region: {
      type: "string",
      title: "Region",
      enum: ["eu", "us"],
      enumNames: ["Europe", "United States"],
    },
    tags: { type: "array", title: "Tags", items: { type: "string", enum: ["a", "b", "c"] } },
    replicas: { type: "integer", title: "Replicas", minimum: 1, maximum: 5 },
    ratio: { type: "number", title: "Ratio" },
  },
  required: ["confirm"],
};

const server = new McpServer({ name: "official-legacy-elicit", version: "1.0.0" });

server.registerTool(
  "deploy",
  {
    description: "部署前先问一句",
    inputSchema: fromJsonSchema({
      type: "object",
      properties: { env: { type: "string" } },
      required: ["env"],
    }),
  },
  async (args, ctx) => {
    const round = inputResponse(ctx.mcpReq.inputResponses, "confirm");
    if (round.kind === "missing") {
      return inputRequired({
        inputRequests: {
          confirm: inputRequired.elicit({
            mode: "form",
            message: `deploy to ${args.env}?`,
            requestedSchema: FORM_SCHEMA,
          }),
        },
        requestState: "round-1",
      });
    }
    if (round.kind === "elicit" && round.action !== "accept") {
      return { content: [{ type: "text", text: `action=${round.action}` }] };
    }
    const accepted = acceptedContent(ctx.mcpReq.inputResponses, "confirm");
    return {
      content: [
        { type: "text", text: `action=accept content=${JSON.stringify(accepted ?? null)}` },
      ],
    };
  },
);

server.registerTool(
  "quiet",
  { description: "什么都不问", inputSchema: fromJsonSchema({ type: "object", properties: {} }) },
  async () => ({ content: [{ type: "text", text: "nothing asked" }] }),
);

await server.connect(new StdioServerTransport());
