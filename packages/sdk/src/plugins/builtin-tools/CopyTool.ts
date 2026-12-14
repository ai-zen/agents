/** `copy`：拷一个文件或一棵目录。 */
import { cp } from "node:fs/promises";

import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import { describe } from "../../shared/document.js";
import { objectArg, stringArg } from "./args.js";
import { resolveIn } from "./resolve.js";

/**
 * 就是 `cp`：拷目录要 `recursive: true`，不给就报 `EISDIR`，不静默只拷个空壳。
 * 目标已存在时按 `fs.cp` 的口径覆盖同名文件、合并目录 —— 不替模型先删目标：
 * 那一步删掉的东西，这一把工具没法还回去。
 */
export class CopyTool implements Tool {
  readonly name = "copy";
  readonly description = "Copy a file or directory (equivalent to the cp command)";
  readonly parameters = {
    type: "object",
    properties: {
      src: { type: "string", description: "Source path" },
      dest: { type: "string", description: "Destination path" },
      recursive: {
        type: ["boolean", "null"],
        description:
          "Whether to copy directories recursively; must be true when copying a directory (null means false)",
      },
    },
    required: ["src", "dest", "recursive"],
    additionalProperties: false,
  };

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const src = stringArg(args, "src");
    if (src === undefined) return 'copy expects "src" to be a string';
    const dest = stringArg(args, "dest");
    if (dest === undefined) return 'copy expects "dest" to be a string';

    try {
      await cp(resolveIn(ctx.cwd, src), resolveIn(ctx.cwd, dest), {
        recursive: args.recursive === true,
      });
      return "success";
    } catch (cause) {
      return describe(cause);
    }
  }
}
