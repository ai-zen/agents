/** `ls`：列一个目录。 */
import { readdir } from "node:fs/promises";

import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import { describe } from "../../shared/document.js";
import type { ToolDeps } from "./BuiltinSource.js";
import { objectArg, stringArg } from "./args.js";
import { guardOutput, headPreview } from "./outputGuard.js";
import { resolveIn } from "./resolve.js";

/** 一个目录里的名字，按文件系统给的次序；超限时落盘成 `result.json` 并只交回头部 */
export class LsTool implements Tool {
  readonly name = "ls";
  readonly description = "List a directory";
  readonly parameters = {
    type: "object",
    properties: {
      path: { type: "string", description: "Directory path" },
    },
    required: ["path"],
    additionalProperties: false,
  };

  constructor(private readonly deps: ToolDeps) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const path = stringArg(args, "path");
    if (path === undefined) return 'ls expects "path" to be a string';

    try {
      const entries = await readdir(resolveIn(ctx.cwd, path));
      const json = JSON.stringify(entries);
      const limit = this.deps.config.maxToolOutput;
      return await guardOutput({
        tool: "ls",
        content: json,
        isOverLimit: (text) => text.length > limit,
        dump: (_dir, text) => [{ name: "result.json", content: text }],
        buildWarning: (warning) => {
          const preview = headPreview(json);
          return JSON.stringify({
            outputTooLarge: true,
            warning:
              `Output too large: ${entries.length} directory entries, ${json.length} characters in total, exceeding the limit of ${limit} characters. ` +
              `The full list has been written to disk (result.json) and can be read in chunks with read; ` +
              `alternatively, use glob to filter by pattern.`,
            files: warning.files,
            chars: json.length,
            ...preview,
          });
        },
      });
    } catch (cause) {
      return describe(cause);
    }
  }
}
