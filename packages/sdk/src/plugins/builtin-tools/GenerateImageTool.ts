import type { AgentNS, Tool, ToolCallContext } from "@ai-zen/agents-core";

import { imageSectionOf } from "../asset/records.js";
import type { DomainName } from "../workspace/Sources.js";

import { type ConfigEndpoint, type ConfigImageModel, endpointOf } from "../config/Config.js";
import { wireHeadersOf } from "../models/wireHeaders.js";
import { describe } from "../../app/document.js";
import { objectArg, stringArg } from "./args.js";
import type { ToolDeps } from "./BuiltinSource.js";

interface ImagesPayload {
  readonly created?: number;
  readonly data?: readonly { readonly url?: string; readonly b64_json?: string }[];
}

export class GenerateImageTool implements Tool {
  readonly name = "generate_image";
  readonly description =
    "Generate an image from a text description. The picture is stored as an asset of this machine " +
    "and returned as image content; the tool returns no URL and no file path, so use it for images " +
    "that do not exist yet.";
  readonly parameters = {
    type: "object",
    properties: {
      prompt: {
        type: "string",
        description:
          "Text description of the desired image; describe the subject, style, composition and other details",
      },
      model: {
        type: ["string", "null"],
        description:
          "Image model ID. null means the configured default image model; if the given model does not exist, this tool returns the list of currently available models.",
      },
      size: {
        type: ["string", "null"],
        description:
          "Image size. null means the model default size. cogview series: 1024x1024, 768x1344, 864x1152, 1344x768, 1152x864, 1440x720, 720x1440. glm-image: 1280x1280, 1568x1056, 1056x1568, 1472x1088, 1088x1472, 1728x960, 960x1728.",
      },
      quality: {
        type: ["string", "null"],
        description:
          "Image quality. hd: fine (about 20 seconds), standard: fast (about 5-10 seconds); null means the model default",
        enum: ["hd", "standard", null],
      },
    },
    required: ["prompt", "model", "size", "quality"],
    additionalProperties: false,
  };

  readonly requires: DomainName = "images";

  constructor(private readonly deps: ToolDeps) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const prompt = (stringArg(args, "prompt") ?? "").trim();
    if (prompt === "") {
      return "generate_image requires the prompt parameter: a non-empty text description of the image";
    }

    const images = this.deps.images;
    if (images === undefined) {
      throw new Error(
        "generate_image: this host's assembly did not pass the `images` check (the root has no image-model field)",
      );
    }
    const imageModels = images.models;
    if (imageModels.length === 0) {
      return "generate_image: no image model is configured (imageModels is empty in the configuration), so there is nothing to draw with. Add an image model to the configuration first";
    }

    const wanted =
      stringArg(args, "model") ?? this.deps.settings.scoped({ cwd: ctx.cwd }).defaultImageModel;
    const imageModel = images.pick(wanted);
    if (imageModel === undefined) {
      return `generate_image: image model "${wanted}" does not exist. Available image models: ${imageModels
        .map((one) => one.id)
        .join(", ")}`;
    }
    const endpoint = endpointOf(this.deps.config, imageModel.endpointId);
    if (endpoint === undefined) {
      return `generate_image: the endpoint "${imageModel.endpointId}" of image model "${imageModel.name}" is not configured`;
    }

    if (endpoint.apiKey === "") {
      return `generate_image: the API key of endpoint "${endpoint.name}" is not set`;
    }

    const size = stringArg(args, "size") ?? imageModel.defaultSize;
    const quality = stringArg(args, "quality") ?? imageModel.defaultQuality;
    const body: Record<string, string> = { model: imageModel.modelName, prompt };
    if (size !== undefined) body.size = size;
    if (quality !== undefined) body.quality = quality;

    const headers = wireHeadersOf({
      apiKey: endpoint.apiKey,
      headers: endpoint.headers,
      ...(endpoint.providerSessionHeader === undefined
        ? {}
        : { providerSessionHeader: endpoint.providerSessionHeader }),
      ...(ctx.sessionId === undefined ? {} : { providerSessionId: ctx.sessionId }),
    });

    const payload = await this.post(endpoint, body, headers, ctx.signal);
    if (typeof payload === "string") return payload;

    return await this.storeOf(payload, imageModel, endpoint, ctx.sessionId);
  }

  private async post(
    endpoint: ConfigEndpoint,
    body: Record<string, string>,
    headers: Record<string, string>,
    signal: AbortSignal,
  ): Promise<ImagesPayload | string> {
    const url = `${endpoint.baseUrl}/images/generations`;
    let response: Response;
    try {
      response = await this.deps.fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal,
      });
    } catch (cause) {
      return signal.aborted
        ? "generate_image: aborted before the endpoint answered"
        : `generate_image cannot reach ${url}: ${describe(cause)}`;
    }

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      const said = text.trim() === "" ? "" : `: ${clip(text)}`;
      return `generate_image failed: ${url} answered HTTP ${response.status} ${response.statusText}${said}`;
    }
    try {
      return (await response.json()) as ImagesPayload;
    } catch (cause) {
      return signal.aborted
        ? "generate_image: aborted while reading the response"
        : `generate_image failed: ${url} answered something that is not JSON (${describe(cause)})`;
    }
  }

  private async storeOf(
    payload: ImagesPayload,
    imageModel: ConfigImageModel,
    endpoint: ConfigEndpoint,
    providerSessionId: string | undefined,
  ): Promise<AgentNS.ToolResult> {
    const items = payload.data ?? [];
    const blocks: AgentNS.ContentBlock[] = [];
    for (const [index, item] of items.entries()) {
      let bytes: Uint8Array | undefined;
      if (typeof item.b64_json === "string" && item.b64_json !== "") {
        bytes = Buffer.from(item.b64_json, "base64");
      } else if (typeof item.url === "string" && item.url !== "") {
        const downloaded = await this.download(item.url);
        if (typeof downloaded === "string") return downloaded;
        bytes = downloaded;
      }
      if (bytes === undefined) continue;

      const mime = imageMime(bytes);
      try {
        const row = await this.deps.assets.put(bytes, {
          mime,

          name: `generated-${imageModel.id}-${index}.${mime === "image/jpeg" ? "jpg" : mime.slice("image/".length)}`,

          endpoint,
          ...(providerSessionId === undefined ? {} : { providerSessionId }),
        });
        blocks.push(imageSectionOf(row));
      } catch (cause) {
        return `generate_image failed: the image could not be stored as an asset (${describe(cause)})`;
      }
    }

    if (blocks.length === 0) {
      return "generate_image: the endpoint returned no image: neither `url` nor `b64_json` was present in the response";
    }
    return blocks;
  }

  private async download(url: string): Promise<Uint8Array | string> {
    try {
      const response = await this.deps.fetch(url);
      if (!response.ok) {
        return `generate_image failed: cannot download the generated image from ${url}: HTTP ${response.status} ${response.statusText}`;
      }
      return new Uint8Array(await response.arrayBuffer());
    } catch (cause) {
      return `generate_image failed: cannot download the generated image from ${url}: ${describe(cause)}`;
    }
  }
}

function imageMime(bytes: Uint8Array): string {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x47, 0x49, 0x46])) return "image/gif";
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP"
  ) {
    return "image/webp";
  }
  return "image/png";
}

function startsWith(bytes: Uint8Array, expected: readonly number[]): boolean {
  if (bytes.length < expected.length) return false;
  for (let at = 0; at < expected.length; at += 1) {
    if (bytes[at] !== expected[at]) return false;
  }
  return true;
}

function clip(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length <= 300 ? oneLine : `${oneLine.slice(0, 300)}…`;
}
