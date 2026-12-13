/** `exist`：路径在不在。 */
import { access } from "node:fs/promises";

import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import { objectArg, stringArg } from "./args.js";
import { resolveIn } from "./resolve.js";

/** 只回 `true` / `false`：路径不在是 `false`，不是错 —— 判在不在本来就是它要回答的那件事 */
export class ExistTool implements Tool {
  readonly name = "exist";
  readonly description = "Check whether a file or directory exists";
  readonly parameters = {
    type: "object",
    properties: {
      path: { type: "string", description: "File or directory path" },
    },
    required: ["path"],
    additionalProperties: false,
  };

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const path = stringArg(args, "path");
    if (path === undefined) return 'exist expects "path" to be a string';
    return await access(resolveIn(ctx.cwd, path))
      .then(() => "true")
      .catch(() => "false");
  }
}
