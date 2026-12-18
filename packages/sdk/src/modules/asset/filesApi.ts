/**
 * Files API：把一份素材传到端点，换一个 `file_id` 回来。
 *
 * 为什么要有这一支：图片段出网有两种形状 —— 内联的 base64（谁都收，字节随每条请求重发一遍）与
 * `file_id`（先上传一次，之后每条请求只带一个 id 与 `file` 块）。后者省请求体，有的服务方也更快，
 * 但它只在「这台端点认 Files API」时成立（配置里那一格 `endpoint.capabilities.filesApi`）。
 *
 * ## 谁调、什么时候调
 *
 * **产出侧在产生 assetId 的那一步调**（`Assets.put`）：那一刻字节就在手上，不必再从盘上读一次；
 * 调用方（图片工具、MCP media、`view_image`）手上也正好有当前那台端点。拿到了 `file_id` 就写两处
 * （内存那张 `(assetId, endpointId)` 表与库里那两格）。**出网那一刻只查表**：`asset/transport.ts`
 * 与三个族的 `wireImage` 不发任何请求，所以「出网路上一次 IO 都没有」照旧成立。
 *
 * 这里只做「传」，不判要不要传：判据在配置域那一格（`ConfigEndpoint.capabilities.filesApi`），
 * 调用点在素材域（`Assets.put`）。
 *
 * ## 失败不抛
 *
 * 交回「一句能看懂的话 + 状态码」给调用方（`Assets.put` 记一行日志，不写那两格）。一张图没传成
 * 不是素材没落成：素材照样可用，出网退回内联 base64（支持 Files API 的端点同样收 base64）。
 */
import type { ConfigEndpoint } from "../config/Config.js";
import type { Fetch } from "../../app/ports.js";
import { wireHeadersOf } from "../models/wireHeaders.js";
import { describe } from "../../app/document.js";

/** 端点回的那一格：OpenAI 兼容的 Files 面回 `{ id, object, ... }` */
const FILE_ID = /"id"\s*:\s*"([^"]+)"/;

/**
 * 一次上传的结果。
 *
 * 成了交回 `fileId`；没成交回那句能看懂的话与端点回的状态码（连不上时没有状态码 —— 那一趟根本没
 * 到端点那里，编一个出来会让人以为是对端说的）。两句都带端点地址：上传失败最常见的原因是这家端点
 * 没有 Files 面（404）或者钥匙不对（401），而这两件事的处置完全不同。
 */
export type FileUpload =
  | { readonly ok: true; readonly fileId: string }
  | { readonly ok: false; readonly status: number | undefined; readonly message: string };

/**
 * 传一份字节，交回 `file_id`。
 *
 * `POST {baseUrl}/files`，`multipart/form-data` 里两格：`purpose=user_data`（OpenAI 那一面要这一格，
 * 缺了回 400）与 `file`（文件名、类型、字节）。旧版同一处（`reference/agents` 的
 * `modules/asset/upload.ts`：同一条路、同两格），这里不另造一套。
 *
 * `options.providerSessionId`：这一段上下文在服务方那一侧的那一串。端点声明了
 * `providerSessionHeader` 时必须交进来 —— 出厂 `opencode-go` 不带那个头就回 `400 MissingSessionID`
 * （出厂清单里那个端点的 `providerSessionHeader` 那一格（`factory/opencode-go.ts`））。
 */
export async function uploadFile(
  endpoint: ConfigEndpoint,
  file: { readonly bytes: Uint8Array; readonly mime: string; readonly name: string },
  /**
   * `fetch` 是出网那一格（`app.fetch`）：这一处不取全局的那个，出网只有一处来源。
   * `providerSessionId` 见下。
   */
  options: { readonly fetch: Fetch; readonly providerSessionId?: string },
): Promise<FileUpload> {
  const url = `${endpoint.baseUrl}/files`;
  const form = new FormData();
  form.set("purpose", "user_data");
  // `Blob` 收的是 `Uint8Array`，但它要一份自己的：直接把素材域那份交出去，调用方手里那一片
  // 之后被改（或它的 buffer 被复用）就会改到已经在路上的请求体
  form.set("file", new Blob([new Uint8Array(file.bytes)], { type: file.mime }), file.name);

  // 头与聊天那几条路同一份（`models/wireHeaders.ts` 的 `wireHeadersOf`）：端点上手写的几格与
  // 会话标识那一条都在里面。这一趟自己拼一份的话，出厂那种不带会话头就回 400 的端点一旦开了
  // `capabilities.filesApi`，上传这一趟必然 400，而聊天那一侧一切正常
  const headers = wireHeadersOf({
    apiKey: endpoint.apiKey,
    headers: endpoint.headers,
    ...(endpoint.providerSessionHeader === undefined
      ? {}
      : { providerSessionHeader: endpoint.providerSessionHeader }),
    ...(options.providerSessionId === undefined
      ? {}
      : { providerSessionId: options.providerSessionId }),
  });
  // 这一趟的正文是 `multipart/form-data`：边界串由 `fetch` 读到 `FormData` 之后自己拼。带着拼头
  // 里那一格 `content-type: application/json` 上去，端点会把这段字节当成一份 JSON 读；用户在端点上
  // 手写的 `content-type` 同样摘掉 —— 自己给一个不带 boundary 的类型，这一趟也读不出来
  delete headers["content-type"];

  let response: Response;
  try {
    response = await options.fetch(url, { method: "POST", headers, body: form });
  } catch (cause) {
    return {
      ok: false,
      status: undefined,
      message: `传不进「${url}」：连不上端点（${describe(cause)}）`,
    };
  }
  if (!response.ok) {
    // 错误信封与 `GenerateImageTool` 那一处同一份读法：状态码带上，再把端点自己的话截一段
    const said = await response.text().catch(() => "");
    const detail = said.trim() === "" ? "" : `：${clip(said)}`;
    return {
      ok: false,
      status: response.status,
      message: `传不进「${url}」：端点回了 HTTP ${response.status} ${response.statusText}${detail}`,
    };
  }

  const text = await response.text();
  const found = FILE_ID.exec(text);
  if (found === null) {
    return {
      ok: false,
      status: response.status,
      message: `读不出「${url}」回话里的 file id：它回的是「${clip(text)}」`,
    };
  }
  return { ok: true, fileId: found[1] as string };
}

/** 端点回的那一段话截一段进句子：整段可能是一页 HTML，日志里看它没有用 */
function clip(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length <= 300 ? oneLine : `${oneLine.slice(0, 300)}…`;
}
