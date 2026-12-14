/** `rename`：改名 / 挪位置。 */
import { rename } from "node:fs/promises";

import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import { describe } from "../../shared/document.js";
import { objectArg, stringArg } from "./args.js";
import { resolveIn } from "./resolve.js";

/**
 * 就是 `mv`：目标在同一分区上已存在时被覆盖（文件覆盖文件、空目录覆盖空目录），
 * 目录盖目录、文件盖目录这类形状不对的给 `ENOTEMPTY` / `EISDIR` / `ENOTDIR` 原句。
 * 中间目录不替它建 —— `mv` 也不建，模型得先 `mkdir`，那一步是它自己的决定。
 */
export class RenameTool implements Tool {
  readonly name = "rename";
  readonly description = "Rename or move a file/directory (equivalent to the mv command)";
  readonly parameters = {
    type: "object",
    properties: {
      oldPath: { type: "string", description: "Original path" },
      newPath: { type: "string", description: "New path" },
    },
    required: ["oldPath", "newPath"],
    additionalProperties: false,
  };

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const oldPath = stringArg(args, "oldPath");
    if (oldPath === undefined) return 'rename expects "oldPath" to be a string';
    const newPath = stringArg(args, "newPath");
    if (newPath === undefined) return 'rename expects "newPath" to be a string';

    try {
      await rename(resolveIn(ctx.cwd, oldPath), resolveIn(ctx.cwd, newPath));
      return "success";
    } catch (cause) {
      return describe(cause);
    }
  }
}
