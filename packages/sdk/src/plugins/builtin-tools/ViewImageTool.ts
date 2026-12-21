import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";

import type { AgentNS, Tool, ToolCallContext } from "@ai-zen/agents-core";

import { imageSectionOf } from "../../modules/asset/records.js";
import type { DomainName } from "../../modules/workspace/Sources.js";

import { endpointOf } from "../../modules/config/Config.js";
import type { ToolDeps } from "./BuiltinSource.js";
import { objectArg, stringArg } from "./args.js";
import { resolveIn } from "./resolve.js";
import { describe } from "../../app/document.js";

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

export class ViewImageTool implements Tool {
  readonly name = "view_image";
  readonly description =
    "View a local image and analyze it: read text in it, describe its content or read a chart. " +
    "Pass a file path; the file is stored as an asset and sent to the model as image content. " +
    "Remote http(s) URLs and local URLs such as file:// are not supported: download the image " +
    "first and pass its path.";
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

  readonly requiresModelInput = "image";

  readonly requires: DomainName = "assets";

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

    if (isLocalUrl(target)) {
      return "Local URLs are not supported (the API provider cannot download them). Use a file path for local images, not a local link";
    }
    if (/^https?:\/\//i.test(target)) {
      return "Remote image URLs are not supported yet: fetch the image to a file with exec, then pass the local file path";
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

      const endpoint = endpointOf(this.deps.config, ctx.agent?.model?.endpointId);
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

function isLocalUrl(value: string): boolean {
  if (/^file:\/\//i.test(value)) return true;
  const host = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
  return host !== undefined && /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)$/i.test(host);
}
