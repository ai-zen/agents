/** `mkdir`：建一个目录。 */
import { mkdir } from "node:fs/promises";

import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import { describe } from "../../shared/document.js";
import { objectArg, stringArg } from "./args.js";
import { resolveIn } from "./resolve.js";

/**
 * 只有 `recursive: true` 才建中间目录。不给就按不递归走：里面少一层时它报错，
 * 而不是安静地把整条路径都建出来 —— 模型以为自己只建了一层，盘上却多了好几层。
 */
export class MkdirTool implements Tool {
  readonly name = "mkdir";
  readonly description = "Create a directory";
  readonly parameters = {
    type: "object",
    properties: {
      path: { type: "string", description: "Directory path" },
      recursive: {
        type: ["boolean", "null"],
        description: "Whether to create parent directories recursively (null means false)",
      },
    },
    required: ["path", "recursive"],
    additionalProperties: false,
  };

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const path = stringArg(args, "path");
    if (path === undefined) return 'mkdir expects "path" to be a string';

    try {
      await mkdir(resolveIn(ctx.cwd, path), { recursive: args.recursive === true });
      return "success";
    } catch (cause) {
      return describe(cause);
    }
  }
}
