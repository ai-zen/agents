/** `find_text`：在一批文件里找文字或正则。 */
import { glob } from "node:fs/promises";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import { describe } from "../../shared/document.js";
import type { ToolDeps } from "./BuiltinSource.js";
import { objectArg, positiveArg, stringArg } from "./args.js";
import { guardOutput, headPreview } from "./outputGuard.js";
import { resolveIn } from "./resolve.js";
import { checkBaseDirectory, excludePatterns } from "./searchBase.js";

/** 一条命中：行号（1-based，人读的那一种）、截短后的行、以及正则命中的那一段 */
interface MatchItem {
  readonly line: number;
  readonly content: string;
  readonly match?: string;
}

interface MatchResult {
  readonly file: string;
  readonly matches: readonly MatchItem[];
}

const DEFAULT_MAX_MATCHES = 200;
/** 单个文件的上限（字节）：与 `read` 的 300 KiB 同一条尺子，只是这边是跳过而不是报错 */
const DEFAULT_MAX_FILE_SIZE = 300 * 1024;
const DEFAULT_MAX_LINE_LENGTH = 200;

/**
 * 只报命中的文件、行号与那一行，不报整份文件：一次搜索要回答的是「在哪一行」，正文由 `read`
 * 按范围去取。三个上限都写进了描述，模型不用试出来。
 */
export class FindTextTool implements Tool {
  readonly name = "find_text";
  readonly description = [
    "Find where text occurs, supporting plain text or regex matching; returns file names with line numbers and line content.",
    "Defaults, all overridable by parameter: at most 200 matches in total (maxMatches), files larger than 307200 bytes (300 KiB) are skipped (maxFileSize), and every reported line is cut to 200 characters (maxLineLength). Results beyond a limit are marked truncated.",
    "When nothing matches you get a sentence saying so, not an empty list.",
  ].join("\n");
  readonly parameters = {
    type: "object",
    properties: {
      path: { type: "string", description: "glob cwd" },
      pattern: { type: "string", description: "glob pattern" },
      text: {
        type: ["string", "null"],
        description:
          "Text to search for (mutually exclusive with regex; pass null when using regex)",
      },
      regex: {
        type: ["string", "null"],
        description:
          "Regular expression (mutually exclusive with text, e.g. \\bconst\\s+\\w+; pass null when using text)",
      },
      exclude: {
        type: ["array", "null"],
        description:
          'Array of glob patterns to exclude. When null, defaults to ["**/node_modules/**"]; pass an explicit list to override.',
        items: { type: "string" },
      },
      maxMatches: {
        type: ["number", "null"],
        description: "Maximum total matches (null means 200)",
      },
      maxFileSize: {
        type: ["number", "null"],
        description:
          "Maximum file size in bytes; larger files are skipped (null means 307200, i.e. 300KB)",
      },
      maxLineLength: {
        type: ["number", "null"],
        description: "Truncation length for line content and matched substrings (null means 200)",
      },
    },
    required: [
      "path",
      "pattern",
      "text",
      "regex",
      "exclude",
      "maxMatches",
      "maxFileSize",
      "maxLineLength",
    ],
    additionalProperties: false,
  };

  constructor(private readonly deps: ToolDeps) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const pattern = stringArg(args, "pattern");
    if (pattern === undefined) return 'find_text expects "pattern" to be a string';
    const given = stringArg(args, "path");
    const base = given === undefined ? ctx.cwd : resolveIn(ctx.cwd, given);

    const text = stringArg(args, "text");
    const regexSource = stringArg(args, "regex");
    if (text === undefined && regexSource === undefined) {
      return "Provide either the text or the regex parameter";
    }

    try {
      // 基目录不存在/不是目录时明确报错：静默给一个空结果会被模型当成「没找到」
      const baseError = await checkBaseDirectory(base);
      if (baseError !== null) return baseError;

      const regex = regexSource === undefined ? null : new RegExp(regexSource);
      const exclude = excludePatterns(args.exclude);
      const maxMatches = positiveArg(args, "maxMatches") ?? DEFAULT_MAX_MATCHES;
      const maxFileSize = positiveArg(args, "maxFileSize") ?? DEFAULT_MAX_FILE_SIZE;
      const maxLineLength = positiveArg(args, "maxLineLength") ?? DEFAULT_MAX_LINE_LENGTH;

      const results: MatchResult[] = [];
      let totalMatches = 0;
      let filesScanned = 0;
      let truncated = false;

      for await (const file of glob(pattern, { cwd: base, exclude })) {
        if (ctx.signal.aborted) break;
        if (totalMatches >= maxMatches) {
          truncated = true;
          break;
        }

        const fullPath = join(base, file);
        const stats = await stat(fullPath);
        if (ctx.signal.aborted) break;

        if (!stats.isFile()) continue;
        // 过大就跳过（不是错）：一份几十兆的文件扫一遍也答不出「在哪一行」
        if (stats.size > maxFileSize) continue;

        filesScanned += 1;
        const content = await readFile(fullPath, "utf-8");
        if (ctx.signal.aborted) break;

        const matches: MatchItem[] = [];
        const lines = content.split("\n");
        for (let index = 0; index < lines.length; index += 1) {
          if (totalMatches >= maxMatches) {
            truncated = true;
            break;
          }
          const lineContent = lines[index];
          const found = regex === null ? undefined : regex.exec(lineContent);
          const hit = regex === null ? lineContent.includes(text ?? "") : found !== null;
          if (!hit) continue;

          matches.push({
            line: index + 1,
            content: truncate(lineContent, maxLineLength),
            ...(found === null || found === undefined
              ? {}
              : { match: truncate(found[0], maxLineLength) }),
          });
          totalMatches += 1;
        }

        if (matches.length > 0) results.push({ file, matches });
      }

      if (ctx.signal.aborted) {
        return await this.protect(JSON.stringify({ aborted: true, results }));
      }
      if (results.length === 0) {
        return noMatch(text ?? regexSource ?? "", pattern, base, filesScanned, exclude);
      }
      if (truncated) {
        return await this.protect(JSON.stringify({ truncated: true, totalMatches, results }));
      }
      return await this.protect(JSON.stringify(results));
    } catch (cause) {
      return describe(cause);
    }
  }

  /** 结果超限时落盘成 `result.json`，正文换成警告 + 头部预览 */
  private async protect(json: string): Promise<string> {
    const limit = this.deps.config.maxToolOutput;
    return await guardOutput({
      tool: "find_text",
      content: json,
      isOverLimit: (text) => text.length > limit,
      dump: (_dir, text) => [{ name: "result.json", content: text }],
      buildWarning: (warning) => {
        const preview = headPreview(json);
        return JSON.stringify({
          outputTooLarge: true,
          warning:
            `Output too large: the results total ${json.length} characters, exceeding the limit of ${limit} characters. ` +
            `The full result has been written to disk (result.json) and can be read in chunks with read.`,
          files: warning.files,
          chars: json.length,
          ...preview,
        });
      },
    });
  }
}

/**
 * 一处都没有时的回答。
 *
 * 一个空数组（`[]`）在这里是有歧义的：它既可以是「扫过了，真的没有」，也可以是「基目录其实
 * 不存在」或者「pattern 一个文件都没匹配上」—— 模型分不出这三种，就会换个说法再搜一遍。
 * 这一句把「扫了几个文件」摆出来，前两种因此各自归位。
 */
function noMatch(
  needle: string,
  pattern: string,
  base: string,
  filesScanned: number,
  exclude: readonly string[],
): string {
  return (
    `No match: ${JSON.stringify(needle)} does not occur in any of the ${filesScanned} files matching ` +
    `${JSON.stringify(pattern)} under ${base}. The scan was real: files matching ${JSON.stringify(exclude)} ` +
    `were skipped, as were files too large to read. If you expected a hit, broaden the pattern, drop the exclude list, ` +
    `or search for a shorter piece of text.`
  );
}

/** 截到指定长度，超出以 `…` 结尾 */
function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max)}…`;
}
