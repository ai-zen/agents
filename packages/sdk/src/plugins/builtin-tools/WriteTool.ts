import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import { describe } from "../../app/document.js";
import { objectArg, stringArg } from "./args.js";
import { resolveIn } from "./resolve.js";

export class WriteTool implements Tool {
  readonly name = "write";
  readonly description = "Write a file, creating missing parent directories";
  readonly parameters = {
    type: "object",
    properties: {
      path: { type: "string", description: "File path" },
      content: { type: "string", description: "File content" },
    },
    required: ["path", "content"],
    additionalProperties: false,
  };

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const path = stringArg(args, "path");
    if (path === undefined) return 'write expects "path" to be a string';
    const content = stringArg(args, "content");
    if (content === undefined) return 'write expects "content" to be a string';

    try {
      const filePath = resolveIn(ctx.cwd, path);
      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(filePath, content);
      return "success";
    } catch (cause) {
      return describe(cause);
    }
  }
}
