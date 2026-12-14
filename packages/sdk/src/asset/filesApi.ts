/**
 * Files API：把一份素材传到端点，换一个 `file_id` 回来。
 *
 * 为什么要有这一支：图片段出网有两种形状 —— 内联的 base64（谁都收，字节随每条请求重发一遍）与
 * `file_id`（先上传一次，之后每条请求只带一个 id）。后者省请求体，有的服务方也更快，但它只在
 * 「这台端点认 Files API」时成立。
 *
 * 谁来决定传不传：配置里那一格 `endpoint.capabilities.filesApi`。这里只做「传」，不判要不要传 ——
 * 判据留在配置域（`ConfigEndpoint`），调用点留在唤醒那一处（`Sessions.bootstrap`）。
 *
 * 失败不抛：出网那条路在没有 `file_id` 时退回 base64（`ChatCompletionsModel.wireImage`），所以
 * 一次上传失败只意味着这一轮省不下来，不该让别的事情跟着坏。打一行日志，那一份下一次唤醒再试。
 */
import type { ConfigEndpoint } from "../config/Config.js";
import type { Fetch } from "../app/ports.js";
import { wireHeadersOf } from "../models/wireHeaders.js";

/** 端点回的那一格：OpenAI 兼容的 Files 面回 `{ id, object, ... }` */
const FILE_ID = /"id"\s*:\s*"([^"]+)"/;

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
): Promise<string> {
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

  const response = await options.fetch(`${endpoint.baseUrl}/files`, {
    method: "POST",
    headers,
    body: form,
  });
  if (!response.ok) {
    // 句子带上状态与端点：上传失败最可能的原因是这家端点没有 Files 面（404）或者钥匙不对（401），
    // 而这两件事的处置完全不同
    throw new Error(
      `传不进「${endpoint.baseUrl}/files」：端点回了 ${response.status} ${response.statusText}`,
    );
  }

  const text = await response.text();
  const found = FILE_ID.exec(text);
  if (found === null) {
    throw new Error(
      `读不出「${endpoint.baseUrl}/files」回话里的 file id：它回的是「${text.slice(0, 200)}」`,
    );
  }
  return found[1] as string;
}
