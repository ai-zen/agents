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
 * 这里折算五处：`user_message` 与 `agent_message` 的正文摆法（本机素材块在那里折成 ACP 的
 * `ImageContent`，字节按素材 id 现取，见 `acpContentOf`）、整消息上那几格工具调用（折成 ACP 的
 * `tool_call_update`，那一份在 `tools.ts`）、`state_update` 上的两格（那一档 ACP 没有对应物的状态
 * `pending` → `_pending`，与 `error`：我们发的是 `{ code: <字符串>, message }`，而 ACP 的
 * `ErrorStopReason.error` 要的是 `code` 为整数的 JSON-RPC error，这两格在 `acpStateUpdateOf` 里）、
 * 以及 `_notice` / `_session` 那两片带下划线前缀的（折成 ACP 的 `notice` 与 `session_info_update`，
 * 那一份在 `notices.ts`）。其余原样：`agent_message_chunk` / `agent_thought_chunk` 本来就是 ACP 的名字与形状，`_` 前缀
 * 的那几个是 ACP 给实现自留的扩展位。
 */
import type { AgentNS } from "@ai-zen/agents-core";

import { rpcErrorOf, type RpcErrorObject } from "./failures.js";
import {
  acpStandardUpdatesOf,
  type AcpNoticeUpdate,
  type AcpSessionInfoUpdate,
} from "./notices.js";
import { acpToolCallUpdatesOf, type AcpToolCallUpdate } from "./tools.js";

/**
 * ACP 正文里的一块：文字，或者一张图。
 *
 * 图那一支就是 ACP 的 `ImageContent`（`{ type: "image", data, mimeType }`）：`data` 是 base64 字节，
 * `mimeType` 是那份字节的类型。两个都是从宿主的素材域现取的（见 {@link acpBlockOf}）—— 这条流里
 * 本来只有素材 id，发一个只带 `assetId` 的 `type: "image"` 出去，它既不是合法的 `ImageContent`、
 * 又落不进 ACP 那个 catch-all（那一支把 `type: "image"` 排掉了）：严格校验的一侧丢块，校验整帧的
 * 那一侧丢帧。
 *
 * `_meta.assetId` 留的是这一段本来那一格：客户端手里拿到字节之后还认得出这是哪一份素材，重启一次
 * 之后再问 `asset.get` 也还是它。
 */
export type AcpContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string; _meta: { assetId: string } };

/**
 * 按素材 id 取一份字节：`asset/upload.ts` 的 `assetBytesOf` 交给这一层的口子。
 *
 * 为什么是注入而不是在这里查：这一层只做折算，手上没有那一份服务（它们在 `agent.ts` 那一侧）。
 * 交回 `undefined` 说的是「这一份取不到」—— 素材已经被删、或者这一条查询没成，两件在折算里
 * 同一个去处：退回一句文字占位。
 */
export type AssetBytesOf = (
  assetId: string,
) => Promise<{ readonly mime: string; readonly base64: string } | undefined>;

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
 * 为什么是 async：正文里的本机素材块要先把字节取回来（`bytesOf`）—— 帧的先后因此靠调用方那一条
 * 串行的链保住（`agent.ts` 的 `forward`），不靠这一层。
 *
 * 为什么不在这里抛：这一层站在宿主推帧的那条回调上（`agent.ts` 的 `forward`），抛出去只能落在
 * stderr，对端一个字节都收不到 —— 而坏帧原样转出去至少让读的人看见这一帧坏在哪一格。没有 id 的
 * 消息同样折不成 ACP 那一条：`messageId` 是那里唯一必填的格，编一个出来就是替客户端把一条消息
 * 认成另一条。
 */
export async function acpMessageUpdateOf(
  update: unknown,
  bytesOf: AssetBytesOf,
): Promise<AcpMessageUpdate | undefined> {
  if (typeof update !== "object" || update === null) return undefined;
  const record = update as Record<string, unknown>;
  const kind = record["sessionUpdate"];
  if (kind !== "user_message" && kind !== "agent_message") return undefined;
  const message = record["message"];
  if (typeof message !== "object" || message === null) return undefined;
  const id = (message as { id?: unknown }).id;
  if (typeof id !== "string" || id === "") return undefined;
  return {
    sessionUpdate: kind,
    messageId: id,
    content: await acpContentOf(message as AgentNS.Message, bytesOf),
  };
}

/**
 * 状态那一片折过 ACP 之后的样子：`state` 那一格换过名字、`error` 那一格换成 JSON-RPC error，
 * 别的格（`stopReason` 与不在这里读的那些）原样带着。
 */
export interface AcpStateUpdate {
  readonly sessionUpdate: "state_update";
  readonly state: string;
  /** 折过的那一格：`code` 是协议那几个整数，我们原来那个字符串码在 `data.code` */
  readonly error?: RpcErrorObject;
}

/**
 * 这一条更新要不要折：两格各看各的 —— `state` 那一格（ACP 没有对应物的那一档换名字），
 * `error` 那一格（我们发的是 `{ code: <字符串>, message }`，ACP 的 `ErrorStopReason.error` 是
 * JSON-RPC error，`code` 要整数）。两格都不必折的交回 `undefined`，由调用方原样转出去。
 *
 * 状态那一格：本仓的状态三档是内核那三格（`TRD.md` §11：在跑 / 还有输入没被取走 / 闲），而 ACP 的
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
 * error 那一格：我们那五个 `AgentErrorCode` 与 `"internal"` 没有一个是整数，`state: "idle"` ＋
 * `stopReason: "error"` 的那一帧于是读不成 ACP 的 `ErrorStopReason` —— 对端连「这一回合结束了」都
 * 看不见。折法在 `failures.ts` 的 `rpcErrorOf`：整数码走它那张分类表，我们的字符串码留在
 * `data.code`。`stopReason` 那一格不折：我们发得出去的那六个值与 ACP 的六个同名同义，本来就过得了线。
 *
 * 何时光折：`state` 折了或者 `error` 折了，才交回折过的那一片；两格都能原样过线的交回 `undefined`，
 * 那一帧不添格子、不动字。`error` 的形状不对（不是对象、两格不是字符串）时那一格原样带着：说得出
 * 它坏在哪一格的是读的人，就地编一个码出来反而把原样盖住了。
 */
export function acpStateUpdateOf(update: unknown): AcpStateUpdate | undefined {
  if (typeof update !== "object" || update === null) return undefined;
  const record = update as Record<string, unknown>;
  if (record["sessionUpdate"] !== "state_update") return undefined;
  const folded: Record<string, unknown> = { ...record, sessionUpdate: "state_update" };
  let changed = false;
  if (record["state"] === "pending") {
    folded["state"] = "_pending";
    changed = true;
  }
  const error = rpcErrorIn(record["error"]);
  if (error !== undefined) {
    folded["error"] = error;
    changed = true;
  }
  return changed ? (folded as unknown as AcpStateUpdate) : undefined;
}

/**
 * `state_update.error` 那一格折出来的样子：宿主那一片 `{ code, message }` → 线上那个 JSON-RPC
 * error。认不出的形状（不是对象、那两格不是字符串）交回 `undefined`，调用方据此让那一格原样过线。
 */
function rpcErrorIn(error: unknown): RpcErrorObject | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const record = error as Record<string, unknown>;
  const code = record["code"];
  const message = record["message"];
  if (typeof code !== "string" || typeof message !== "string") return undefined;
  return rpcErrorOf(code, message);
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
export async function acpContentOf(
  message: AgentNS.Message,
  bytesOf: AssetBytesOf,
): Promise<AcpContentBlock[]> {
  const content = (message as { content?: unknown }).content;
  if (content === undefined) return [];
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (!Array.isArray(content)) return [];
  const blocks: AcpContentBlock[] = [];
  // 逐段串行，不并行：`ImageContent` 在正文里的位置就是这个数组的下标
  for (const section of content) blocks.push(await acpBlockOf(section, bytesOf));
  return blocks;
}

/**
 * 正文里的一段折成一块，三态：
 * - 文字：原样；
 * - 本机素材图（`type === "image"`）：字节按素材 id 现取，折成 ACP 的 `ImageContent`
 *   （见 {@link imageBlockOf}）；取不到字节就退回一句文字占位；
 * - 其余（`image_url` / `file` 那类**出网**形状，以及任何不认得的段）：换成一段说得清的文本。
 *
 * 后两态为什么不抛：这些段属于「不该出现在历史里」的东西 —— 出网那一份由 `asset/transport.ts`
 * 每次请求现造，落地那一刻就扔，从不写回历史。真出现了（旧库、别的写入方），读的人该看见「这里
 * 本来有一份内容、它是哪一类」，而不是让整条更新流抛错：订阅里的异常会被内核按 `observer-failed`
 * 吞掉，线上一点痕迹都不留，那张图于是在两个地方同时消失。
 *
 * 段本身不是对象（库那一行是 JSON，什么形状都可能读出来）时也落在这两态上：这一层跑在连接的通知
 * 回调栈上，在 `record.type` 上抛出去只落 stderr，对端一个字节都收不到。
 */
async function acpBlockOf(
  section: AgentNS.MessageContentSection,
  bytesOf: AssetBytesOf,
): Promise<AcpContentBlock> {
  if (typeof section !== "object" || section === null) {
    return { type: "text", text: unsendableNote(kindOfSection(section)) };
  }
  const record = section as { type?: unknown };
  switch (record.type) {
    case "text": {
      // 文字那一格不是字符串时也折得出块：ACP 的 `TextContent` 里 `text` 是必填的，交一个没有文字的
      // 文字块出去，严格校验的对端丢的还是这一块
      const text = (section as { text?: unknown }).text;
      return typeof text === "string"
        ? { type: "text", text }
        : { type: "text", text: noteOf("一块「text」，它没带文字") };
    }
    case "image":
      return imageBlockOf(section, bytesOf);
    default:
      // 出网形状（`image_url` / `file`）与不认得的段都落在这里
      return { type: "text", text: unsendableNote(kindOfSection(section)) };
  }
}

/**
 * 本机素材块折成一张图：字节与类型都从 `bytesOf`（宿主的 `asset.get`）现取。
 *
 * 为什么 `mimeType` 用取回来那一格、而不是段上那一格：段上的 `mimeType` 是产出那一刻写在历史里
 * 的一个提示，素材域里存的那一行才是这份字节是什么；两者不一样时，发出去的 `ImageContent` 得配得上
 * `data` 里那些字节。
 *
 * 取不到字节（`bytesOf` 交回 `undefined`，即素材已删或查询没成）就退回一句占位，而不是抛、也不是
 * 编一份字节：这一帧里别的块还是好的，对端该看到的就是「这里本来有一张图、它是哪一份、字节取不到」。
 * 段上没有可用的 `assetId` 时也一样 —— 那是这一段自带的事实，比编一个 id 出来有用。
 */
async function imageBlockOf(section: unknown, bytesOf: AssetBytesOf): Promise<AcpContentBlock> {
  const record = section as Record<string, unknown>;
  const assetId = record["assetId"];
  if (typeof assetId !== "string" || assetId === "") {
    return { type: "text", text: assetNoteOf(record, "这一段上也没有可用的素材 id") };
  }
  const bytes = await bytesOf(assetId);
  if (bytes === undefined) {
    return {
      type: "text",
      text: assetNoteOf(record, "它的字节取不到（素材删了，或者这一条查询没成）"),
    };
  }
  return { type: "image", data: bytes.base64, mimeType: bytes.mime, _meta: { assetId } };
}

/**
 * 字节取不到时那一句占位：说得清这是哪一份素材（段上带着的名字与类型一并说上）、为什么没跟过去。
 *
 * `label` / `mimeType` 那一格不给就不提：抄一个默认值等于替读的人猜这份字节是什么、叫什么。
 */
function assetNoteOf(section: Record<string, unknown>, why: string): string {
  const facts: string[] = [];
  const assetId = section["assetId"];
  if (typeof assetId === "string" && assetId !== "") facts.push(`素材 id「${assetId}」`);
  const label = section["label"];
  if (typeof label === "string" && label !== "") facts.push(`名字「${label}」`);
  const mimeType = section["mimeType"];
  if (typeof mimeType === "string" && mimeType !== "") facts.push(`类型 ${mimeType}`);
  const what = facts.length === 0 ? "一张本机素材图" : `一张本机素材图（${facts.join("、")}）`;
  return noteOf(`${what}，${why}。ACP 的图片块要的是字节，不是素材 id`);
}

/**
 * 折不成 ACP 块的那一段交回的那句话：说得清「这一段带不了」+ 为什么，读的人据此去查那份内容。
 *
 * 出网形状与形状不对的段那几句里不带素材 id、更不带字节：真有素材可指的那一段走的是
 * `assetNoteOf`。
 */
function noteOf(why: string): string {
  return `这一份内容这条流带不了：${why}`;
}

/** 出网形状与不认得的段：说清它是哪一类块，读的人据此去查那份内容 */
function unsendableNote(kind: string): string {
  return noteOf(
    `一块「${kind}」。它只该出现在出网那一刻的请求体里，历史与流里只有文字块与本机素材块` +
      `（要字节就按素材 id 去取）`,
  );
}

/**
 * 原样过线的那一片：`_` 前缀的那几个扩展位（`_session` 照旧整份发，我们自己的客户端读它；
 * `notice` / `session_info_update` 是另外加上去的，不替它）。
 */
export interface AcpRawUpdate {
  readonly sessionUpdate: string;
}

/**
 * 一帧折得出来的那几片更新：消息、工具调用、状态、加上 D7 那两片标准变体（都在这一处交出来）。
 */
export type AcpUpdate =
  | AcpMessageUpdate
  | AcpStateUpdate
  | AcpToolCallUpdate
  | AcpNoticeUpdate
  | AcpSessionInfoUpdate
  | AcpRawUpdate;

/**
 * 一帧里的那一条更新折出来是几片。**两档「什么都没有」要分得开**：
 * - `undefined` —— 这一帧不折，调用方把那一帧原样转出去（认不得的变体、坏帧）；
 * - `[]` —— 折过了，而这一片不发（今天只有一种：`notice` 那句是空串，发不出一份合法的 notice）。
 *
 * 次序是定的：**源在前、投影在后**。一帧说的是「这条消息（或这一行）现在长这样」，跟着的那几片是
 * 它身上某几格的投影 —— 消息与工具调用那几片是一个例子（`tool_calls` / `tool_call_id` 那两格），
 * `_session` 整行与 `session_info_update` 是另一个（`name` / `updatedAt` 那两格）。先有源再有投影，
 * 对端先拿到那条消息或那一行，再把卡片挂到它下面。工具调用之间就按 `tool_calls` 那个数组的次序。
 *
 * 状态那一片只在两样都没折出来时看：`state_update` 那一帧上没有消息，两者不会撞。
 */
export async function acpFrameUpdatesOf(
  update: unknown,
  bytesOf: AssetBytesOf,
): Promise<AcpUpdate[] | undefined> {
  const message = await acpMessageUpdateOf(update, bytesOf);
  // 工具结果那段正文走同一条折算（`acpContentOf`）：图在那里折成真正的 `ImageContent`
  const calls = await acpToolCallUpdatesOf(update, (one) => acpContentOf(one, bytesOf));
  if (message !== undefined || calls.length > 0) {
    return [...(message === undefined ? [] : [message]), ...calls];
  }
  const state = acpStateUpdateOf(update);
  if (state !== undefined) return [state];
  return acpStandardUpdatesOf(update);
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
