import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";

import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import { describe } from "../../app/document.js";
import type { ToolDeps } from "./BuiltinSource.js";
import { objectArg, stringArg } from "./args.js";
import { resolveIn } from "./resolve.js";

type LineEnding = "LF" | "CRLF" | "mixed";

interface ScanResult {

  readonly lines: number;

  readonly chars: number;

  readonly maxCol: number;

  readonly lineIndexOfMaxCol: number;
  readonly lineEnding: LineEnding;

  readonly colCountMap: Record<string, number>;
}

export class InspectFileTool implements Tool {
  readonly name = "inspect_file";
  readonly description =
    "Report a file's structure without reading its content: line count, character count, the " +
    "longest line's column count and line index, average column count, and line endings (LF, " +
    "CRLF or mixed). Use it to size up a file before choosing a range for read. Streaming scan, " +
    "no size limit.";
  readonly parameters = {
    type: "object",
    properties: {
      path: { type: "string", description: "File path" },
      with_col_count_map: {
        type: ["boolean", "null"],
        description:
          "Whether to return a per-line column count map (object: line index → column count, line index is 0-based). null means false. When there are many lines the map may be too large; in that case only the overview fields are returned.",
        default: false,
      },
    },
    required: ["path", "with_col_count_map"],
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

      const with_col_count_map = args.with_col_count_map === true;
      const result = await scan(filePath, with_col_count_map);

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

      if (!with_col_count_map) return JSON.stringify(summary);

      const limit = this.deps.settings.scoped({ cwd: ctx.cwd }).max_tool_output;
      const payload = JSON.stringify({ ...summary, colCountMap: result.colCountMap });
      if (payload.length > limit) {
        return JSON.stringify({
          ...summary,
          colCountMapOmitted: true,
          warning:
            `Line length details too large: overview plus colCountMap total ${payload.length} characters, ` +
            `exceeding the limit of ${limit} characters; not written to disk. The file is beyond the supported size, ` +
            `so use exec to locate the target, then read it in chunks by range.`,
        });
      }
      return payload;
    } catch (cause) {
      return describe(cause);
    }
  }
}

async function scan(filePath: string, with_col_count_map: boolean): Promise<ScanResult> {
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

  let pendingCr = false;

  const endLine = (): void => {
    if (with_col_count_map) colCountMap[String(lines)] = col;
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

  if (pendingCr) col += 1;

  if (sawAnyChar && !lastWasNewline) endLine();

  const lineEnding: LineEnding = sawCrlf && sawLf ? "mixed" : sawCrlf ? "CRLF" : "LF";
  return { lines, chars, maxCol, lineIndexOfMaxCol, lineEnding, colCountMap };
}
