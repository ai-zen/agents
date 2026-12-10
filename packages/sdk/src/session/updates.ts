/**
 * 会话更新流：一条 `session.update` 装下这一段会话上先后发生的每一种更新。
 * 变体的字段照 ACP v2 的 `session/update`，将来做适配时一一对上。
 */
import { z } from "zod";

import { AgentError } from "@ai-zen/agents-core";
import type { AgentNS } from "@ai-zen/agents-core";

import { noticeRowSchema } from "../notice/records.js";
import type { Session } from "./Session.js";

/** 这一轮为什么停下；取值照 ACP。`cancelled` 来自被中止的那一轮：它的 `finish_reason` 就是这一格 */
export const stopReasonSchema = z.enum([
  "end_turn",
  "max_tokens",
  "max_turn_requests",
  "refusal",
  "cancelled",
  "error",
]);

/** 一个内容块；这一笔只产文本块 */
export const textBlockSchema = z.object({ type: z.literal("text"), text: z.string() });

/** 失败那一片的两格：码给分支用，句子给人读 */
const errorSchema = z.object({ code: z.string(), message: z.string() });

export type OnlineBlock = z.infer<typeof textBlockSchema>;
type SessionError = z.infer<typeof errorSchema>;

/**
 * 内核的块换成线上那一片。这一笔线上只有文本块：图片块的线上形状要等素材域那一笔才定得下来。
 * 这里会出什么错：不认得的块直接滤掉，客户端收到的流看着完整，那一张图却一个字都没有。
 */
function onlineBlock(block: AgentNS.ContentBlock): OnlineBlock {
  if (block.type !== "text") {
    throw new AgentError(
      "asset-unsupported",
      `Cannot send ${block.type} content online: the asset domain is not moved, this stream carries text blocks only`,
    );
  }
  return { type: "text", text: block.text };
}

/** 一整条消息的正文换成线上的那一片：读历史与发更新走的是同一份换算 */
export function onlineBlocks(blocks: readonly AgentNS.ContentBlock[]): OnlineBlock[] {
  return blocks.map(onlineBlock);
}

/**
 * 一条更新：`sessionUpdate` 那一格是变体的标识。
 * 这里会出什么错：三个变体各发一条过程，客户端就按三张表分派；再加一个变体要再加一条订阅，
 * 而它们讲的本来是同一段会话上先后发生的事，先后顺序在三条流之间拼不回来。
 */
export const sessionUpdateSchema = z.discriminatedUnion("sessionUpdate", [
  z.object({
    sessionUpdate: z.literal("user_message"),
    messageId: z.string(),
    content: z.array(textBlockSchema),
  }),
  z.object({
    sessionUpdate: z.literal("agent_message_chunk"),
    messageId: z.string(),
    content: textBlockSchema,
  }),
  z.object({
    sessionUpdate: z.literal("agent_message"),
    messageId: z.string(),
    content: z.array(textBlockSchema),
  }),
  z.object({
    sessionUpdate: z.literal("state_update"),
    state: z.enum(["running", "idle"]),
    stopReason: stopReasonSchema.optional(),
    /** 只有错着收场的那一片才带：这一条为什么没跑完 */
    error: errorSchema.optional(),
  }),
  /**
   * 撤回：那一条与它之后的全部消息已经没了，客户端把那几行去掉。
   * 名字带下划线前缀是 ACP 给实现自留的扩展位：不认识这个值的对端按自己的规则忽略它，
   * 而不是把整条流当成坏帧。
   * 这里会出什么错：用没前缀的名字，那一片在 ACP 那一侧就是一个没定义过的变体，
   * 对端要么报错、要么整个订阅作废。
   */
  z.object({
    sessionUpdate: z.literal("_message_removed"),
    /** 被撤的那一条：这些行从哪里开始不要了 */
    messageId: z.string(),
    /** 一起没掉的条数：被撤那条与它之后的全部 */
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
 * 方言回来的结束原因折成 ACP 那六个取值。
 * 这里会出什么错：把 `finish_reason` 原样交出去，客户端认得的只有自己那几格，`length` 落进兜底分支，
 * 「被截断」看起来就与「说完了」一样；中止那一轮若不认 `cancelled`，用户点了停止而线上报的是
 * 「说完了」。
 */
function stopReasonOf(finishReason: string | undefined): StopReason {
  if (finishReason === "length") return "max_tokens";
  if (finishReason === "content_filter") return "refusal";
  if (finishReason === "cancelled") return "cancelled";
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
 * 一条 `session.update` 的流：挂在这一段会话的活物上，收它身上发生的每一件，翻成线上的片。
 *
 * 订阅本身不起执行：一段会话只有一趟外循环（在活物里），几条订阅挂上去各自收到同一批片。
 * 收尾只有两种：会话被关掉，或者订阅方断开。
 * 这里会出什么错：订阅自己起一趟执行，两条订阅就是两趟外循环抢同一个队列，后挂的那条永远
 * 等不到这一段的尾。
 */
export async function* sessionUpdates(
  session: Session,
  sessionId: string,
): AsyncIterable<SessionUpdateFrame> {
  const agent = session.agent;
  const queue: SessionUpdateFrame[] = [];
  let notify: (() => void) | undefined;
  let closed = false;
  /** 最近一次定稿给出的结束原因：轮与轮之间那一片 `idle` 要带上它 */
  let stopReason: StopReason | undefined;
  /** 已经交出去的那一格状态；undefined 表示还没有交过 */
  let reported: "running" | "idle" | undefined;

  const wakeUp = (): void => {
    const once = notify;
    notify = undefined;
    once?.();
  };

  const send = (update: SessionUpdate): void => {
    queue.push({ sessionId, update });
    wakeUp();
  };

  const sendRunning = (): void => {
    if (reported === "running") return;
    reported = "running";
    send({ sessionUpdate: "state_update", state: "running" });
  };

  /**
   * `idle` 那一片：订阅挂上来时是快照，之后每一条排队条目跑完一次。
   * 这里会出什么错：两条排队条目连着跑却不在中间发这一片，线上就没有轮与轮的分界，
   * 客户端把后一段的片拼进前面那条消息。
   */
  const sendIdle = (reason: StopReason | undefined, error?: SessionError): void => {
    if (reported === "idle") return;
    reported = "idle";
    if (error !== undefined) {
      send({ sessionUpdate: "state_update", state: "idle", stopReason: "error", error });
      return;
    }
    send({ sessionUpdate: "state_update", state: "idle", stopReason: reason });
  };

  const offDelta = agent.onDelta((messageId, delta) => {
    // 只有 role 的片没有正文：交出去，客户端会先画一个空块再被后面覆盖
    if (delta.content === undefined) return;
    send({
      sessionUpdate: "agent_message_chunk",
      messageId,
      content: onlineBlock(delta.content),
    });
  });

  const offMessage = agent.onMessage((message, phase) => {
    // 新建那一次正文还是空的：交出去等于让客户端先画一条空消息再被定稿覆盖
    if (phase === "created") return;
    // 用户说的那一句插进历史就定稿，它的变体与回话靠 `sessionUpdate` 的值分开
    if (message.role === "user") {
      send({
        sessionUpdate: "user_message",
        messageId: message.id,
        content: onlineBlocks(message.content),
      });
      return;
    }
    stopReason = stopReasonOf(message.finish_reason);
    send({
      sessionUpdate: "agent_message",
      messageId: message.id,
      content: onlineBlocks(message.content),
    });
  });

  /**
   * 只有真的开跑才是线上的 `running`：排队区里还压着话不算在跑 —— 那一段的边界要留出一条
   * `idle` 来，`pending` 若也折成 running，两条排队条目之间就一条边界都没有。
   */
  const offState = agent.onState((state) => {
    if (state === "working") sendRunning();
  });

  const offTurn = session.onTurnEnded((failure) => {
    if (failure === undefined) {
      sendIdle(stopReason ?? "end_turn");
      return;
    }
    // 错着收场也是这一条跑完了：发一片带原因的 idle，流接着开，等下一句
    sendIdle("error", errorOf(failure));
  });

  const offClosed = session.onClosed(() => {
    closed = true;
    wakeUp();
  });

  /** 会话自己报的一片（撤回）：不经过执行体的钩子，直接进这一条流 */
  const offUpdate = session.onUpdate((update) => send(update));

  /**
   * 快照：订阅挂上来的这一刻，这一段会话可能正在跑，也可能刚从一轮里停下来。
   * 不先报一次，客户端要等到下一次状态真的变了才知道现在是 running 还是 idle —— 那一等可能是
   * 整轮执行，界面上表现为「发出去了，一直没有动静」。
   */
  if (agent.state === "working") sendRunning();
  else sendIdle(undefined);

  try {
    for (;;) {
      const next = queue.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      if (closed) break;
      await new Promise<void>((resolve) => {
        notify = resolve;
        // 挂上等待之后再查一次：检查与挂等待之间交出来的那一片，叫醒的人是还不存在的
        if (queue.length > 0 || closed) wakeUp();
      });
    }
  } finally {
    offDelta();
    offMessage();
    offState();
    offTurn();
    offClosed();
    offUpdate();
  }
}
