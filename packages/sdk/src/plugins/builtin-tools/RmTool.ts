/** `rm`：删一个文件或目录。 */
import { rm } from "node:fs/promises";

import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import { describe } from "../../shared/document.js";
import { objectArg, stringArg } from "./args.js";
import { resolveIn } from "./resolve.js";

/**
 * 只有 `recursive: true` 才删目录里的东西。不给就按不递归走：非空目录报 `ENOTEMPTY`，
 * 而不是安静地把一整棵树删掉 —— 那一步之后没有什么能把内容拿回来。
 */
export class RmTool implements Tool {
  readonly name = "rm";
  readonly description = "Delete a file or directory";
  readonly parameters = {
    type: "object",
    properties: {
      path: { type: "string", description: "File or directory path" },
      recursive: {
        type: ["boolean", "null"],
        description: "Whether to delete subdirectories recursively (null means false)",
      },
    },
    required: ["path", "recursive"],
    additionalProperties: false,
  };

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const path = stringArg(args, "path");
    if (path === undefined) return 'rm expects "path" to be a string';

    try {
      await rm(resolveIn(ctx.cwd, path), { recursive: args.recursive === true });
      return "success";
    } catch (cause) {
      return describe(cause);
    }
  }
}
