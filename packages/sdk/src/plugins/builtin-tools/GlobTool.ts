/** `glob`：按模式递归找文件（`find_text` 用同一套基目录与排除口径）。 */
import { glob } from "node:fs/promises";

import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import { describe } from "../../shared/document.js";
import type { ToolDeps } from "./BuiltinSource.js";
import { objectArg, stringArg } from "./args.js";
import { guardOutput, headPreview } from "./outputGuard.js";
import { resolveIn } from "./resolve.js";
import { checkBaseDirectory, excludePatterns } from "./searchBase.js";

/** 递归找文件；基目录不在时明确报错，结果超限时落盘成 `result.json` 并只交回头部 */
export class GlobTool implements Tool {
  readonly name = "glob";
  readonly description =
    "Recursively scan for and find files using a glob pattern. Prefer this tool when you need to find files of a specific type, walk a directory tree, or exclude specific files.";
  readonly parameters = {
    type: "object",
    properties: {
      path: {
        type: ["string", "null"],
        description: "glob cwd (null means the current working directory)",
      },
      pattern: { type: "string", description: "glob pattern" },
      exclude: {
        type: ["array", "null"],
        description:
          'Glob patterns to exclude. When null, defaults to ["**/node_modules/**"]; pass an explicit list to override.',
        items: { type: "string" },
      },
    },
    required: ["pattern", "path", "exclude"],
    additionalProperties: false,
  };

  constructor(private readonly deps: ToolDeps) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const pattern = stringArg(args, "pattern");
    if (pattern === undefined) return 'glob expects "pattern" to be a string';
    const given = stringArg(args, "path");
    const base = given === undefined ? ctx.cwd : resolveIn(ctx.cwd, given);

    try {
      // 基目录不在或者不是目录时明确报错：静默给一个空表会被模型当成「这些文件不存在」
      const baseError = await checkBaseDirectory(base);
      if (baseError !== null) return baseError;

      const files: string[] = [];
      for await (const file of glob(pattern, {
        exclude: excludePatterns(args.exclude),
        cwd: base,
      })) {
        if (ctx.signal.aborted) return await this.protect(JSON.stringify({ aborted: true, files }));
        files.push(file);
      }
      return await this.protect(JSON.stringify(files));
    } catch (cause) {
      return describe(cause);
    }
  }

  /** 结果 JSON 超限时落盘成 `result.json`，正文换成警告 + 头部预览 */
  private async protect(json: string): Promise<string> {
    const limit = this.deps.config.maxToolOutput;
    return await guardOutput({
      tool: "glob",
      content: json,
      isOverLimit: (text) => text.length > limit,
      dump: (_dir, text) => [{ name: "result.json", content: text }],
      buildWarning: (warning) => {
        const preview = headPreview(json);
        return JSON.stringify({
          outputTooLarge: true,
          warning:
            `Output too large: the matches total ${json.length} characters, exceeding the limit of ${limit} characters. ` +
            `The full result has been written to disk (result.json) and can be read in chunks with read; ` +
            `alternatively, narrow the scope with a more precise pattern or exclude and search again.`,
          files: warning.files,
          chars: json.length,
          ...preview,
        });
      },
    });
  }
}
