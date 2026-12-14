/**
 * ACP 方言：宿主那一帧上的载荷是内核原样，ACP 这一侧要的是另一种摆法，换算就在这一处。
 *
 * 为什么得有这一层：宿主管线上发的 `session.update` 载荷是内核那一条**整消息**
 *（`AgentNS.Message`，见 `sdk/src/session/updates.ts` 的 `user_message` / `agent_message` 两条
 * 变体），而 ACP 的 `user_message` / `agent_message` 是 upsert：一条消息按 `messageId` 认，
 * 正文摆成 `content: ContentBlock[]` 交出去。两边都叫「消息」，格却不一样 —— 把内核那一份原样
 * 转到 ACP 上，真客户端（Zed 那类）手里没有 `content` 这一格，一条都画不出来。
 *
 * 为什么不反过来：内核那一份是这一仓的事实来源，宿主内部（历史、排队区、子代理、改判）读的都是
 * 它；按 ACP 的形状再攒一份，那几格（`status` / `tool_calls` / `usage` / `source`…）就得有第二个
 * 地方补回来。所以换算是出口处的一次单向折算：内核原样进，ACP 方言出。
 *
 * 这里只折算两处：`user_message` 与 `agent_message` 的正文摆法，以及 `state_update` 里那一档 ACP
 * 没有对应物的状态（`pending` → `_pending`，见 `acpStateUpdateOf`）。其余一律原样：`agent_message_chunk`
 * / `agent_thought_chunk` 本来就是 ACP 的名字与形状，`_` 前缀的那几个是 ACP 给实现自留的扩展位。
 */
import type { AgentNS } from "@ai-zen/agents-core";

/**
 * ACP 正文里的一块：文字，或者一份本机素材图的引用。
 *
 * 图那一格与 ACP 的 `ImageContent`（`{ type: "image", data, mimeType }`）差一格：这里给的是
 * `assetId`，一个字节都不带。客户端拿到 id 自己去取字节 —— 这条产品线本来就有按 id 取素材的那条路，
 * 把 base64 塞进更新流等于每条消息带一份字节、每个订阅者各收一遍。这是这一份方言的既有取法，
 * 不是这里新定的。
 */
export type AcpContentBlock =
  { type: "text"; text: string } | { type: "image"; assetId: string; mimeType?: string };

/**
 * 一条消息在 ACP 上的那一片 upsert。
 *
 * `messageId` 那一格是 ACP 这两个变体里唯一必填的：客户端靠它把这一片对到手上已有的某一条消息上、
 * 把正文整份换掉。其余几格（状态、工具调用、用量）ACP 的这两个变体里没有位置，于是不在这里 ——
 * 它们在宿主内部那一份整消息上照旧是齐全的。
 */
export interface AcpMessageUpdate {
  readonly sessionUpdate: "user_message" | "agent_message";
  readonly messageId: string;
  readonly content: AcpContentBlock[];
}

/**
 * 这一条更新要不要折成 ACP 方言：是那两条消息变体、并且载荷真的是一条带 id 的消息，就交回折好的
 * 那一片；其余一律 `undefined`，由调用方原样转出去。
 *
 * 为什么不在这里抛：这一层站在连接的通知回调栈上（`agent.ts` 的 `forward`），抛出去只能落在
 * stderr，对端一个字节都收不到 —— 而坏帧原样转出去至少让读的人看见这一帧坏在哪一格。没有 id 的
 * 消息同样折不成 ACP 那一条：`messageId` 是那里唯一必填的格，编一个出来就是替客户端把一条消息
 * 认成另一条。
 */
export function acpMessageUpdateOf(update: unknown): AcpMessageUpdate | undefined {
  if (typeof update !== "object" || update === null) return undefined;
  const record = update as Record<string, unknown>;
  const kind = record["sessionUpdate"];
  if (kind !== "user_message" && kind !== "agent_message") return undefined;
  const message = record["message"];
  if (typeof message !== "object" || message === null) return undefined;
  const id = (message as { id?: unknown }).id;
  if (typeof id !== "string" || id === "") return undefined;
  return { sessionUpdate: kind, messageId: id, content: acpContentOf(message as AgentNS.Message) };
}

/**
 * 状态那一片折过 ACP 之后的样子：外层那几格（`stopReason` / `error`）原样带着，只换 `state` 那一格。
 */
export interface AcpStateUpdate {
  readonly sessionUpdate: "state_update";
  readonly state: string;
}

/**
 * 这一条更新要不要折状态那一格：只有本仓三档里 ACP 没有对应物的那一档才换名字。
 *
 * 本仓的状态三档是内核那三格（`TRD.md` §11：在跑 / 还有输入没被取走 / 闲），而 ACP 的
 * `state_update` 只定义了 `running` / `idle` / `requires_action` / `unknown` 四档。两个对得上：
 * `running` 就是「在跑」、`idle` 就是「闲」；`pending` 对不上 —— 没有一批在跑（所以不是 `running`），
 * 可活也没干完、还压着几句（所以也不是 `idle`）。
 *
 * 对不上的那一档不往那两格里塞，也不裸着 `pending` 发出去：ACP 把不带下划线前缀的未知值留给**将来
 * 的 ACP 变体**（协议原文：`Values beginning with _ are reserved for implementation-specific
 * extensions. Unknown values that do not begin with _ are reserved for future ACP variants`），
 * 裸发一个 `pending` 就占了它将来的位子。于是按它给实现自留的那一档交：`_pending`。对端按自己
 * 不认识的 `_` 值处理它，而不是当成一帧坏数据。
 *
 * 其余一律 `undefined`（不折，原样转出去）：能原样过线的就不动它。
 */
export function acpStateUpdateOf(update: unknown): AcpStateUpdate | undefined {
  if (typeof update !== "object" || update === null) return undefined;
  const record = update as Record<string, unknown>;
  if (record["sessionUpdate"] !== "state_update") return undefined;
  if (record["state"] !== "pending") return undefined;
  return { ...record, sessionUpdate: "state_update", state: "_pending" };
}

/**
 * 一整条消息的正文折成 ACP 的正文块，三种形状各有一条：
 * - 一句话：一段文字块；
 * - 段数组：逐段折（见 {@link acpBlockOf}）；
 * - 没有正文（`undefined`，占位那一刻的回话就是）：空数组 —— ACP 那一侧「空」就是没有块，
 *   而不是一段空文字（那会在界面上多出一行空的）。
 *
 * 这里会出什么错：把一句话当段数组遍历（正文一个字都发不出去）、或者把 `undefined` 当成段数组
 * （这一片整个折不出来）。第四种形状（数字、对象这类在库里不该有的东西）按「没有正文」交回空数组：
 * 认不出正文的那一份里，这一片至少还能把消息本身对上去。
 */
export function acpContentOf(message: AgentNS.Message): AcpContentBlock[] {
  const content = (message as { content?: unknown }).content;
  if (content === undefined) return [];
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (!Array.isArray(content)) return [];
  const blocks: AcpContentBlock[] = [];
  for (const section of content) blocks.push(acpBlockOf(section));
  return blocks;
}

/**
 * 正文里的一段折成一块，三态：
 * - 文字：原样；
 * - 本机素材图（`type === "image"`，带 `assetId`）：原样交回，`mimeType` 有就给 —— 线上仍只带 id；
 * - 其余（`image_url` / `file` 那类**出网**形状，以及任何不认得的段）：换成一段说得清的文本。
 *
 * 第三态为什么不抛：这些段属于「不该出现在历史里」的东西 —— 出网那一份由 `asset/transport.ts`
 * 每次请求现造，落地那一刻就扔，从不写回历史。真出现了（旧库、别的写入方），读的人该看见「这里
 * 本来有一份内容、它是哪一类」，而不是让整条更新流抛错：订阅里的异常会被内核按 `observer-failed`
 * 吞掉，线上一点痕迹都不留，那张图于是在两个地方同时消失。
 */
function acpBlockOf(section: AgentNS.MessageContentSection): AcpContentBlock {
  const record = section as { type?: unknown };
  switch (record.type) {
    case "text":
      return { type: "text", text: (section as AgentNS.TextContentSection).text };
    case "image": {
      // `mimeType` 那一格不给就是不给：抄一个默认值等于替客户端猜这份字节是什么
      const image = section as AgentNS.AssetImageSection;
      return image.mimeType === undefined
        ? { type: "image", assetId: image.assetId }
        : { type: "image", assetId: image.assetId, mimeType: image.mimeType };
    }
    default:
      // 出网形状（`image_url` / `file`）与不认得的段都落在这里
      return { type: "text", text: unsendableNote(kindOfSection(section)) };
  }
}

/**
 * 第三态交回的那句话：说得清「这一段带不了它」+ 它是哪一类块，读的人据此去查那份内容。
 * 话里不带 `assetId`、更不带字节：真有素材可指的那一段走的是上面第二条路。
 */
function unsendableNote(kind: string): string {
  return (
    `这一份内容这条流带不了：一块「${kind}」。它只该出现在出网那一刻的请求体里，` +
    `历史与流里只有文字块与本机素材块（要字节就按素材 id 去取）`
  );
}

/**
 * 这一段是哪一类块（只给上面那句说明文字用）。
 * 库里那一行是 JSON：形状不对的那一段也要说得出口，而不是在 `in` 或读属性上抛掉整条更新。
 */
function kindOfSection(section: AgentNS.MessageContentSection): string {
  if (typeof section !== "object" || section === null) return "不是块的什么";
  const record = section as { type?: unknown };
  if (!("type" in record)) return "不认得的块";
  return typeof record.type === "string" ? record.type : "不认得的块";
}
