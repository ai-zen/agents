/** `download_file`：把一份东西下到盘上。 */
import { createWriteStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import { describe } from "../../app/document.js";
import type { Clock } from "../../app/ports.js";
import type { ToolDeps } from "./BuiltinSource.js";
import { objectArg, positiveArg, stringArg } from "./args.js";
import { resolveIn } from "./resolve.js";

/**
 * 流式写盘：一份几百兆的文件用 `arrayBuffer()` 会同时吃掉几倍于它的内存。
 *
 * 失败时盘上原有的字节一个都不动：没开始写就一个字节没碰，已经写了一部分就只如实说「这个文件
 * 可能不完整」，绝不擅自删 —— 那个路径上本来可能有一份好的，删掉就回不来了。
 */
export class DownloadFileTool implements Tool {
  /**
   * 时钟那一格是给「推不出名字时造一个」用的：工具不拿根，构造时收那一格（与 `ViewImageTool`
   * 同一个写法），于是它与行上那些时刻读的是同一只钟。
   */
  constructor(private readonly deps: Pick<ToolDeps, "clock" | "fetch">) {}

  readonly name = "download_file";
  readonly description =
    "Download a file from a URL (images, PDFs and other binary files) and save it to the local disk. The file name is inferred from the URL, or you can specify the save path.";
  readonly parameters = {
    type: "object",
    properties: {
      url: { type: "string", description: "URL to download the file from" },
      outputPath: {
        type: ["string", "null"],
        description:
          "Save path. May be a directory or a full file path. If null, the file is saved to the current working directory with the file name inferred from the URL.",
      },
      timeout: {
        type: "number",
        description:
          "Timeout in milliseconds (required). The download is aborted on timeout. Large files need a larger value.",
      },
    },
    required: ["url", "outputPath", "timeout"],
    additionalProperties: false,
  };

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const url = stringArg(args, "url");
    if (url === undefined || url === "") return "download_file: url must not be empty";
    const timeout = positiveArg(args, "timeout");
    if (timeout === undefined) {
      return `download_file: timeout is required and must be a positive number (milliseconds), got: ${JSON.stringify(args.timeout)}`;
    }

    // 只用来如实说明「文件可能不完整」，不做任何删除动作
    let startedWriting = false;

    try {
      const given = resolveIn(ctx.cwd, stringArg(args, "outputPath") ?? ".");
      const stats = await stat(given).catch(() => null);
      // 给的是目录（没给时那个就是工作目录）就往里放一个从 URL 推出来的名字，否则当成完整的文件路径
      const savePath = stats?.isDirectory() === true ? join(given, nameFromUrl(url, this.deps.clock)) : given;
      await mkdir(dirname(savePath), { recursive: true });

      // 总时长上限：`fetch` 只对响应头有兜底，响应体可以无限期地流下去
      const controller = new AbortController();
      const timer = setTimeout(
        () =>
          controller.abort(new Error(`下载「${url}」超时：等了 ${timeout}ms，它还没把正文发完`)),
        timeout,
      );
      const onAbort = (): void => controller.abort(ctx.signal.reason);
      ctx.signal.addEventListener("abort", onAbort, { once: true });

      try {
        const response = await this.deps.fetch(url, { signal: controller.signal });
        if (!response.ok) {
          throw new Error(`下载失败：端点回了 HTTP ${response.status} ${response.statusText}`);
        }
        if (response.body === null) {
          throw new Error("下载失败：端点回了一个没有正文的应答");
        }
        const contentType = response.headers.get("content-type") ?? "";

        // 到这一行才碰盘：前面几条失败时目标路径上原本的那一份一个字节都没动
        startedWriting = true;
        // `fetch` 的 body 是 web 那一套的 ReadableStream，与 node:stream/web 的同名类型不是同一个声明；
        // 形状一致，这里只把类型对齐，运行时不做任何转换
        const body = response.body as unknown as NodeReadableStream<Uint8Array>;
        await pipeline(Readable.fromWeb(body), createWriteStream(savePath));

        const written = await stat(savePath);
        return JSON.stringify({
          success: true,
          filePath: resolve(savePath),
          fileSize: `${(written.size / 1024).toFixed(1)} KB`,
          contentType,
          note: "File saved to local disk",
        });
      } finally {
        clearTimeout(timer);
        ctx.signal.removeEventListener("abort", onAbort);
      }
    } catch (cause) {
      return JSON.stringify({
        success: false,
        ...(ctx.signal.aborted ? { aborted: true } : {}),
        error: describe(cause) || "Download failed",
        ...(startedWriting
          ? { note: "The file at the save path may be incomplete or overwritten" }
          : {}),
      });
    }
  }
}

/** URL 里最后那一段；推不出来就给一个带时间戳的名字（空名字会把目标变成一个目录） */
function nameFromUrl(url: string, clock: Clock): string {
  try {
    const name = basename(new URL(url).pathname);
    return name === "" || name === "/" ? `download_${clock.now()}` : name;
  } catch {
    return `download_${clock.now()}`;
  }
}
