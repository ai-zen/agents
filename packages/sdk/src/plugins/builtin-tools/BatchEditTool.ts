/** `batch_edit`：一次提交多条替换，按顺序级联。 */
import { readFile, writeFile } from "node:fs/promises";

import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import { asRecord, describe, textOf } from "../../shared/document.js";
import { objectArg, stringArg } from "./args.js";
import { resolveIn } from "./resolve.js";
import { replaceText } from "./textEdit.js";

/** 一条没换成的替换：原样回显，模型据此改一条再来 */
interface FailedReplacement {
  readonly oldText: string;
  readonly newText: string;
  readonly reason: string;
}

/**
 * 后一条作用于前一条的结果：模型写下这一批时脑子里就是「先改这里、再把刚才那个名字改掉」，
 * 每一条都拿原始内容去对，第二条就会静默地对不上。
 *
 * 某一条对不上不毁掉整批：换成的照常落地并计数，没换成的把原文、新文与原因交回去。
 * 这里会出什么错：整批先写回再判对错，或者在内存里攒着不给失败项 —— 模型看见 `success`，
 * 而盘上少了一条它要的改动。
 */
export class BatchEditTool implements Tool {
  readonly name = "batch_edit";
  readonly description = [
    "Edit text in a file in batches, applying many replacements in one call.",
    "Submit all changes to the same file in a single call (the replacements array) — parallel edits to the same file overwrite each other.",
    "Replacements are applied in order, each on the result of the previous one: a later oldText is matched against the content already produced by the earlier replacements.",
  ].join("\n");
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
            oldText: { type: "string", description: "Text to replace" },
            newText: { type: "string", description: "Replacement text" },
            isReplaceAll: {
              type: ["boolean", "null"],
              description:
                "Whether to replace all matches (null means false: only the first match is replaced). Make sure the oldText you provide is precise enough to avoid unintended replacements",
              default: false,
            },
          },
          required: ["oldText", "newText", "isReplaceAll"],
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
      // 只回显没换成的那些：换成的那些回显原文与新文会把输出撑大，计数就够了
      const failed: FailedReplacement[] = [];

      for (const item of replacements) {
        const replacement = asRecord(item);
        const oldText = textOf(replacement.oldText) ?? "";
        const newText = textOf(replacement.newText) ?? "";

        if (typeof replacement.oldText !== "string") {
          failed.push({ oldText, newText, reason: "oldText must be a string" });
          continue;
        }
        if (typeof replacement.newText !== "string") {
          failed.push({ oldText, newText, reason: "newText must be a string" });
          continue;
        }
        // 空串会匹配每一个位置，不是一次编辑
        if (oldText === "") {
          failed.push({ oldText, newText, reason: "oldText must not be empty" });
          continue;
        }

        const replaced = replaceText(
          content,
          replacement.oldText,
          replacement.newText,
          replacement.isReplaceAll === true,
        );
        if (replaced.replacedCount === 0) {
          failed.push({
            oldText,
            newText,
            reason:
              "No exact match found for this oldText (matched against the content after the previous replacements in this batch)",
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
