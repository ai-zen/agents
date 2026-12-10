/**
 * 会话更新流：一条 `session.update` 装下这一段会话上先后发生的每一种更新。
 * 变体的字段照 ACP v2 的 `session/update`，将来做适配时一一对上。
 */
import { z } from "zod";

import { AgentError } from "@ai-zen/agents-core";
import type { Agent, AgentNS } from "@ai-zen/agents-core";

/** 这一轮为什么停下；取值照 ACP。`cancelled` 今天没有来源：这一笔没有取消 */
export const stopReasonSchema = z.enum([
  "end_turn",
  "max_tokens",
  "max_turn_requests",
  "refusal",
  "cancelled",
  "error",
]);

/** 一个内容块；这一笔只产文本块 */
const textBlockSchema = z.object({ type: z.literal("text"), text: z.string() });

type OnlineBlock = z.infer<typeof textBlockSchema>;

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

/**
 * 一条更新：`sessionUpdate` 那一格是变体的标识。
 * 这里会出什么错：三个变体各发一条过程，客户端就按三张表分派；再加一个变体要再加一条订阅，
 * 而它们讲的本来是同一段会话上先后发生的事，先后顺序在三条流之间拼不回来。
 */
export const sessionUpdateSchema = z.discriminatedUnion("sessionUpdate", [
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
 * 内核那一格报给线上的样子。
 * `pending`（还有输入没被取走）在这里并进 `running`：那是有活没干完，不是闲着。
 */
function onlineState(state: AgentNS.AgentState): "running" | "idle" {
  return state === "idle" ? "idle" : "running";
}

/**
 * 方言回来的结束原因折成 ACP 那六个取值。
 * 这里会出什么错：把 `finish_reason` 原样交出去，客户端认得的只有自己那几格，`length` 落进兜底分支，
 * 「被截断」看起来就与「说完了」一样。
 */
function stopReasonOf(finishReason: string | undefined): StopReason {
  if (finishReason === "length") return "max_tokens";
  if (finishReason === "content_filter") return "refusal";
  return "end_turn";
}

/**
 * 一条 `session.update` 的流：起这一趟执行，把它的每一片交出去，执行体收工即收尾。
 * 内核那三个口到这三个变体的翻译只在这一处。
 */
export async function* sessionUpdates(
  agent: Agent,
  sessionId: string,
): AsyncIterable<SessionUpdateFrame> {
  const queue: SessionUpdateFrame[] = [];
  let notify: (() => void) | undefined;
  let finished = false;
  let failure: unknown;
  /** 最近一次定稿给出的结束原因：`idle` 那一片要带上它 */
  let stopReason: StopReason | undefined;
  /** 已经交出去的那一格状态；undefined 表示还没有交过 */
  let reported: "running" | "idle" | undefined;
  /** 已经报过新建的消息 id：新建那一次不发，定稿那一次才发 */
  const drafts = new Set<string>();

  const wakeUp = (): void => {
    const once = notify;
    notify = undefined;
    once?.();
  };

  const send = (update: SessionUpdate): void => {
    queue.push({ sessionId, update });
    wakeUp();
  };

  const sendState = (state: "running" | "idle"): void => {
    if (state === reported) return;
    reported = state;
    // 结束原因只跟 idle 一起发：running 的时候讲「为什么停下来」讲的是另一次的事
    if (state === "idle" && stopReason !== undefined) {
      send({ sessionUpdate: "state_update", state, stopReason });
      return;
    }
    send({ sessionUpdate: "state_update", state });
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

  const offMessage = agent.onMessage((message) => {
    if (!drafts.has(message.id)) {
      drafts.add(message.id);
      // 新建那一次：正文还是空的，交出去等于让客户端先画一条空消息再被定稿覆盖
      return;
    }
    stopReason = stopReasonOf(message.finish_reason);
    send({
      sessionUpdate: "agent_message",
      messageId: message.id,
      content: message.content.map(onlineBlock),
    });
  });

  const offState = agent.onState((state) => {
    sendState(onlineState(state));
  });

  /**
   * 快照：订阅挂上来的这一刻，这一段会话可能已经在跑了，也可能刚跑完一轮。
   * 不先报一次，客户端要等到下一次状态真的变了才知道现在是 running 还是 idle —— 那一等可能是
   * 整轮执行，界面上表现为「发出去了，一直没有动静」。
   */
  sendState(onlineState(agent.state));

  void agent.runOnce().then(
    () => {
      finished = true;
      wakeUp();
    },
    (cause: unknown) => {
      failure = cause;
      finished = true;
      wakeUp();
    },
  );

  try {
    for (;;) {
      const next = queue.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      if (finished) break;
      await new Promise<void>((resolve) => {
        notify = resolve;
        // 挂上等待之后再查一次：检查与挂等待之间交出来的那一片，叫醒的人是还不存在的
        if (queue.length > 0 || finished) wakeUp();
      });
    }
  } finally {
    offDelta();
    offMessage();
    offState();
  }

  if (failure !== undefined) {
    // 收尾片：内核收工时已经把状态报成 idle，这一条带上原因，客户端才知道这一轮是错着停的。
    // 交出去之后再把错误抛给订阅方，顺序反了客户端就只看得到一个失败，收不到最后那条状态。
    yield {
      sessionId,
      update: { sessionUpdate: "state_update", state: "idle", stopReason: "error" },
    };
    throw failure;
  }
}
