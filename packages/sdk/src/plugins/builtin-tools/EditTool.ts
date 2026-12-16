/** `edit`：单点替换（或全部替换）。 */
import { readFile, writeFile } from "node:fs/promises";

import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import { describe } from "../../app/document.js";
import { objectArg, stringArg } from "./args.js";
import { resolveIn } from "./resolve.js";
import { countOccurrences, replaceText } from "./textEdit.js";

/**
 * 一次只换一处（`isReplaceAll` 才换全部）：模型说的「改掉这一句」指的是一处，
 * 把全库里同名的每一处都改掉，它下一步就会在一份自己没预期的文件上工作。
 *
 * 同一个文件不许在一句回话里并发改两次：每一次调用都是「读回来 → 改 → 写回去」，后写的那一笔
 * 把先写的那一笔盖掉，那几行改动就丢了，而两次调用都回了 `success`。
 */
export class EditTool implements Tool {
  readonly name = "edit";
  readonly description =
    "Edit text in a file: replace one exact match, or all matches when isReplaceAll is true. " +
    "Never issue two edits to the same file in one reply: each call reads the file and writes it " +
    "back, so the later write discards the earlier change.";
  readonly parameters = {
    type: "object",
    properties: {
      path: { type: "string", description: "File path" },
      oldText: { type: "string", description: "Text to replace" },
      newText: { type: "string", description: "Replacement text" },
      isReplaceAll: {
        type: ["boolean", "null"],
        description:
          "Whether to replace all matches (null means false: only the first match is replaced). Make sure the oldText you provide is precise enough to avoid unintended replacements",
        default: false,
      },
    },
    required: ["path", "oldText", "newText", "isReplaceAll"],
    additionalProperties: false,
  };

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const path = stringArg(args, "path");
    if (path === undefined) return 'edit expects "path" to be a string';
    const oldText = stringArg(args, "oldText");
    if (oldText === undefined) return 'edit expects "oldText" to be a string';
    const newText = stringArg(args, "newText");
    if (newText === undefined) return 'edit expects "newText" to be a string';

    const filePath = resolveIn(ctx.cwd, path);
    try {
      const content = await readFile(filePath, "utf-8");

      // 空串会匹配每一个位置，那不是一次编辑
      if (oldText === "") {
        return JSON.stringify({
          result: "oldText must not be empty",
          matchCount: 0,
          replacedCount: 0,
        });
      }

      const count = countOccurrences(content, oldText);
      if (count === 0) {
        return JSON.stringify({
          result: "No exact match found for the text to replace",
          matchCount: 0,
        });
      }

      const replaced = replaceText(content, oldText, newText, args.isReplaceAll === true);
      await writeFile(filePath, replaced.content);

      if (args.isReplaceAll !== true && count > 1) {
        return JSON.stringify({
          result: `Warning: replace-all is off (isReplaceAll=false), but the text "${oldText}" occurs ${count} times in the file; only the first match was replaced. Set isReplaceAll to true to replace all matches`,
          matchCount: count,
          replacedCount: replaced.replacedCount,
        });
      }

      return JSON.stringify({
        result: "success",
        matchCount: count,
        replacedCount: replaced.replacedCount,
      });
    } catch (cause) {
      return describe(cause);
    }
  }
}
