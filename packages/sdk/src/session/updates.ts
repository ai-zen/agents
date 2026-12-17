/**
 * 会话更新流：一条 `session.update` 装下这一段会话上先后发生的每一种更新。
 * 变体的字段照 ACP v2 的 `session/update`，将来做适配时一一对上。
 */
import { z } from "zod";

import { AgentError, AgentNS, type Agent } from "@ai-zen/agents-core";

import { borrowedSchema } from "../link/Procedures.js";
import { formRequestSchema } from "../form/types.js";
import { noticeRowSchema } from "../notice/records.js";
import type { InboxEntry } from "../store/Store.js";
import type { RowCells } from "../app/Rows.js";
import type { Log } from "../app/ports.js";

import { sessionViewSchema, sessionViewOf } from "./records.js";
import type { Session } from "./Session.js";

/**
 * 这一轮为什么停下；取值照 ACP。
 * `cancelled` 来自被中止的那一轮：它在消息上留下的唯一事实是 `status === abort`，
 * 而不是 `finish_reason`（内核的 `FinishReason` 里根本没有这一格，见 `stopReasonOf`）。
 */
export const stopReasonSchema = z.enum([
  "end_turn",
  "max_tokens",
  "max_turn_requests",
  "refusal",
  "cancelled",
  "error",
]);

/** 一段文字：流式那两路（正文与推理）的片段都只有文字这一格 */
export const textBlockSchema = z.object({ type: z.literal("text"), text: z.string() });

/**
 * 一段正文（一句话，或者一组文字与素材引用混排的段）：与内核 `AgentNS.MessageContent` 同形。
 *
 * 为什么不归一成「只有段落数组」：内核那一格本来就是 `string | 段数组`，而这一段话要原样交回去
 * 回填输入框（`session.rewind`）、原样给人做预览（排队条目）。归一一次，那两处拿到的都不是用户当初
 * 发的那一份，而它们都不需要这次变换。
 *
 * 线上一共三处读它：`session.push` 的入参、`session.rewind` 的出参、排队条目的 `content`。三处一份
 * 判据，`assetId` 那一类本机键第一次增删时不必改三遍。
 */
export const messageContentSchema = z.union([
  z.string(),
  z.array(borrowedSchema<AgentNS.MessageContentSection>()),
]);

/** 失败那一片的两格：码给分支用，句子给人读 */
const errorSchema = z.object({ code: z.string(), message: z.string() });

type SessionError = z.infer<typeof errorSchema>;

/**
 * 排队区里的一条：与 `session.inbox` 出参逐格同形。
 *
 * 为什么要共用一份：客户端手上那张排队区有两个来源 —— 打开那一次读 `session.inbox`，之后按
 * `_inbox` 那一片整份换掉。两处各写一份形状，差一格就得让客户端为「刚打开」与「刚变了」写两份
 * 读法，差一个名字则是把同一件事说成两件。
 *
 * 正文与来源都按内核原样过线：`content` 是投递那一刻的正文，`source` 是内核那三态对象
 * （`{ kind: "user" }` / `{ kind: "agent", label }` / `{ kind: "system", label }`）。上一版把来源
 * 压成三个词（`user` / `session` / `background`），读的人只能按词猜标签 —— 而旧客户端读的正是
 * `entry.source.label`（`reference/cli/src/server-client/mirror.ts:235-247`），压成词之后它只剩下兜底那
 * 一支。压一次就是替客户端把「谁说的」丢掉一格，而标签本来就是内核给的。
 *
 * 预览（旧版那个 120 字截断）不在这里做：宿主的活只是「正文在线上」，怎么截是客户端的事。
 */
export const inboxEntrySchema = z.object({
  /** 库里那一行的 id，也就是那条用户消息的 id：只是换个名字，不是新事实 */
  messageId: z.string(),
  /** 排队那一刻，epoch 毫秒（与 `session.inbox` 同一个数，不是内核那个 ISO 串） */
  createdAt: z.number(),
  priority: z.enum(["high", "low"]),
  /** 不给就是用户自己说的（内核那一格的缺省） */
  source: borrowedSchema<AgentNS.MessageSource>().optional(),
  /** 投递那一刻的正文原样：一句话，或者一组段 */
  content: messageContentSchema,
});

export type WireInboxEntry = z.infer<typeof inboxEntrySchema>;

/**
 * 库里那几行排队换成线上那一份：`session.inbox` 的实现读它，`_inbox` 那一片也读它，一处换算两个出口。
 *
 * 次序照库里那一份（`listBySession` 的入队次序）：那几句就是按这个次序被取走的，乱一下客户端与
 * 「下一条轮到谁」就对不上。
 *
 * 除了把 `id` 改名成 `messageId`，其余几格原样搬：这一处不做任何收窄 —— 来源是内核那三态对象，
 * 正文是投递那一刻的那一份。
 */
export function inboxEntriesOf(entries: readonly InboxEntry[]): WireInboxEntry[] {
  return entries.map((entry) => ({
    messageId: entry.id,
    createdAt: entry.createdAt,
    priority: entry.priority,
    source: entry.source,
    content: entry.content,
  }));
}

/**
 * 消息正文（内核那一格是 `MessageContent | undefined`）收窄成本机块数组。
 *
 * 三种形状各有各的读法，都按实际形状判，不猜：
 * - 一句话（字符串）就是一段文本；
 * - `undefined` 是「还没有正文」（占位那一刻的回话就是），交回空数组；
 * - 段数组里只有 `text` 与 `image` 两种是本机块。`image_url` 与文件块是**出网那一刻**的形状（由模型
 *   那一侧从素材块换出来），它们没有本机块的形状可交，这里不收进来 —— 收进来就得编一个 `assetId`。
 *
 * 这里会出什么错：把字符串当段数组遍历（正文一个字都发不出去），或者把 `undefined` 当空正文之外
 * 的什么东西（读历史、数素材两处都会在一条占位消息上抛错）。
 */
export function blocksOf(content: AgentNS.MessageContent | undefined): AgentNS.ContentBlock[] {
  if (content === undefined) return [];
  if (typeof content === "string") return [{ type: "text", text: content }];
  const blocks: AgentNS.ContentBlock[] = [];
  for (const section of content) {
    if (section.type === "text") blocks.push({ type: "text", text: section.text });
    else if (section.type === "image") blocks.push(section);
  }
  return blocks;
}

/**
 * 一片 `delta` 带来的文本。内核那一格里是 `unknown`（原件由模型那一侧给），这里只认它带着 `content`：
 * 内容可能是字符串，也可能是段数组，两样都收窄成文本。
 * 认不出来的片不发：线上的块这一笔只有文本块，而空文本块过去也只会被下一片盖掉。
 */
function textOfChunk(chunk: unknown): string | undefined {
  if (typeof chunk !== "object" || chunk === null) return undefined;
  if (!("content" in chunk)) return undefined;
  const content = chunk.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  let text = "";
  for (const section of content) {
    if (typeof section !== "object" || section === null) continue;
    if (!("type" in section) || section.type !== "text") continue;
    if (!("text" in section) || typeof section.text !== "string") continue;
    text += section.text;
  }
  return text === "" ? undefined : text;
}

/**
 * 一条更新：`sessionUpdate` 那一格是变体的标识。
 * 这里会出什么错：三个变体各发一条过程，客户端就按三张表分派；再加一个变体要再加一条订阅，
 * 而它们讲的本来是同一段会话上先后发生的事，先后顺序在三条流之间拼不回来。
 */
export const sessionUpdateSchema = z.discriminatedUnion("sessionUpdate", [
  /**
   * 用户说的那一句：新的一条 `role === "user"` 消息。
   *
   * 载荷是内核那一条整消息，不是「一个 id 加两态正文块」：那几格（`hidden` / `source` / `status`…）
   * 都是那条消息自己的事实，收窄一次就等于替客户端把它们丢掉，而丢掉的这几格客户端再也补不回来。
   */
  z.object({
    sessionUpdate: z.literal("user_message"),
    message: borrowedSchema<AgentNS.Message>(),
  }),
  /**
   * 正文那一路的追加式片段：只有「这一片带来了哪些字」。
   * 整条消息不走这里（走 `agent_message`）：片段只说增量，说不了工具调用、推理、用量那几格。
   */
  z.object({
    sessionUpdate: z.literal("agent_message_chunk"),
    messageId: z.string(),
    content: textBlockSchema,
  }),
  /**
   * 推理那一路的追加式片段（`delta.reasoning.text`），形状与 `agent_message_chunk` 同一份。
   * 名字照 ACP v2 的 `agent_thought_chunk`：那一条就是「模型的思考正在流出来」，与正文分开报 ——
   * 合成一路的话，客户端无法只显示正文而把思考折起来，也分不出「想完了开始说」。
   */
  z.object({
    sessionUpdate: z.literal("agent_thought_chunk"),
    messageId: z.string(),
    content: textBlockSchema,
  }),
  /**
   * 一条消息的**整条**：新增、变化、定稿、改判都走这一条（`role` 在消息自己身上）。
   *
   * 载荷就是内核那一条（`AgentNS.Message`）：`status` / `finish_reason` / `tool_calls` /
   * `tool_call_id` / `reasoning` / `usage` / `subAgentUsage` / `hidden` / `omit` / `source` / `error`
   * 全都在。旧客户端读的正是这一整条（工具调用那几行、阶段行、被中断那条的划线、token 用量），
   * 而一收窄就只能把那些格再想一个地方补回来 —— 那就是同一件事的第二份。
   */
  z.object({
    sessionUpdate: z.literal("agent_message"),
    message: borrowedSchema<AgentNS.Message>(),
  }),
  z.object({
    sessionUpdate: z.literal("state_update"),
    /**
     * 四档。前三档是这一段执行体自己的状态（内核 `AgentNS.AgentState` 那三格，只有一格换了名字：
     * 内核叫 `working`，线上叫 `running`，因为 ACP 那一侧就叫这个），第四档是**观察者与它之间
     * 那条路**的状态。
     *
     * `pending` 那一档是「还有输入没被取走」：内核把这件事叫 `pending`（`TRD.md` §11 的三格，旧版
     * 叫 `queued`），行上那一格（`sessionViewSchema` 的 `state`）用的也是它。流上这一档跟的是内核
     * `state` 那一格的取值，不是「排着几条」现折的 —— 订这一段的人拿到的是宿主那一句，与整张表
     * 那一侧同一个事实。
     *
     * `unknown` 出现在这一条连接再也看不到这一段的前台活动时：挂在这一段上的更新流收场了（宿主没了、
     * 这一段被删掉、流被对端打破），此后不会有下一片，先前那一格也不再能读成「此刻正在发生」。
     * 发它的是 ACP 入口（`packages/sdk/src/acp/agent.ts` 的 `streamEnded`），
     * 值本身来自 ACP 的 `UnknownStateUpdate` —— 本文件头那一句「变体的字段照 ACP v2 的 `session/update`」
     * 说的就是这一层关系。
     *
     * `unknown` 不是第四种状态：`running` / `pending` / `idle` 是 agent 的事实（读它的执行体），
     * `unknown` 说的不是它怎么样了，是这条路上没有谁再看得到它 —— 把它当成一个运行态，客户端会去
     * 找一个叫「不知道」的运行态；它是「我看不到」，不是「它不知道」。
     *
     * 这一格补过两次，两次都是**取值域的加法**：先是 `unknown`（ACP 入口一直在发它，而 schema 只收
     * 两档 —— 任何按这一份 schema 校验的消费者会把我们自己发出去的片判成坏帧），后是 `pending`
     *（内核一直在报它、行上也一直带着它，而流上只发得出两声 —— 订了这一段的人于是只能拿排队条数
     * 自己猜，而猜法不同就会把一种情形画成另一个样子）。
     * 这里会出什么错：只放宽到「字符串」，坏帧与未知值一起收进来，客户端拿到一个它分派不到的态。
     */
    state: z.enum(["running", "pending", "idle", "unknown"]),
    stopReason: stopReasonSchema.optional(),
    /** 只有错着收场的那一片才带：这一条为什么没跑完 */
    error: errorSchema.optional(),
  }),
  /**
   * 记忆里的一段没了：从 `messageId` 那一条起、往后 `removed` 条，客户端把那几行去掉。
   * 一次撤回就是一片（被撤那条与它之后的全部）；`repair()` 丢掉残局也一样走这一片。
   * 内核那边是**逐条**报 `message-removed`（一条消息一条事件），会话层把同一个同步调用栈里
   * 挨着删掉的那几条攒成一段报一片：一片说的是「从这条起、往后几条」，客户端按跨度摘行。
   * 名字带下划线前缀是 ACP 给实现自留的扩展位：不认识这个值的对端按自己的规则忽略它，
   * 而不是把整条流当成坏帧。
   * 这里会出什么错：用没前缀的名字，那一片在 ACP 那一侧就是一个没定义过的变体，
   * 对端要么报错、要么整个订阅作废。
   */
  z.object({
    sessionUpdate: z.literal("_message_removed"),
    /** 这一段从哪里开始不要了：这一段的头一条 */
    messageId: z.string(),
    /** 这一段一共几条：`messageId` 起头、在库里挨着删掉的那几条 */
    removed: z.number(),
  }),
  /**
   * 一段会话上新写下的一条通知：不进历史、不占上下文，只是给用户看的一句话。
   * 只有挂在这一段名下的通知上流；全局的那几条不发 —— 它不属于任何一段。
   */
  z.object({
    sessionUpdate: z.literal("_notice"),
    notice: noticeRowSchema,
  }),
  /**
   * 这一段此刻在不在交接：`true` 是这一趟开了、`false` 是它收口了。一趟各一条，中间不发。
   *
   * 为什么得有这一片：换手那一档会把整段记忆换掉（旧的搬去存档会话、新的只有一条断点），而
   * 客户端手上那几行是照着历史长出来的 —— 它得先知道自己处在「交接中」（这期间界面上的输入、
   * 那几条正在写的回答都属于即将被换掉的那一份），再知道「换完了」（该重拉一次历史）。
   * 旧版这两条是 `session.handoff { handingOff }` 事件（`reference/.../modules/handoff/service.ts:379`、
   * `:692`），本仓把它并进 `session/update` 这一条流：黏在别的流上的状态迟早与这条流对不齐。
   *
   * 名字带下划线前缀的理由与 `_message_removed` 同：ACP 给实现自留的扩展位，不认识这个值的对端
   * 按自己的规则忽略它，而不是把整条流当成坏帧。
   * 这里会出什么错：只在换手那一档发、只写文档那一档不发 —— 两档都有交接态（`handoff.status` 对
   * 两档都答），客户端于是要在「有没有这一片」上猜这一档是哪种。
   */
  z.object({
    sessionUpdate: z.literal("_handoff"),
    handingOff: z.boolean(),
  }),
  /**
   * 这一轮请求已经发出去了、响应头到了（流已建立）。
   *
   * 它只为一件事：把「还在建连」与「服务端已受理、等第一个 token」分开 —— 那两段里那条 assistant
   * 消息都还是空的，客户端只靠 `agent_message_chunk` 分不出来，阶段行只能一直写「正在连接」。
   * 旧版是 `agent.request-open`（`reference/agents/packages/host/src/modules/events.ts:36-45`）。
   *
   * 名字带下划线前缀的理由与 `_message_removed` 同：ACP 给实现自留的扩展位。
   */
  z.object({
    sessionUpdate: z.literal("_request_open"),
    messageId: z.string(),
  }),
  /**
   * 子代理说的一句话。它从不入库（子执行体跑完就散），所以整条随片走：客户端按 `toolCallId` 分栏、
   * 按消息自己的 `id` 覆盖那一行 —— 同一条消息会来好几片（出生、还在写、定稿），片与片之间是
   * 「现在长这样」。
   *
   * 旧版这一帧叫 `subagent.message`（`reference/agents/packages/host/src/modules/events.ts:26-35`），
   * 载荷就是整条 `AgentNS.Message`；这里回到那个口径 —— 子代理手上那条消息本来就在，再按
   * `messageId` 攒一份副本只能是同一个事实的第二份。
   *
   * 名字带下划线前缀的理由与 `_message_removed` 同：ACP 给实现自留的扩展位。
   */
  z.object({
    sessionUpdate: z.literal("_subagent"),
    /** 挂在哪一次委派上：那次工具调用的 id，界面靠它在输入框上方分页 */
    toolCallId: z.string(),
    /** 子代理手上那一条消息原样（`role` / `content` / `reasoning` / `tool_calls` 都在它身上） */
    message: borrowedSchema<AgentNS.Message>(),
    /** 这一条写完了没有：`false` 是还在写，`true` 是定稿（含被中断的那一条） */
    done: z.boolean(),
  }),
  /**
   * 排队区变了：整份带走，不说「进去了哪一条、走了哪一条」。
   *
   * 旧版这一条叫 `agent.inbox`，载荷是整份排队区
   *（`reference/agents/packages/host/src/modules/events.ts:59-63`），旧宿主在 `inbox-added` /
   * `inbox-taken` / `inbox-cleared` 三格上各发一片（同仓
   * `packages/host/src/modules/agent/observer.ts:301`、`:342`、`:365`，那份快照在 `:413-415` 现读）。
   * 那三格事实内核照旧在发（`packages/core/src/Agent.ts:1119`、`:1394`、`:1941`、`:1273`），缺的
   * 只是这条流上的出口。
   *
   * 整份而不是「增删哪几条」：需要增量的只有收方，而它手上那一份副本迟早与宿主那一份对不上
   *（旧版同一处的注释讲的就是这个理由）；这一份的形状与 `session.inbox` 出参逐格同形
   *（`inboxEntrySchema`），于是「刚打开」与「刚变了」在客户端是同一个读法。
   *
   * 谁在听：客户端拿它整个替换掉手上那张排队区（输入区上方那句「另有 N 条」、排队那几行的次序）。
   * 不听的人不缺东西：消息、状态、交接、子代理那几片照旧按各自的变体到，只认 ACP 那九个变体的
   * 对端按 `_` 前缀忽略它。不听会怎样：要问 `session.inbox` 才知道排队区变了 —— 与此同时内核那边
   * 已经把它取走跑过一轮了（今天客户端就是这么知道这件事的）。
   *
   * 名字带下划线前缀的理由与 `_message_removed` 同：ACP 给实现自留的扩展位，不认识这个值的对端
   * 按自己的规则忽略它，而不是把整条流当成坏帧。
   */
  z.object({
    sessionUpdate: z.literal("_inbox"),
    /** 整份排队区，入队次序；空数组就是「排队区空了」 */
    entries: z.array(inboxEntrySchema),
  }),
  /**
   * 两道闸翻了一次：`side` 说哪一道，`paused` 说翻成了什么。两道互不相干，翻哪道发哪道。
   *
   * 旧版这一条叫 `agent.paused`，三格一样（`reference/agents/packages/host/src/modules/events.ts:52-57`）；
   * 四档内核事件各发一片、值在发的那一刻现读（同仓
   * `packages/host/src/modules/agent/observer.ts:281-291`，取值在 `:404-411`）。内核那四档本仓照旧在发
   *（`packages/core/src/Agent.ts:975`、`:993`、`:1027`、`:1069`），缺的同样只是出口。
   *
   * 谁在听：客户端拿它画两个指示（还能不能投、还会不会取走），旧客户端就是这两格
   *（`reference/cli/src/server-client/mirror.ts:133-136`：`input` 进 `inputPausedValue`、`output`
   * 进 `outputPausedValue`）。不听会怎样：闸翻了到下一次问 `session.gates` 才知道，那中间用户点了
   * 发送、客户端却仍画着能发。
   *
   * 不带会话 id：外层帧上那一格就是这段会话，同 `_message_removed` 那一片。
   * 名字带下划线前缀的理由同 `_inbox`。
   */
  z.object({
    sessionUpdate: z.literal("_paused"),
    side: z.enum(["input", "output"]),
    /** 翻成的那一个值：`true` 是这道闸关着 */
    paused: z.boolean(),
  }),
  /**
   * 这一段的整行：整行带走，不说哪几格动过。
   *
   * 旧版是事件总线上的 `session.changed { session }`，注释里写的正是这一句「整个一行带走，不说哪几格
   * 动过」（`reference/agents/packages/host/src/modules/events.ts:64-68`），旧客户端拿到它整份替换手里
   * 那一行（`reference/cli/src/server-client/mirror.ts:143-145`：`this.session = event.session`）。缺了它，
   * 同一台宿主上另一个连着的客户端要等到自己下一次刷新才看得见——改名、置顶、换模型、换思考档、
   * 自动交接开关、两条阈值、自动起名（`session.retitle`）这些写入口改完之后，只回给发起的那一个客户端。
   *
   * 形状与 `session.list` 那一行**逐格同形**（`sessionViewSchema`，两处都走 `records.ts` 的
   * `sessionViewOf`）：客户端于是不必为「刚列出来的」与「刚变了的」写两份读法，行上加一格也不会
   * 只有一处过得了网。整份替换而不是给一份补丁：要说「哪几格变了」，客户端就得知道宿主每一处改了
   * 什么，而那正是旧版那一条注释否掉的那种设计。
   *
   * **收尾那一片也是它**：这一条流走到头的时候，最后一片是这一片，两种收场在这里分开 ——
   * - 别处 `session.close`（行还在、`alive: false`、可以再 `wake`）：带那一段此刻的整行，
   *   活物已经没了，所以 `state` / `inputPaused` / `outputPaused` 三格都不出现、`queued` 是 0；
   * - `session.delete`（行没了）：`session` 是 `null`。删掉之后没有哪一行可以带走，说「没了」的
   *   只能是这一格空。
   *
   * 第三种收场不在这两片里：订阅方自己断开、或者宿主没了，那一条流没有收尾的片可说（前者是它自己
   * 动的手，后者这条连接上一个字节都到不了）。收方按「收到 `null` = 行没了」判，而不是按「流结束
   * 了」判 —— 流结束这件事三种收场都有。
   *
   * 名字带下划线前缀的理由与 `_message_removed` 同：ACP 给实现自留的扩展位，不认识这个值的对端
   * 按自己的规则忽略它，而不是把整条流当成坏帧。
   *
   * 这一片与整张表那一条流（`session.watch`，`session/watch.ts`）并存，而且**不**从它派生：两处服务
   * 的是两种读法 —— 这一片是「订了这一段的人」自带的那一行（这一段的一切都在这条流上，客户端不必
   * 同时挂两条才画得出一个面板），`session.watch` 是「看着整张表、没订任何一段」的人（列表页）。
   * 一条会话一条流的那一侧要是改成从全局流派生，它就得先按 id 过滤整张表的变化，多一道判据而
   * 多出的那一片还是同一份整行。
   */
  z.object({
    sessionUpdate: z.literal("_session"),
    /** 这一段的整行（与 `session.list` 那一行逐格同形）；`null` 是这一行已经没了 */
    session: sessionViewSchema.nullable(),
  }),
  /**
   * 这一段此刻挂着哪几张等人填的表：整份带走，空数组就是「没有表在等答复」。
   *
   * 旧版那两条事实是根事件总线上的 `form.requested` / `form.answered`
   * （`reference/agents/packages/host/src/modules/events.ts` 那一套），客户端在总线那一侧收到就往面板上
   * 加一张、收到答复就收掉一张（`reference/cli/src/session.ts:453-466`）。本仓全局的那一条流
   * （`session.watch`）只说行（新来 / 变了 / 没了），表不跟它走，而表本来就挂在某一段会话上
   * （`form/registry.ts` 的 `list(sessionId)`）—— 于是它落在这一条流上，形状与 `_inbox` 那一片
   * 同一个做法：整份，不说增删。
   *
   * 整份的另外两个理由：出表与答完是同一个形状的两端（多一张 / 没有），客户端不必为「这张表没了」
   * 再写一种帧；而客户端断开重连之后，`form.list` 那一次读到的与这一片逐格同形，两处一个读法。
   *
   * 根上那两条事件仍然照发（`form.requested` / `form.answered`）：它们是进程内的事实，与「到了屏幕上
   * 的东西」不是同一件事 —— 那不在这条流上，今天也没有线上消费者。
   *
   * 名字带下划线前缀的理由与 `_message_removed` 同：ACP 给实现自留的扩展位，不认识这个值的对端按
   * 自己的规则忽略它，而不是把整条流当成坏帧。
   */
  z.object({
    sessionUpdate: z.literal("_form"),
    /** 这一段此刻挂着的表，按提出的先后；空数组就是「没有表在等答复」 */
    forms: z.array(formRequestSchema),
  }),
]);

/** 线上每一片：这一段会话的 id，加一条更新 */
export const sessionUpdateFrameSchema = z.object({
  sessionId: z.string(),
  update: sessionUpdateSchema,
});

export type StopReason = z.infer<typeof stopReasonSchema>;
export type SessionUpdate = z.infer<typeof sessionUpdateSchema>;
export type SessionUpdateFrame = z.infer<typeof sessionUpdateFrameSchema>;

/**
 * 这一条流自己发得出来的那三档状态。
 *
 * 与内核 `AgentNS.AgentState` 一一对上，只差一格名字：内核叫 `working`，线上叫 `running`（ACP 那一
 * 侧就叫这个，而变体的字段照 ACP v2 一路下来）。
 *
 * `unknown` 不在里面：那一片只有 ACP 入口会发（`acp/agent.ts` 的 `streamEnded`），它说的是「这条路
 * 上看不到它了」，不是第四种运行态。
 */
type StateOnWire = "running" | "pending" | "idle";

/** `state_update` 去掉变体名之后那一份：状态与那两个只有收尾才带的格，状态收窄到上面那三档 */
type StateOnWireUpdate = Omit<
  Extract<SessionUpdate, { sessionUpdate: "state_update" }>,
  "sessionUpdate" | "state"
> & { readonly state: StateOnWire };

/**
 * 这一轮为什么停下，折成 ACP 那六个取值。判据是这条回话消息自己的两格，状态在前。
 *
 * 状态为什么排在最前：「被中止」这件事在内核里**只有** `status` 这一格 —— 内核的 `FinishReason`
 * 里没有 `cancelled`，而 `Agent.runTurn()` 的中断那一支既不写 `finish_reason`、也不发
 * `response-finished`，它只把消息定稿成 `abort`。把取消判在 `finish_reason` 上，那一格永远不会出现，
 * 用户点了停止而线上报的是「说完了」。其余几种收尾（正常收尾写 `finish_reason`）才轮到它说话。
 * 这里会出什么错：把 `finish_reason` 原样交出去，客户端认得的只有自己那几格，`length` 落进兜底分支，
 * 「被截断」看起来就与「说完了」一样。
 */
function stopReasonOf(message: AgentNS.Message): StopReason {
  // 取消：内核在那条消息上留下的唯一事实。判在 `finish_reason` 之前，因为中止那一轮没有这一格
  if (message.status === AgentNS.MessageStatus.Aborted) return "cancelled";
  if (message.finish_reason === AgentNS.FinishReason.Length) return "max_tokens";
  if (message.finish_reason === AgentNS.FinishReason.ContentFilter) return "refusal";
  return "end_turn";
}

/**
 * 跑飞了的这一条交给线上的样子：码给分支，句子给人读。
 * 这里会出什么错：把原始错误整个塞进去，栈与端点地址跟着出网。
 */
function errorOf(cause: unknown): SessionError {
  if (cause instanceof AgentError) return { code: cause.code, message: cause.message };
  if (cause instanceof Error) return { code: "internal", message: cause.message };
  return { code: "internal", message: String(cause) };
}

/**
 * 这一片是不是「得看整条消息」的那一类：它带来的几格里，有任何一格只能在拼完的那一条上读。
 *
 * 判据与 `applyChunk` 同一份：「拼接的规则只认这片增量自己带的字段」（`applyChunk.ts` 文件头）。
 * 工具调用与函数调用是半截拼的（参数一片一片地长），停因与用量是收尾片才报的，状态 / 隐藏与否 /
 * 是否进上下文是内核就地改的那几格 —— 它们都不能只发一段文字。
 */
function carriesWholeMessage(chunk: unknown): boolean {
  if (typeof chunk !== "object" || chunk === null) return false;
  const delta = chunk as AgentNS.Delta;
  return (
    delta.tool_calls !== undefined ||
    delta.function_call !== undefined ||
    delta.finish_reason !== undefined ||
    delta.usage !== undefined ||
    delta.status !== undefined ||
    delta.hidden !== undefined ||
    delta.omit !== undefined
  );
}

/**
 * 一条 `session.update` 的流：挂在这一段会话的活物上，收它身上发生的每一件，翻成线上的片。
 *
 * 订阅本身不起执行：一段会话只有一趟外循环（在活物里），几条订阅挂上去各自收到同一批片。
 * 收尾有三种：被关掉、被删掉（这两种各自先发一片 `_session`，见下面 `endingFrame`），以及订阅方
 * 自己断开（那一种不发片：这一条流没有谁还听着）。
 * 这里会出什么错：订阅自己起一趟执行，两条订阅就是两趟外循环抢同一个队列，后挂的那条永远
 * 等不到这一段的尾。
 */
export async function* sessionUpdates(
  session: Session,
  sessionId: string,
  /** 这一行过线时要抬上去的那几格（`app.rows.claims("session")`）：流那一侧不持有根，由调用方交进来 */
  claims: readonly RowCells[],
  /** 日志那一格：与 `claims` 同一个理由 —— 这一侧不持有根，写到哪儿由调用方交进来 */
  log: Log,
): AsyncIterable<SessionUpdateFrame> {
  const agent = session.agent;
  const queue: SessionUpdateFrame[] = [];
  let notify: (() => void) | undefined;
  let closed = false;
  /**
   * 最近一条定稿的回话给出的结束原因（从那条消息上现折的那一格）：轮与轮之间那一片 `idle` 要带上它。
   * 它不是一个独立的事实源 —— 写入只有 `noteTurnReason` 一处，值永远由某个消息的 `status` 与
   * `finish_reason` 折出来，所以「这一轮被取消过」不需要另存一格。
   */
  let stopReason: StopReason | undefined;
  /** 已经交出去的那一格状态；undefined 表示还没有交过 */
  let reported: StateOnWire | undefined;

  const wakeUp = (): void => {
    const once = notify;
    notify = undefined;
    once?.();
  };

  const send = (update: SessionUpdate): void => {
    queue.push({ sessionId, update });
    wakeUp();
  };

  /**
   * 三档共用的那一处：换格就发一片，同一格连着来不重发。
   *
   * 三档各写一份的话，“不重发”这条判据就有三份，而这一条流上真正的事实是“那一格此刻是哪个值”。
   * 这里会出什么错：不去重的话，一个批与批之间连着报两次同一个状态，客户端每收到一片就要重画一次
   * 状态那一行。
   */
  const sendState = (update: StateOnWireUpdate): void => {
    if (reported === update.state) return;
    reported = update.state;
    send({ sessionUpdate: "state_update", ...update });
  };

  const sendRunning = (): void => {
    sendState({ state: "running" });
  };

  const sendPending = (): void => {
    sendState({ state: "pending" });
  };

  /**
   * 记下这一轮以什么结束。这是 `stopReason` 唯一的写入处：值从消息上现折（`stopReasonOf`），
   * 不另存一格「这一轮被取消过」—— 取消是消息的状态，消息在，判据就在。
   */
  const noteTurnReason = (message: AgentNS.Message): void => {
    stopReason = stopReasonOf(message);
  };

  /**
   * `idle` 那一片：订阅挂上来时是快照，之后每一批跑完一次。
   * 这里会出什么错：两个批连着跑却不在中间发这一片，线上就没有轮与轮的分界，
   * 客户端把后一段的片拼进前面那条消息。
   */
  const sendIdle = (reason: StopReason | undefined, error?: SessionError): void => {
    if (error !== undefined) {
      sendState({ state: "idle", stopReason: "error", error });
      return;
    }
    sendState({ state: "idle", stopReason: reason });
  };

  /**
   * 拼完之后那一条什么时候发：内核先 `emit("delta")`、紧接着把同一片就地拼进 `source.message`
   * （`Agent.ts:1604-1605`），所以事件回调里读到的那条还差刚来的这一片。要发「拼完之后」那一份
   * 只有两条路：自己 `applyChunk` 一份影子消息，或者把「发」推到这一趟同步代码之后、读同一个对象。
   * 这里选后者：影子消息是同一个事实的第二份，拼装的边界情形（半截工具参数、一片里多段、同一项凭证
   * 重发）迟早与内核那一份差一格，而差的那一格只在某一类流上显形。微任务排在 `await
   * events.next()` 之前（内核每片之后都要等下一片），于是读到的一定是拼完的那一条。
   *
   * 同一趟里连着来的几片合成一帧：它们说的是同一条消息的同一个「现在」，中间那几份对客户端没有
   * 落脚点。
   */
  const pendingWhole = new Set<AgentNS.Message>();
  let wholeFlushQueued = false;
  const sendWholeSoon = (message: AgentNS.Message): void => {
    pendingWhole.add(message);
    if (wholeFlushQueued) return;
    wholeFlushQueued = true;
    queueMicrotask(() => {
      wholeFlushQueued = false;
      const batch = [...pendingWhole];
      pendingWhole.clear();
      // 这一拍之前流已经收尾（这一段被关掉）：这几片没有谁收
      if (closed) return;
      for (const message of batch) send({ sessionUpdate: "agent_message", message });
    });
  };

  /**
   * 自己那一轮的片，按这一片自己带的字段分派 —— 一片可以同时出两帧：
   * - `delta.reasoning.text` → `agent_thought_chunk`（推理那一路的追加式片段）；
   * - `delta.content` 里的文字 → `agent_message_chunk`（正文那一路，判据仍是 `textOfChunk`）；
   * - 工具调用 / 函数调用 / 停因 / 用量 / 状态 / 隐藏与否 / 是否进上下文：这几格只有「整条消息」
   *   说得清（工具参数是半截拼的、状态与用量到收尾才钉上去），于是整条发一次。
   *
   * 委派上来的片 `source` 是 `{ subAgent }`，属于子会话的消息，不在这条流里。
   */
  const offDelta = agent.on("delta", ({ chunk, source }) => {
    if (!("message" in source)) return;
    const reasoning = (chunk as AgentNS.Delta | undefined)?.reasoning?.text;
    if (reasoning !== undefined && reasoning !== "") {
      send({
        sessionUpdate: "agent_thought_chunk",
        messageId: source.message.id,
        content: { type: "text", text: reasoning },
      });
    }
    const text = textOfChunk(chunk);
    // 只有 role / 状态的那一片没有正文：交出去等于让客户端先画一个空块再被后面覆盖
    if (text !== undefined) {
      send({
        sessionUpdate: "agent_message_chunk",
        messageId: source.message.id,
        content: { type: "text", text },
      });
    }
    if (carriesWholeMessage(chunk)) sendWholeSoon(source.message);
  });

  /**
   * 子代理说的话：它从不入库（子执行体跑完就散），所以整条随片走 —— 客户端按 `toolCallId` 分栏、
   * 按消息自己的 id 覆盖那一行。内核把子代理的消息事件转发到父身上，载荷多两格 `subAgent`（发生在
   * 谁身上）与 `via`（哪一次委派）；分栏靠那次工具调用的 id，事件里没带就去名册里查那一笔账，
   * 查不到就不发：编一个会让这条消息落进别人的栏里，那比少一条更坏（旧版同一处，
   * `reference/.../modules/agent/observer.ts:515-534`）。
   *
   * 发的是子代理手上那条消息本身：它就在 `subAgent.messages` 里，再按 id 攒一份副本只是同一个事实的
   * 第二份（上一版就是这么做的：每来一片 `applyChunk` 一次，攒出来的那一份与内核手里那一份迟早
   * 对不上，而症状只在某一类增量上显形）。
   */
  const toolCallIdOf = (subAgent: Agent, toolCall?: AgentNS.ToolCall): string | undefined =>
    toolCall?.id ?? agent.subAgents.find((entry) => entry.agent === subAgent)?.toolCallId;

  const sendSubAgent = (
    message: AgentNS.Message,
    subAgent: Agent,
    toolCall: AgentNS.ToolCall | undefined,
    done: boolean,
  ): void => {
    const toolCallId = toolCallIdOf(subAgent, toolCall);
    if (toolCallId === undefined) return;
    if (message.role === AgentNS.Role.System) return;
    send({ sessionUpdate: "_subagent", toolCallId, message, done });
  };

  const offSubAgentAdded = agent.on("message-added", ({ message, subAgent, via }) => {
    if (subAgent === undefined) return;
    sendSubAgent(message, subAgent, via, false);
  });

  const offSubAgentDelta = agent.on("delta", ({ source }) => {
    if (!("subAgent" in source)) return;
    // 正在写的那一条就是子代理手上最后一条：分片的载荷里只有「谁」，没有「哪一条」。
    // 状态那一格要判：嵌套委派时转发上来的来源被改写成子 Agent，它最后一条可能是个已经定型的旧消息，
    // 拿它去套就是把旧正文再推一遍
    const writing = source.subAgent.messages.at(-1);
    if (writing === undefined) return;
    if (writing.status !== AgentNS.MessageStatus.Writing) return;
    sendSubAgent(writing, source.subAgent, source.toolCall, false);
  });

  // 定稿那一拍整条再发一次（`done: true`）。子代理的 `message-finished` 不转发（`AgentToolLazy` 只转发
  // 消息、片、工具与收口），所以这一片是那一栏里唯一能读到终版的地方
  const offSubAgentFinished = agent.on("response-finished", ({ message, subAgent, via }) => {
    if (subAgent === undefined) return;
    sendSubAgent(message, subAgent, via, true);
  });

  // 服务端受理了、流开了：与「还在建连」分开的那一片。子代理那一轮不转发这一条（`AgentToolLazy`
  // 只转发消息、片、工具与收口），所以这一片说的必然是这一段会话自己那一轮
  const offRequestOpen = agent.on("request-open", ({ message }) => {
    send({ sessionUpdate: "_request_open", messageId: message.id });
  });

  /**
   * 排队区那一片：内核三格事实各叫一次，一片说的是「此刻还剩哪几条」。
   *
   * 这一片读的是**库里那几行**（`Session.inboxEntries`，与 `session.inbox` 同一个换算），所以不能
   * 在事件里同步读：清空那两条路上内核事件排在写库之前 —— `Session.clearInbox` 是
   * `agent.clearInbox()` 在前、`store.sessionInbox.clear()` 在后，`kill()` 也是 `agent.kill()` 在前 ——
   * 同步读会读到清空之前那一份，客户端于是收到一片「还是那几条」，然后再也没有下一片来改口。
   *
   * 挪到一个宏任务之后（`setImmediate`，不是微任务）：这一趟里内核所有的同步反应都先出去 ——
   * `working` 那一片状态、那条 user 消息 —— 排队区那一片跟在这几片后面。用微任务会插在它们前面：
   * 内核对外循环的唤醒是一条 async generator 的续跑，要等到第二个微任务才轮得上，而排队区那一片
   * 一个微任务就发出去了，形态上是「排队区先动，然后才说开跑了」。
   *
   * 同一档的还有撤回那一片（`Session.noteRemoval`）：两片都用宏任务，撞在同一趟时的相对次序因此
   * 只由两件事实的先后决定（同一个 check 阶段按登记次序跑）。
   *
   * 顺手把连着来的几条事实合成一片：一句投进来紧跟着被取走是一条事实链
   *（`inbox-added` → `inbox-taken`，急档取走之后缓档再取一次是两处 `inbox-taken`，
   * `Agent.ts:1394` 与 `:1941`），这条链中间那一份存量对客户端没有落脚点 —— 它拿到一份「有一条」
   * 紧接着再来一份「没有了」，两片之间它什么都做不了。旧版一条事实一片（`observer.ts:301`、`:342`、
   * `:365`），因为它每一片现读内核内存队列，中间那份是当时真实的瞬间；这里报的是这一趟之后的存量。
   *
   * 这里会出什么错：在事件里同步读库（上面那一段），或者把这一句攒到定时器里 —— 排队区晚一拍
   * 出现在界面上，与同一条流上的 `user_message`、`state_update` 的次序也一起变了。
   */
  let inboxFlushQueued = false;
  const noteInboxChange = (): void => {
    if (inboxFlushQueued) return;
    inboxFlushQueued = true;
    setImmediate(() => {
      inboxFlushQueued = false;
      // 这一拍之前流已经收尾（这一段被关掉）：这一片没有人收，也就不必替它读一遍库
      if (closed) return;
      send({ sessionUpdate: "_inbox", entries: session.inboxEntries() });
    });
  };
  const offInboxAdded = agent.on("inbox-added", noteInboxChange);
  const offInboxTaken = agent.on("inbox-taken", noteInboxChange);
  const offInboxCleared = agent.on("inbox-cleared", noteInboxChange);

  /**
   * 闸那一片：一个事件一片，值在发的那一刻现读（内核四档事件都是在开关翻完之后发出来的，
   * 见 `Agent.ts:968-995`、`:1020-1075`）。
   *
   * 不同步读某个缓存的那一份：缓存与内核那两道开关迟早对不上，而这两格是「用户点下去立刻要看见
   * 结果」的东西。一片只带一道闸：另一道没动，替它说一句就是替内核猜。
   */
  const sendPaused = (side: "input" | "output"): void => {
    send({
      sessionUpdate: "_paused",
      side,
      paused: side === "input" ? agent.isInboxInputPaused : agent.isInboxOutputPaused,
    });
  };
  const offInputPaused = agent.on("inbox-input-paused", () => sendPaused("input"));
  const offInputResumed = agent.on("inbox-input-resumed", () => sendPaused("input"));
  const offOutputPaused = agent.on("inbox-output-paused", () => sendPaused("output"));
  const offOutputResumed = agent.on("inbox-output-resumed", () => sendPaused("output"));

  /**
   * 一条消息的整条帧：新增、变化、定稿、改判都走这一处 —— 一件事一个出口，客户端只有一个动作：
   * 按 `message.id` 把手上那一行整份换成这一份。
   */
  const sendMessage = (message: AgentNS.Message): void => {
    send({ sessionUpdate: "agent_message", message });
  };

  /**
   * 新出现一条消息：用户那一句走 `user_message`（角色在消息自己身上，不必另开一格），其余
   * （assistant 的占位、工具结果、系统注入）走整条 `agent_message`。
   *
   * `role === "system"` 照发：宿主编译进去的那几条（隐藏的 cwd、交接断点）靠消息自己的 `hidden`
   * 让客户端过滤（`reference/cli/src/tui/screens/messages-view.ts` 的 `messageToLines` 第一行就是
   * `if (message.hidden) return []`），宿主在这里替它筛就是替客户端做主。
   *
   * 委派上来的消息不属于这一段会话的转录（它们从不入库，id 也不属于这一段），上面那一支按那次
   * 委派分栏发。
   */
  const offMessageAdded = agent.on("message-added", ({ message, subAgent }) => {
    if (subAgent !== undefined) return;
    if (message.role === AgentNS.Role.User) {
      send({ sessionUpdate: "user_message", message });
      return;
    }
    sendMessage(message);
  });

  /**
   * 一条已有的消息就地变了：`repair()` 把那条被中断的 assistant 改回 `completed`、工具结果定型、
   * 中断 / 出错落到那条消息上，都走这一条 —— 「改判」不再是无声的。
   *
   * 整条而不是「哪几格变了」：要说「变了哪几格」，客户端就得知道宿主每一处改了什么，而它手上那
   * 一行本来就是一整条。
   */
  const offMessageChanged = agent.on("message-changed", ({ message, subAgent }) => {
    if (subAgent !== undefined) return;
    sendMessage(message);
  });

  /**
   * 一条消息定稿：此后不再变（`completed` / `error` / `abort`，每条恰好一次）。
   *
   * 这一帧带的是三件只有定稿那一刻才齐的东西：工具结果的正文与状态（工具消息只有这一条路能出线）、
   * 被中止的那半句话、以及 `usage` / `finish_reason` 钉完之后的那一条。
   *
   * 用户那一句不重发：它出生即定稿，内容此后一个字不变，`user_message` 已经说过一次。
   *
   * 「这一轮为什么停下」只在这条回话身上记（`stopReasonOf` 读的就是它的 `status` / `finish_reason`）：
   * 工具结果与系统注入的 `status` 与「这一轮为什么结束」无关，拿它们折一次会把刚记下的
   * `cancelled` 盖成 `end_turn`。
   */
  const offMessageFinished = agent.on("message-finished", ({ message }) => {
    if (message.role === AgentNS.Role.Assistant) noteTurnReason(message);
    if (message.role === AgentNS.Role.User) return;
    sendMessage(message);
  });

  // 回话在一趟请求收尾那一拍整条发：此刻 `finish_reason` 与 `usage` 才定稿（`applyChunk` 刚把它们
  // 补上）。委派上来的那条带着 `subAgent`，它的片上面已经滤掉了，这里也不发（否则客户端会收到一条
  // 从没流过片的整条消息，而那条消息的 id 也不属于这一段会话）。
  const offResponseFinished = agent.on("response-finished", ({ message, subAgent }) => {
    if (subAgent !== undefined) return;
    noteTurnReason(message);
    sendMessage(message);
  });

  /**
   * 状态三档各一声：内核 `setState` 只在真的换格时发事件（`Agent.ts` 的 `setState`），于是这三条订阅
   * 合起来就是「那一格变了」的全部时刻 —— 订这一段的人拿到的就是三档，不必拿排队条数自己折一个
   * （折法不同就会把同一种情形画成两个样子）。
   *
   * `idle` 那一档的那一声在批尾：`session.onTurnEnded` 那一处先发（带停止原因），这里那一声因此
   * 被 `reported` 挡下，两处不重发。
   */
  const offWorking = agent.on("working", () => sendRunning());
  const offPending = agent.on("pending", () => sendPending());
  const offIdle = agent.on("idle", () => sendIdle(undefined));

  // 轮边界 = 批边界：内核一次取件是一批，一批里的每一条都先落成一条 user 消息、然后才进内循环，
  // 所以「一轮」就是 `outer-loop-end` 那一条（会话层已经把它连同本批出错拼成这一个回调）
  const offBatch = session.onTurnEnded((failure) => {
    if (failure === undefined) {
      // `cancelled` 不会被这个兜底吃掉：被中止的那一轮在定稿那一拍（`offMessageFinished`）已经写下
      // 停因，而 `outer-loop-end` 一定排在它之后。兜底的 `end_turn` 只留给「这一批里根本没有一轮」
      // （内循环被钩子拒了那种）
      sendIdle(stopReason ?? "end_turn");
      return;
    }
    // 错着收场也是这一批跑完了：发一片带原因的 idle，流接着开，等下一句
    sendIdle("error", errorOf(failure));
  });

  const offClosed = session.onClosed(() => {
    closed = true;
    wakeUp();
  });

  /**
   * 这一条流走到头之前的那一片：被关掉（行还在）与被删掉（行没了）在这里分开。
   *
   * 判据是库里那一行现读（`Session.row()`），不是某一格内存状态：这几种收场在流这一侧的形态完全
   * 一样 —— 都是循环退出 —— 能分开它们的只有「行还在不在」这一件事。删掉那一趟的最后一片因此是
   * `session: null`：行都没了，没有哪一份整行可以带走。
   *
   * 行还在时交给 `sessionViewOf` 的是「没有活物」那一份（`alive: false`、`queued: 0`、`state` 那
   * 几格不出现）：这一段此刻确实没有执行体了，而它还能再 `wake`。
   *
   * 读在**这一刻**而不是关掉那一刻：`session.delete` 是先杀活物、再删行，两件事之间这一条流还没退出
   * 队列（删行那几句与杀活物在同一个同步块里），所以这里读到的是删完之后那一份。
   *
   * 这里会出什么错：读库失手时吞掉这一片并记一句 —— 让它抛出去的话，这一条流在收口那一刻变成一次
   * 失败，收方只能看出「断了」，而它其实已经好好地走完了。
   */
  const endingFrame = (): SessionUpdateFrame | undefined => {
    try {
      const row = session.row();
      return {
        sessionId,
        update: {
          sessionUpdate: "_session",
          session: row === undefined ? null : sessionViewOf(claims, row),
        },
      };
    } catch (cause) {
      log.warn(
        `Cannot announce the end of the update stream of session "${sessionId}": ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      );
      return undefined;
    }
  };

  /** 会话自己报的一片（撤回）：不经过执行体的钩子，直接进这一条流 */
  const offUpdate = session.onUpdate((update) => send(update));

  /**
   * 快照：订阅挂上来的这一刻，这一段会话可能正在跑、可能还压着没跑的几句、也可能刚从一轮里停下来。
   * 不先报一次，客户端要等到下一次状态真的变了才知道现在是什么 —— 那一等可能是整轮执行，界面上
   * 表现为「发出去了，一直没有动静」。
   *
   * 快照只有状态这一格，三档各一种：报的是执行体此刻那一格（内核 `agent.state`），不是「排着几条」
   * 现折的。
   *
   * 排队区与两道闸不在这里补：打开那一次客户端已经问过 `session.inbox` 与 `session.gates`，同一件事
   * 在这一条流上再来一份，两处就有先后之争（哪一份是打开那一刻的，哪一份是挂上之后的）；而
   * `_inbox` / `_paused` 说的是「变了」，没有变化就没有片可发。
   */
  if (agent.state === "working") sendRunning();
  else if (agent.state === "pending") sendPending();
  else sendIdle(undefined);

  try {
    for (;;) {
      const next = queue.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      if (closed) {
        // 收尾那一片：别处 `session.close` 与 `session.delete` 在收方看来长得一样，只有这一片分得开
        const end = endingFrame();
        if (end !== undefined) yield end;
        break;
      }
      await new Promise<void>((resolve) => {
        notify = resolve;
        // 挂上等待之后再查一次：检查与挂等待之间交出来的那一片，叫醒的人是还不存在的
        if (queue.length > 0 || closed) wakeUp();
      });
    }
  } finally {
    offDelta();
    offSubAgentAdded();
    offSubAgentDelta();
    offSubAgentFinished();
    offRequestOpen();
    offInboxAdded();
    offInboxTaken();
    offInboxCleared();
    offInputPaused();
    offInputResumed();
    offOutputPaused();
    offOutputResumed();
    offMessageAdded();
    offMessageChanged();
    offMessageFinished();
    offResponseFinished();
    offWorking();
    offPending();
    offIdle();
    offBatch();
    offClosed();
    offUpdate();
  }
}
