/** `read`：读一个文件，可以按范围分批。 */
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";

import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import { describe } from "../../app/document.js";
import type { ToolDeps } from "./BuiltinSource.js";
import { objectArg, stringArg } from "./args.js";
import { guardOutput } from "./outputGuard.js";
import { resolveIn } from "./resolve.js";

/**
 * 整份读进来的上限：超过这个字节数就不整份读。
 *
 * 它和工具输出上限是两条尺子：这一条挡的是「把几百兆塞进内存」，那一条挡的是「往上下文里灌水」。
 * 两者都不截断：超大就明说多大、该改用 `inspect_file` 与 `range` 分批读，半个文件比没有更坏。
 */
const READ_LIMIT = 300 * 1024;

export class ReadTool implements Tool {
  readonly name = "read";
  readonly description =
    "Read a file, or a range of it. Without a range a file over 300 KiB is refused with its size, " +
    "and a read over the output limit comes back as a warning instead of its content; pass a range " +
    "to fetch a large file in chunks.";
  readonly parameters = {
    type: "object",
    properties: {
      path: { type: "string", description: "File path" },
      range: {
        type: ["array", "null"],
        description:
          "Read range [startLine, startCol, endLine, endCol]; rows and columns are 0-based, -1 means the last position. " +
          "For example, [0, 0, 100, -1] reads from line 0, column 0 through the last column of line 100; null reads the whole file.",
        items: { type: "number" },
      },
    },
    required: ["path", "range"],
    additionalProperties: false,
  };

  constructor(private readonly deps: ToolDeps) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const path = stringArg(args, "path");
    if (path === undefined) return 'read expects "path" to be a string';

    const filePath = resolveIn(ctx.cwd, path);
    try {
      const stats = await stat(filePath);
      if (!stats.isFile()) return `Cannot read "${filePath}": it is not a file`;

      const range = rangeOf(args.range);
      if (range === undefined) {
        if (stats.size > READ_LIMIT) return tooLarge(filePath, stats.size);
        const content = await readFile(filePath, "utf-8");
        const statsLine = `The file has ${countLines(content)} lines and ${content.length} characters. `;
        return await this.guard(content, statsLine, ctx);
      }

      // 有范围就按行切：先数一遍行数，再只读落在范围内的那几行，整份不落内存
      const total = await countFile(filePath);
      const sliced = await sliceByRange(filePath, range, total.lines);
      if (sliced === "" && total.chars > 0) {
        return (
          `Range ${JSON.stringify(range)} selected nothing from this file ` +
          `(${total.lines} lines, ${total.chars} characters). ` +
          `Pass range: null to read the whole file.`
        );
      }
      return await this.guard(
        sliced,
        `The file has ${total.lines} lines and ${total.chars} characters. `,
        ctx,
      );
    } catch (cause) {
      return describe(cause);
    }
  }

  /**
   * 输出保护：超过上限时只警告、不落盘。落一份几百 KiB 的文件没有意义 —— 要的是那几行，
   * 而模型手里已经有 `range` 这一个入口。
   *
   * 上限按**这一次调用所在那个目录**那一层读（`TRD.md` §18：项目 → 数据根 → 默认）：一个项目把自己的
   * 上限调大，不影响同一台宿主上的另一个项目。
   */
  private async guard(text: string, statsLine: string, ctx: ToolCallContext): Promise<string> {
    const limit = this.deps.settings.scoped({ cwd: ctx.cwd }).maxToolOutput;
    return await guardOutput({
      tool: "read",
      content: text,
      isOverLimit: (value) => value.length > limit,
      buildWarning: () =>
        `Output too large: this read returned ${text.length} characters, exceeding the limit of ${limit} characters; not written to disk. ` +
        `${statsLine}Use the range parameter to read it in chunks (format [startLine, startCol, endLine, endCol], 0-based, -1 means the last position).`,
    });
  }
}

/** 说清多大、为什么没读、以及接下来怎么读 */
function tooLarge(filePath: string, bytes: number): string {
  return (
    `File too large to read in one pass: "${filePath}" is ${bytes} bytes, over the ${READ_LIMIT}-byte (300 KiB) read limit; ` +
    `nothing was read and nothing was truncated. Use inspect_file to see how many lines it has and which of them are the long ones, ` +
    `then pass the range parameter ([startLine, startCol, endLine, endCol]; 0-based, -1 means the last position) to read it in chunks.`
  );
}

/**
 * 把模型给的 `range` 归一成四个数字，或 `undefined`（= 读全文）。
 *
 * 严格模式下可选参数是「必填但可为 null」，模型本该传 `null`；实际会见到 `[]`、`[0, 0]`、
 * 带 `null` 的数组这些写法 —— 它们都该当「没给」，而不是切出一串空的。
 */
function rangeOf(value: unknown): readonly number[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  if (!value.every((item) => typeof item === "number" && Number.isFinite(item))) return undefined;
  return value.slice(0, 4) as number[];
}

/**
 * 按 [起始行, 起始列, 结束行, 结束列] 切一片（0-based，-1 表末位）。
 *
 * 行数先由 {@link countFile} 数出来，所以负索引也能落到具体的那一行；切片这一趟只收范围内的行，
 * 走过结束行就停 —— 一次 `range` 读一个几百兆文件里的十行，内存里只有那十行。
 */
async function sliceByRange(
  filePath: string,
  range: readonly number[],
  totalLines: number,
): Promise<string> {
  const [rawStartLine = 0, rawStartCol = 0, rawEndLine = -1, rawEndCol = -1] = range;
  const startLine = resolveIndex(rawStartLine, totalLines);
  const endLine = resolveIndex(rawEndLine, totalLines);
  if (endLine < startLine) return "";

  const selected: string[] = [];
  let index = 0;
  for await (const line of linesOf(filePath)) {
    if (index > endLine) break;
    if (index >= startLine) {
      const from = index === startLine ? resolveIndex(rawStartCol, line.length) : 0;
      const to = index === endLine ? resolveIndex(rawEndCol, line.length) : line.length - 1;
      selected.push(line.slice(from, to + 1));
    }
    index += 1;
  }
  return selected.join("\n");
}

/** 数行数与字符数（整份的字符数以换行符也计，与 `content.length` 同一个口径） */
async function countFile(filePath: string): Promise<{ lines: number; chars: number }> {
  let lines = 0;
  let chars = 0;
  for await (const line of linesOf(filePath)) {
    lines += 1;
    chars += line.length;
  }
  // 空文件按 0 行记：一个字符都没有的文件里没有可读的行
  if (lines === 1 && chars === 0) return { lines: 0, chars: 0 };
  return { lines, chars: chars + (lines - 1) };
}

/**
 * 按 `\n` 切行，边读边给：与 `content.split("\n")` 同一个口径（末尾那个换行后面还有一行空的），
 * 区别只在不把整份读进内存。
 */
async function* linesOf(filePath: string): AsyncGenerator<string> {
  const decoder = new StringDecoder("utf8");
  let rest = "";
  for await (const chunk of createReadStream(filePath)) {
    rest += decoder.write(chunk as Buffer);
    let at = rest.indexOf("\n");
    while (at >= 0) {
      yield rest.slice(0, at);
      rest = rest.slice(at + 1);
      at = rest.indexOf("\n");
    }
  }
  yield rest + decoder.end();
}

/** 解析行列索引：-1 表末位，其余负值自末尾倒数，越界夹到有效范围 */
function resolveIndex(index: number, length: number): number {
  if (!Number.isFinite(index) || length === 0) return 0;
  const normalized = index < 0 ? length + index : index;
  if (normalized < 0) return 0;
  if (normalized > length - 1) return length - 1;
  return normalized;
}

/** 统计文本行数（空文本记 0 行） */
function countLines(text: string): number {
  return text.length === 0 ? 0 : text.split("\n").length;
}
