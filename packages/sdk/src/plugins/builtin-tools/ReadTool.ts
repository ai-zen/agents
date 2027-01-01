import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";

import type { ToolCallContext } from "@ai-zen/agents-core";

import { describe } from "../../app/document.js";
import type { ToolDeps } from "./BuiltinSource.js";
import { ArgsTool, stringArg } from "./args.js";
import { guardOutput } from "./outputGuard.js";
import { resolveIn } from "./resolve.js";

const READ_LIMIT = 300 * 1024;
const READ_LIMIT_KIB = READ_LIMIT / 1024;

export class ReadTool extends ArgsTool {
  readonly name = "read";
  readonly description =
    `Read a file, or a range of it. Without a range a file over ${READ_LIMIT_KIB} KiB is refused with its size, ` +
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

  constructor(private readonly deps: ToolDeps) {
    super();
  }

  protected async run(args: Record<string, unknown>, ctx: ToolCallContext): Promise<string> {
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

  private async guard(text: string, statsLine: string, ctx: ToolCallContext): Promise<string> {
    const limit = this.deps.settings.scoped({ cwd: ctx.cwd }).max_tool_output;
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

function tooLarge(filePath: string, bytes: number): string {
  return (
    `File too large to read in one pass: "${filePath}" is ${bytes} bytes, over the ${READ_LIMIT}-byte (${READ_LIMIT_KIB} KiB) read limit; ` +
    `nothing was read and nothing was truncated. Use inspect_file to see how many lines it has and which of them are the long ones, ` +
    `then pass the range parameter ([startLine, startCol, endLine, endCol]; 0-based, -1 means the last position) to read it in chunks.`
  );
}

function rangeOf(value: unknown): readonly number[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  if (!value.every((item) => typeof item === "number" && Number.isFinite(item))) return undefined;
  return value.slice(0, 4) as number[];
}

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

async function countFile(filePath: string): Promise<{ lines: number; chars: number }> {
  let lines = 0;
  let chars = 0;
  for await (const line of linesOf(filePath)) {
    lines += 1;
    chars += line.length;
  }

  if (lines === 1 && chars === 0) return { lines: 0, chars: 0 };
  return { lines, chars: chars + (lines - 1) };
}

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

function resolveIndex(index: number, length: number): number {
  if (!Number.isFinite(index) || length === 0) return 0;
  const normalized = index < 0 ? length + index : index;
  if (normalized < 0) return 0;
  if (normalized > length - 1) return length - 1;
  return normalized;
}

function countLines(text: string): number {
  return text.length === 0 ? 0 : text.split("\n").length;
}
