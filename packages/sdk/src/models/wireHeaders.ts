/**
 * 出网那几个请求头的拼法：自称、鉴权、会话标识那一条、用户写在端点上的那几格。
 *
 * 这几件事只有一份实现，因为发出去的每条请求都要这几格，而它们该按什么次序叠在一处是同一个答案
 * （旧版 `reference/agents/packages/sdk/src/runtime/createModel.ts:134-145` 的 `headersOf`，`:160-167`
 * 的 `providerSessionHeaderOf`，自称那一格在 `shared/clientInfo.ts:13-17`）。三个请求面
 * （`EndpointModel.wireHeaders`）、一问一答的那几条路（`builtin/GenerateImageTool.ts` 的
 * `images/generations`）与素材上传（`asset/filesApi.ts`）都走这里 —— 各写一份的话，用户在手写端点上
 * 配的头、端点声明要的那条会话标识、以及那个自称，会在其中一条路上静默缺席，而配置里写得明明白白。
 */
import { CLIENT_USER_AGENT } from "../app/version.js";

/** 拼头要的那几格：一把钥匙，加上端点与这一次请求各自带来的那几项 */
export interface WireHeaderOptions {
  /** 端点上的钥匙；`authorization` 那一条由这里拼（sent 值以 `headers` 里同名为准） */
  readonly apiKey: string;
  /**
   * 用户写在 `endpoints[].headers` 里的那几格。盖在最上面（旧版 `createModel.ts:135-145` 的最后
   * 一行）：同名的键以这里为准，包括 `authorization` —— 那是用户显式设的值。
   */
  readonly headers?: Readonly<Record<string, string>>;
  /** 端点声明「这一段上下文的标识放进哪个头」；没写就一个字节都不多带 */
  readonly providerSessionHeader?: string;
  /** 那个头里填的值。没有会话的那几条路不给，这时那一条不出现（旧版 `createModel.ts:160-167`） */
  readonly providerSessionId?: string;
}

/**
 * 算一份头。次序就是覆盖次序：同名时后写的赢，所以用户那几格排在最后。
 *
 * `content-type` 在这一份默认里（聊天与一问一答那几条路的正文都是 JSON）：正文不是 JSON 的那一趟
 * （素材上传是 `multipart/form-data`）拼完把那一格摘掉，边界串由 `fetch` 自己拼。
 *
 * 这里会出什么错：端点声明了头名而不带那一条时，认这个头的服务方直接回 400
 * （出厂 `opencode-go` 就是这一种，`config/opencode-go.ts:60-71` 写着 `400 MissingSessionID`），
 * 而本仓这一侧看不出任何异常。
 */
export function wireHeadersOf(options: WireHeaderOptions): Record<string, string> {
  const headers: Record<string, string> = {
    // 自称：旧版每条出网请求都带这一格（`createModel.ts:137` 的 `CLIENT_USER_AGENT`）
    "user-agent": CLIENT_USER_AGENT,
    "content-type": "application/json",
    authorization: `Bearer ${options.apiKey}`,
  };
  if (options.providerSessionHeader !== undefined && options.providerSessionId !== undefined) {
    headers[options.providerSessionHeader] = options.providerSessionId;
  }
  return { ...headers, ...(options.headers ?? {}) };
}
