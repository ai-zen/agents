/** `view_image`：看一眼图片。 */
import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";

import type { AgentNS, Tool, ToolCallContext } from "@ai-zen/agents-core";

import { imageSectionOf } from "../../asset/records.js";

import type { ToolDeps } from "./BuiltinSource.js";
import { objectArg, stringArg } from "./args.js";
import { resolveIn } from "./resolve.js";
import { describe } from "../../app/document.js";

/** 认得的四种；认不出扩展名时一句说清支持哪几种，不给模型猜的机会 */
const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

/**
 * 交回的是一个图片块（本机素材引用），不是字节、也不是 data URL：一份字节在素材域里只存一份，
 * 历史里只带 `assetId`，出网前才由方言换成厂商要的形状。
 *
 * 只对视觉模型开（`requiresModelInput`）：装配那一道问的是模型的事实，模型收不了图时这把工具
 * 根本不出现在它面前 —— 而不是让它调一个注定失败的入口。
 */
export class ViewImageTool implements Tool {
  readonly name = "view_image";
  readonly description =
    "View an image and analyze its content. Pass a local image path. The file is stored as an asset of this machine and sent to the model as image content in the shape its endpoint needs. Remote http(s) image URLs are not supported yet (download the file first, then pass its local path). Local URLs are not supported either (such as the file:// protocol, or http(s) addresses pointing to localhost/127.0.0.1 on this machine): use a file path for local images. Suitable for reading text in images, describing image content and analyzing charts.";
  readonly parameters = {
    type: "object",
    properties: {
      path_or_url: {
        type: "string",
        description:
          "Local image path (relative or absolute) or an http(s) image URL. Supported formats: JPEG, PNG, GIF, WebP. Local URLs are not supported (such as the file:// protocol, or http(s) addresses pointing to localhost/127.0.0.1 on this machine); use a file path for local images.",
      },
    },
    required: ["path_or_url"],
    additionalProperties: false,
  };
  /** 模型收不了图时这把工具不该出现在它面前（账 6.27） */
  readonly requiresModelInput = "image";
  /** 它把字节落进素材域：那一格不在的宿主上，这把工具装了也跑不动 */
  readonly requires = "assets";

  constructor(private readonly deps: ToolDeps) {}

  async call(
    input: unknown,
    ctx: ToolCallContext,
  ): Promise<string | readonly AgentNS.ContentBlock[]> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const target = stringArg(args, "path_or_url")?.trim();
    if (target === undefined || target === "") {
      return "view_image requires the path_or_url parameter (a local image path or an http(s) URL)";
    }

    // 服务商取不到「本机上的那个地址」：`file://` 与本机回环地址一律拒，说清原因
    if (isLocalUrl(target)) {
      return "Local URLs are not supported (the API provider cannot download them). Use a file path for local images, not a local link";
    }
    if (/^https?:\/\//i.test(target)) {
      return "Remote image URLs are not supported yet: download it with download_file, then pass the local file path";
    }

    const filePath = resolveIn(ctx.cwd, target);
    const stats = await stat(filePath).catch(() => null);
    if (stats === null) return `Local image not found: ${filePath}`;
    if (!stats.isFile()) return `"${filePath}" is not a file`;

    const mime = MIME_BY_EXTENSION[extname(filePath).toLowerCase()];
    if (mime === undefined) {
      const extension = extname(filePath) || "(no extension)";
      return `Unsupported image format "${extension}". Supported formats: JPEG, PNG, GIF, WebP`;
    }

    try {
      const bytes = await readFile(filePath);
      // 当前端点：这一把工具在哪个模型手里跑，它指向哪台端点。`ctx.agent?.model?.endpointId` 是配置里
      // 那条模型的端点 id，`config.endpoint` 把那一台拿出来（含能力位）；两格任何一格不在就不给 ——
      // 不知道端点就不传、不记（出网内联），不猜一台
      const endpointId = ctx.agent?.model?.endpointId;
      const endpoint = endpointId === undefined ? undefined : this.deps.config.endpoint(endpointId);
      const row = await this.deps.assets.put(bytes, {
        mime,
        name: basename(filePath),
        ...(endpoint === undefined ? {} : { endpoint }),
        ...(ctx.sessionId === undefined ? {} : { providerSessionId: ctx.sessionId }),
      });
      return [imageSectionOf(row)];
    } catch (cause) {
      return describe(cause);
    }
  }
}

/**
 * 指向本机的那个地址：`file://` 等本地协议，以及主机名是本机回环的 http(s) 地址。
 * 服务商在它那一侧取不到这些地址，放过去只会在出网那一步变成一句「下载失败」。
 */
function isLocalUrl(value: string): boolean {
  if (/^file:\/\//i.test(value)) return true;
  const host = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
  return host !== undefined && /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)$/i.test(host);
}
