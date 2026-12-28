import { readFile, writeFile } from "node:fs/promises";

import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import { asRecord, describe, textOf } from "../../app/document.js";
import { objectArg, stringArg } from "./args.js";
import { resolveIn } from "./resolve.js";
import { replaceText } from "./textEdit.js";

interface FailedReplacement {
  readonly old_text: string;
  readonly new_text: string;
  readonly reason: string;
}

export class BatchEditTool implements Tool {
  readonly name = "batch_edit";
  readonly description =
    "Edit a file with many replacements in one call: they apply in order, each against the content " +
    "produced by the earlier ones, and an entry that does not match comes back with its reason " +
    "while the others still land. Submit all changes to one file in one call: parallel edits " +
    "overwrite each other.";
  readonly parameters = {
    type: "object",
    properties: {
      path: { type: "string", description: "File path" },
      replacements: {
        type: "array",
        description: "Array of replacements",
        items: {
          type: "object",
          properties: {
            old_text: { type: "string", description: "Text to replace" },
            new_text: { type: "string", description: "Replacement text" },
            is_replace_all: {
              type: ["boolean", "null"],
              description:
                "Whether to replace all matches (null means false: only the first match is replaced). Make sure the old_text you provide is precise enough to avoid unintended replacements",
              default: false,
            },
          },
          required: ["old_text", "new_text", "is_replace_all"],
          additionalProperties: false,
        },
      },
    },
    required: ["path", "replacements"],
    additionalProperties: false,
  };

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const path = stringArg(args, "path");
    if (path === undefined) return 'batch_edit expects "path" to be a string';
    const replacements = args.replacements;
    if (!Array.isArray(replacements)) {
      return 'batch_edit expects "replacements" to be an array';
    }

    const filePath = resolveIn(ctx.cwd, path);
    try {
      let content = await readFile(filePath, "utf-8");
      let replacedCount = 0;

      const failed: FailedReplacement[] = [];

      for (const item of replacements) {
        const replacement = asRecord(item);
        const old_text = textOf(replacement.old_text) ?? "";
        const new_text = textOf(replacement.new_text) ?? "";

        if (typeof replacement.old_text !== "string") {
          failed.push({ old_text, new_text, reason: "old_text must be a string" });
          continue;
        }
        if (typeof replacement.new_text !== "string") {
          failed.push({ old_text, new_text, reason: "new_text must be a string" });
          continue;
        }

        if (old_text === "") {
          failed.push({ old_text, new_text, reason: "old_text must not be empty" });
          continue;
        }

        const replaced = replaceText(
          content,
          replacement.old_text,
          replacement.new_text,
          replacement.is_replace_all === true,
        );
        if (replaced.replacedCount === 0) {
          failed.push({
            old_text,
            new_text,
            reason:
              "No exact match found for this old_text (matched against the content after the previous replacements in this batch)",
          });
          continue;
        }

        content = replaced.content;
        replacedCount += replaced.replacedCount;
      }

      await writeFile(filePath, content);

      if (failed.length === 0) return JSON.stringify({ result: "success", replacedCount });
      return JSON.stringify({ result: "partial", replacedCount, failed });
    } catch (cause) {
      return describe(cause);
    }
  }
}
