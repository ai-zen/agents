/**
 * `generate_image`：按一句文字描述画一张图。
 *
 * 旧版这一把在 `reference/agents/packages/sdk/src/scope/plugins/builtin/GenerateImageTool.ts`（241 行），
 * 走 OpenAI 兼容端点的 `images.generate`。这里做同一件事，换掉的是三处：
 *
 * - **出网不靠 SDK**：本仓不加依赖，`POST {baseUrl}/images/generations` 是手写的（旧版那一句在
 *   `GenerateImageTool.ts:20-25`：`new OpenAI({ apiKey, baseURL }).images.generate(...)`，请求体就是
 *   `{ model, prompt, size, quality }` 这四个键）。
 * - **头按聊天那几条路的同一份拼法**：`models/wireHeaders.ts` 的 `wireHeadersOf`，与
 *   `EndpointModel.wireHeaders` 是同一份实现，所以 `endpoints[].headers` 与 `providerSessionHeader`
 *   在这一条路上同样发得出去。
 * - **回来的图落进素材域、交回素材引用**：旧版把 `b64_json` 写到系统临时目录、把 `url` 原样交回
 *   （`GenerateImageTool.ts:143-158` 与 `:216-231` 的 `saveBase64Image`），模型再自己 `view_image(URL)`
 *   或 `download_file`。本仓的规矩是历史里只有 `{ type: "image", assetId }`（一个字节都不进历史），
 *   而 `view_image` 不收远程地址，所以 `url` 那一支也要在这里下回来、落域。
 *
 * 可用性由 `requires: "images"` 声明（`TRD.md` §5.2 的两条判据之一）：没配图片模型时根上没有
 * `app.images`，装配那一拍就不把这把工具报给模型 —— 用户看到的是「模型手上没有这把工具」。
 * 配了模型而点名的 id 不在、或者默认那一格指着一条已经删掉的模型时，由 {@link call} 自己回一句
 * 说得清的话。
 * 这里会出什么错：在这一格之外再判一次「配没配」（比如来源那一侧再滤一道）—— 同一件事两处近似值，
 * 「配了模型没设默认」那种宿主上工具会凭空消失，而两边都不报错。
 */
import type { AgentNS, Tool, ToolCallContext } from "@ai-zen/agents-core";

import { imageSectionOf } from "../../asset/records.js";

import { type ConfigEndpoint, type ConfigImageModel, endpointOf } from "../../config/Config.js";
import { wireHeadersOf } from "../../models/wireHeaders.js";
import { describe } from "../../app/document.js";
import { objectArg, stringArg } from "./args.js";
import type { ToolDeps } from "./BuiltinSource.js";

/** 端点回的那一份：OpenAI 兼容的图片面回 `{ created, data: [{ url } | { b64_json }] }` */
interface ImagesPayload {
  readonly created?: number;
  readonly data?: readonly { readonly url?: string; readonly b64_json?: string }[];
}

export class GenerateImageTool implements Tool {
  readonly name = "generate_image";
  readonly description =
    "Generate an image from a text description. The image is stored as an asset of this machine and handed back as image content: the bytes stay in the asset store, history keeps only its asset id, and the picture reaches the model in the shape its endpoint needs. Use view_image afterwards only for images that already exist on disk; this tool never returns a URL or a file path.";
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
  /** 它把回来的字节落进素材域：那一格不在的宿主上，这把工具装了也跑不动（与 `view_image` 同一格） */
  /**
   * 要根上有图片模型那一格（`TRD.md` §8：工具从根上取 `app.assets` / `app.images` / `app.config`；
   * §5.2：可用性只由两格声明，这一格是其一）。
   *
   * 没配图片模型时根上没有 `app.images`，装配那一道 `missing-domain` 筛于是不把这把工具报给模型 ——
   * 「配了模型没设默认」那种宿主上它照旧在（调用那一侧会回落到 `imageModels[0]`）。
   * 这里**不写第三格判据**：判据多一处，两处迟早判出两个答案。
   */
  readonly requires = "images";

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
      // 装配那一道 `requires` 筛保证走到这里时有这一格；真没有就是装配被绕过了，别装作能画
      throw new Error(
        "generate_image: 这台宿主的装配没有过 `images` 那一筛（根上没有图片模型那一格）",
      );
    }
    const imageModels = images.models;
    if (imageModels.length === 0) {
      return "generate_image: no image model is configured (imageModels is empty in the configuration), so there is nothing to draw with. Add an image model to the configuration first";
    }
    // 点名的 id 与默认那一格都可能指不到：前者是模型自己填错了，后者是用户删掉了那一条而默认格还指着它
    const wanted = stringArg(args, "model") ?? this.deps.settings.defaultImageModel;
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
    // 画图这一笔要花用户的钱：钥匙没有就停在这里，不要让端点回一句 401
    if (endpoint.apiKey === "") {
      return `generate_image: the API key of endpoint "${endpoint.name}" is not set`;
    }

    // 三格缺省取这一条图片模型上的那两格（旧版 `GenerateImageTool.ts:126-134`）；都没给就不带那个键
    const size = stringArg(args, "size") ?? imageModel.defaultSize;
    const quality = stringArg(args, "quality") ?? imageModel.defaultQuality;
    const body: Record<string, string> = { model: imageModel.modelName, prompt };
    if (size !== undefined) body.size = size;
    if (quality !== undefined) body.quality = quality;

    // 头与聊天那几条路同一份：端点上手写的几格、以及这一段会话的标识那一条。
    // 值是这一段会话的 id（`Sessions` 交给模型的那一串），于是服务方那一侧认得出这是同一段上下文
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

  /**
   * 发这一次请求，交回解出来的那一份；出了岔子交回一句说得清的话（旧版那一处是 `try/catch` 折成
   * `{ success: false, error }`，这里直接给句子：工具结果里那一串 JSON 模型还得自己读一遍）。
   *
   * 三件事分三句：连不上（端点没起／DNS）、端点回了错状态（钥匙、型号、参数不对）、回来的不是 JSON。
   * 三种处置完全不同，混成一句「生成失败」的话，查的人只能一次次试。
   */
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
    // 错误信封的读法：状态码带上，再把端点自己的话截一段（端点回了错页时那一句往往就是原因）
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

  /**
   * 回来的那几张图逐个落进素材域，交回内容块（历史里只有 `assetId`，字节在素材域）。
   *
   * 两支都收：`b64_json` 直接解码；只有 `url` 的端点在**这里**把它下回来 —— 本仓的 `view_image`
   * 不收远程地址，把链接交给模型等于交了一份它用不了的东西，而链接本身也不该进历史（会过期）。
   *
   * 落域时把**当前端点**一并交给素材域（`Assets.put` 的 `endpoint` 那一格）：这一把工具刚刚才把
   * 请求打到那一台上去，知道是哪一台、不用猜。那一台认 Files API 时，这张图落地的同一步就上传了（字节此刻
   * 就在手上），之后每一条发给它的请求只带一个 `file_id`（`TRD.md §7` 那张表的产出侧写入口）。
   *
   * 一个都没拿到就回一句错（旧版同一句：只看 `url` 会把「只回 `b64_json` 的模型」变成假成功）。
   */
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
          // 名字只给界面上那一行看（`AssetRow.name`），落域的键是内容摘要
          name: `generated-${imageModel.id}-${index}.${extensionOf(mime)}`,
          // 当前端点：这一趟就是打给它那一台（见上面那段注释）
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

  /** 只给了链接的那一支：下回来的字节，或者一句说清哪个地址没下来的话 */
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

/**
 * 字节是什么类型：只看文件头（旧版 `GenerateImageTool.ts:190-210` 的 `imageExtension` 是同一张表，
 * 只是它交扩展名、这里交 mime）。
 *
 * 认不出来就当 PNG —— 旧版同一个兜底：`cogview` 那一族回的就是 PNG，而「认不出」不等于「不是图」。
 * 这一步不能省：`Assets.put` 原样收下调用方说的 mime（`probe.ts` 也只认 PNG/JPEG 两种量宽高），
 * 说错了的话，出网那一刻 `data:image/png;base64,...` 前面那一段就与字节不符。
 */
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

/** mime → 文件名后缀（只给 `AssetRow.name` 用） */
function extensionOf(mime: string): string {
  return mime === "image/jpeg" ? "jpg" : mime.slice("image/".length);
}

function startsWith(bytes: Uint8Array, expected: readonly number[]): boolean {
  if (bytes.length < expected.length) return false;
  for (let at = 0; at < expected.length; at += 1) {
    if (bytes[at] !== expected[at]) return false;
  }
  return true;
}

/** 端点回的那一段话截一段进句子：整段可能是一页 HTML，模型读它没有用 */
function clip(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length <= 300 ? oneLine : `${oneLine.slice(0, 300)}…`;
}
