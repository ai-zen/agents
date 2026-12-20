#!/usr/bin/env node

import {
  McpServer,
  acceptedContent,
  fromJsonSchema,
  inputRequired,
  inputResponse,
} from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";

const FORM_SCHEMA = {
  type: "object",
  properties: {
    confirm: { type: "boolean" },
    note: { type: "string" },
  },
  required: ["confirm"],
};

serveStdio(() => {
  const server = new McpServer({ name: "official-elicit", version: "1.0.0" });

  server.registerTool(
    "deploy",
    {
      description: "部署前先问一句（官方 builder 写一遍，两种年款都问得成）",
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
          {
            type: "text",
            text: `action=accept content=${JSON.stringify(accepted ?? null)}`,
          },
        ],
      };
    },
  );

  return server;
});
