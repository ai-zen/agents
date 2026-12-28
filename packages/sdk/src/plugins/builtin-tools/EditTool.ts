import { readFile, writeFile } from "node:fs/promises";

import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import { describe } from "../../app/document.js";
import { objectArg, stringArg } from "./args.js";
import { resolveIn } from "./resolve.js";
import { countOccurrences, replaceText } from "./textEdit.js";

export class EditTool implements Tool {
  readonly name = "edit";
  readonly description =
    "Edit text in a file: replace one exact match, or all matches when is_replace_all is true. " +
    "Never issue two edits to the same file in one reply: each call reads the file and writes it " +
    "back, so the later write discards the earlier change.";
  readonly parameters = {
    type: "object",
    properties: {
      path: { type: "string", description: "File path" },
      old_text: { type: "string", description: "Text to replace" },
      new_text: { type: "string", description: "Replacement text" },
      is_replace_all: {
        type: ["boolean", "null"],
        description:
          "Whether to replace all matches (null means false: only the first match is replaced). Make sure the old_text you provide is precise enough to avoid unintended replacements",
        default: false,
      },
    },
    required: ["path", "old_text", "new_text", "is_replace_all"],
    additionalProperties: false,
  };

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const path = stringArg(args, "path");
    if (path === undefined) return 'edit expects "path" to be a string';
    const old_text = stringArg(args, "old_text");
    if (old_text === undefined) return 'edit expects "old_text" to be a string';
    const new_text = stringArg(args, "new_text");
    if (new_text === undefined) return 'edit expects "new_text" to be a string';

    const filePath = resolveIn(ctx.cwd, path);
    try {
      const content = await readFile(filePath, "utf-8");

      if (old_text === "") {
        return JSON.stringify({
          result: "old_text must not be empty",
          matchCount: 0,
          replacedCount: 0,
        });
      }

      const count = countOccurrences(content, old_text);
      if (count === 0) {
        return JSON.stringify({
          result: "No exact match found for the text to replace",
          matchCount: 0,
        });
      }

      const replaced = replaceText(content, old_text, new_text, args.is_replace_all === true);
      await writeFile(filePath, replaced.content);

      if (args.is_replace_all !== true && count > 1) {
        return JSON.stringify({
          result: `Warning: replace-all is off (is_replace_all=false), but the text "${old_text}" occurs ${count} times in the file; only the first match was replaced. Set is_replace_all to true to replace all matches`,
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
