/**
 * ACP 那一侧的失败：码是协议的那几个数，句子仍是我们的成品句。
 *
 * 句子不复用 SDK 的静态构造器拼：它们会把自己的英文前缀（`Invalid params: `）接在 message 前面，
 * 客户端上屏就成了两层话 —— 而这里放上去的句子是从宿主那一路带上来的，本来就能直接上屏。
 */
import { RequestError } from "@agentclientprotocol/sdk/experimental/v2";

const INVALID_PARAMS = -32602;
const RESOURCE_NOT_FOUND = -32002;
const INTERNAL_ERROR = -32603;

/**
 * 分类到码：与 SDK `RequestError` 的静态构造器用的是同一批数（-32602 入参不成立、
 * -32002 那一格资源不在、-32601 没有这个方法、-32800 被取消、-32000 要认证、-32603 内部）。
 * 别的分类（含没有分类的）一律按内部错误。
 * 这里会出什么错：全都答 -32603，对端于是把「这一段会话不在了」当成宿主自己炸了，
 * 既不重开会话，也不告诉用户该做什么。
 *
 * ACP 没有「此刻改不了」这一档：busy 折成「这一次请求不成立」是这里能给的最近的那个意思，
 * 等这一段停下来再发一次就成立。折成内部错误会让对端报一个不存在的宿主 bug。
 */
const CODE_OF_CATEGORY: Readonly<Record<string, number>> = {
  "invalid-params": INVALID_PARAMS,
  "not-found": RESOURCE_NOT_FOUND,
  unsupported: -32601,
  cancelled: -32800,
  auth: -32000,
  busy: INVALID_PARAMS,
  internal: INTERNAL_ERROR,
};

/** 入参不成立：这一段请求本身不成立，换个说法再发一次还是同一个答案 */
export function invalidParams(message: string): RequestError {
  return new RequestError(INVALID_PARAMS, message);
}

/**
 * 宿主那一路来的失败过线：分类挑码，句子原样放上去。
 * `-32002` 那一条带上 `data.sessionId`：对端要靠它知道是哪一段会话不在了。
 */
export function failureOfCategory(
  category: string | undefined,
  message: string,
  sessionId: string | undefined,
): RequestError {
  const code =
    category === undefined ? INTERNAL_ERROR : (CODE_OF_CATEGORY[category] ?? INTERNAL_ERROR);
  const data = code === RESOURCE_NOT_FOUND && sessionId !== undefined ? { sessionId } : undefined;
  return new RequestError(code, message, data);
}
