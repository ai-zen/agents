/** `inspect_file`：只勘察结构，不读内容。 */
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";

import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import { describe } from "../../shared/document.js";
import type { ToolDeps } from "./BuiltinSource.js";
import { objectArg, stringArg } from "./args.js";
import { resolveIn } from "./resolve.js";

/** 行尾类型 */
type LineEnding = "LF" | "CRLF" | "mixed";

/** 流式扫描的结果 */
interface ScanResult {
  /** 总行数（0-based 行索引共 lines 个） */
  readonly lines: number;
  /** 总字符数（不含换行符，与各行「列数」之和一致） */
  readonly chars: number;
  /** 最长行的列数 */
  readonly maxCol: number;
  /** 最长行的行索引（0-based） */
  readonly lineIndexOfMaxCol: number;
  readonly lineEnding: LineEnding;
  /** 每行列数（行索引 → 列数），只在要的时候建 */
  readonly colCountMap: Record<string, number>;
}

/**
 * 流式扫一遍，交回行数、每行列数、行尾风格这些结构事实。
 *
 * 与 `read` 的 `range` 配套：大文件先看结构（有多少行、哪几行长），再决定读哪一段。
 * 它不受 `read` 那条 300 KiB 的限制，因为整份内容从头到尾没有一个时刻停在内存里。
 */
export class InspectFileTool implements Tool {
  readonly name = "inspect_file";
  readonly description =
    "Inspect a file's structural overview: total lines, total characters, the longest line's column count and its line index, average column count, and line ending type (LF/CRLF/mixed). Optionally returns a per-line column count map. Useful for sizing up a file before deciding which range is worth fetching: this is a streaming scan only, it never loads the whole file into memory and has no size limit.";
  readonly parameters = {
    type: "object",
    properties: {
      path: { type: "string", description: "File path" },
      withColCountMap: {
        type: ["boolean", "null"],
        description:
          "Whether to return a per-line column count map (object: line index → column count, line index is 0-based). null means false. When there are many lines the map may be too large; in that case only the overview fields are returned.",
        default: false,
      },
    },
    required: ["path", "withColCountMap"],
    additionalProperties: false,
  };

  constructor(private readonly deps: ToolDeps) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const path = stringArg(args, "path");
    if (path === undefined) return 'inspect_file expects "path" to be a string';

    const filePath = resolveIn(ctx.cwd, path);
    try {
      const stats = await stat(filePath);
      if (!stats.isFile()) return `"${filePath}" is not a file`;

      const withColCountMap = args.withColCountMap === true;
      const result = await scan(filePath, withColCountMap);

      const summary = {
        path: filePath,
        bytes: stats.size,
        lines: result.lines,
        chars: result.chars,
        maxCol: result.maxCol,
        lineIndexOfMaxCol: result.lineIndexOfMaxCol,
        avgCol: result.lines === 0 ? 0 : Math.round(result.chars / result.lines),
        lineEnding: result.lineEnding,
      };

      if (!withColCountMap) return JSON.stringify(summary);

      // 明细超限时只交回概况加一句说明，不落盘：文件规模已经超出可处理的范围，
      // 落一份几百万行的明细只是把一份读不完的东西写到另一个地方
      const limit = this.deps.config.maxToolOutput;
      const payload = JSON.stringify({ ...summary, colCountMap: result.colCountMap });
      if (payload.length > limit) {
        return JSON.stringify({
          ...summary,
          colCountMapOmitted: true,
          warning:
            `Line length details too large: overview plus colCountMap total ${payload.length} characters, ` +
            `exceeding the limit of ${limit} characters; not written to disk. The file is beyond the supported size, ` +
            `so use find_text to locate the target and then read it in chunks by range.`,
        });
      }
      return payload;
    } catch (cause) {
      return describe(cause);
    }
  }
}

/**
 * 流式扫描：统计行数、字符数与每行列数。
 * 口径：行索引 0-based；列数按字符数（UTF-16 长度）计、不含行尾换行符（CRLF 的 `\r` 不计）。
 */
async function scan(filePath: string, withColCountMap: boolean): Promise<ScanResult> {
  const decoder = new StringDecoder("utf8");
  const colCountMap: Record<string, number> = {};

  let lines = 0;
  let chars = 0;
  let col = 0;
  let maxCol = 0;
  let lineIndexOfMaxCol = 0;
  let sawLf = false;
  let sawCrlf = false;
  let lastWasNewline = false;
  let sawAnyChar = false;
  /** 上一个字符是 `\r`，还在等它后面是不是 `\n` */
  let pendingCr = false;

  const endLine = (): void => {
    if (withColCountMap) colCountMap[String(lines)] = col;
    if (col > maxCol) {
      maxCol = col;
      lineIndexOfMaxCol = lines;
    }
    chars += col;
    lines += 1;
    col = 0;
    lastWasNewline = true;
  };

  const processText = (text: string): void => {
    // 按 code unit 遍历，与 `String.length` 的口径一致
    for (let index = 0; index < text.length; index += 1) {
      const char = text[index];
      sawAnyChar = true;

      if (char === "\n") {
        if (pendingCr) {
          sawCrlf = true;
          pendingCr = false;
        } else {
          sawLf = true;
        }
        endLine();
        continue;
      }

      // 前一个字符是 `\r` 而它后面不是 `\n`：属孤立的 `\r`，算行内字符
      if (pendingCr) {
        col += 1;
        pendingCr = false;
      }

      if (char === "\r") {
        pendingCr = true;
        lastWasNewline = false;
        continue;
      }

      col += 1;
      lastWasNewline = false;
    }
  };

  for await (const chunk of createReadStream(filePath)) {
    processText(decoder.write(chunk as Buffer));
  }
  processText(decoder.end());

  // 文件末尾残留的孤立 `\r`
  if (pendingCr) col += 1;
  // 末行没有以换行结束（空文件不算一行）
  if (sawAnyChar && !lastWasNewline) endLine();

  const lineEnding: LineEnding = sawCrlf && sawLf ? "mixed" : sawCrlf ? "CRLF" : "LF";
  return { lines, chars, maxCol, lineIndexOfMaxCol, lineEnding, colCountMap };
}
