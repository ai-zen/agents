/**
 * 把「来了就回调」的 SSE 客户端驱动成一条可以 `for await` 的流。
 *
 * 重试一次都不做：聊天流重连会把同一段正文再吐一遍，用户看到的是答案里突然接上一段重复的话。
 * 所以 `onerror` 直接把错误抛出去，由这一层折成一句成品句子。
 * 这里会出什么错：把回调里的错误吞掉，调用方会看到一条「正常结束、但没有收尾帧」的流——
 * 半截答案被当成完整答案。
 */
import AsyncQueue from "@ai-zen/async-queue";
import {
  fetchEventSource,
  type EventSourceMessage,
  type FetchEventSourceInit,
} from "@ai-zen/node-fetch-event-source";

import { AgentError } from "@ai-zen/agents-core";

import { describe } from "../../app/document.js";

/**
 * `init` 就是 `fetchEventSource` 认的那一份，原样展开往下递（`headers` / `method` / `body` /
 * `openWhenHidden` / `fetch` 都在里面）。只有三个回调由这里接管 —— 它们驱动的是这条可迭代流本身。
 *
 * 「头到手」用库里本来就有的那一格 `onopen`：这里判完状态码之后再叫调用方那一份，所以调用方看到
 * 的永远是「受理了」那一刻，而不是「第一片正文到了」。
 */
export function eventsFrom(
  url: string,
  init: FetchEventSourceInit,
): AsyncIterable<EventSourceMessage> {
  const callerOnopen = init.onopen;
  // 回调 → `for await`：这件事用的是内核收信箱同一个队列（`@ai-zen/async-queue`），
  // 不再手写一份「push + 叫醒 + 关闸」
  const queue = new AsyncQueue<EventSourceMessage>();
  let received = 0;
  let failure: unknown;

  /**
   * 收场只有一处：记下第一个原因，再宣告「以后没有新货了」。迭代器把存量交完之后自己收尾。
   */
  const settle = (cause?: unknown): void => {
    if (cause !== undefined && failure === undefined) failure = cause;
    queue.done();
  };

  /**
   * 中止要自己盯着：这个库在 `signal` 中止时既不调 `onclose` 也不调 `onerror`，只让那一趟的连接
   * 自己断掉。不听住这一格，`for await` 会一直挂在那里等下一片——而中止之后永远没有下一片了。
   * 这里会出什么错：收尾片永远发不出去，客户端看到的是一次「点了停止、界面还显示在跑」。
   */
  const signal = init.signal;
  const aborted = (): void => settle(new Error("Aborted"));
  if (signal?.aborted === true) aborted();
  else signal?.addEventListener("abort", aborted, { once: true });

  void fetchEventSource(url, {
    ...init,
    onopen: async (response) => {
      if (!response.ok) {
        // 端点自己那句话通常已经说清是哪个参数不对，压成一行带出来比只报状态码有用
        const detail = (await response.text()).replace(/\s+/g, " ").trim().slice(0, 300);
        throw new AgentError(
          "request-failed",
          `读不出端点的回话：HTTP ${response.status}${detail === "" ? "" : ` ${detail}`}`,
        );
      }
      // 头到手、状态码也过了：服务端受理了、流开了。第一片正文可能还要等很久（推理模型先想
      // 几十秒），所以这件事只能在这里报，不能等第一片
      await callerOnopen?.(response);
    },
    onmessage: (message) => {
      received += 1;
      queue.push(message);
    },
    onclose: () => settle(),
    onerror: (cause) => {
      throw cause;
    },
  }).then(
    () => settle(),
    (cause: unknown) => settle(cause),
  );

  return (async function* () {
    for await (const message of queue) yield message;

    if (failure === undefined) {
      /**
       * 中止必须抛出去，哪怕这一侧看起来是「正常收完」：这一条流被掐掉时上层要知道这一轮没说完。
       * 上面那三个回调谁先到不由我们决定，`onclose` 可能先到并把它收成一个干净的结束——
       * 只看 `failure` 的话，被中止的一轮会被当成「答完了」，`finish_reason` 落成 `end_turn`。
       */
      if (init.signal?.aborted === true) {
        throw new AgentError("request-failed", `读不了「${url}」这一条流：它被中止了`);
      }
      return;
    }
    if (failure instanceof AgentError) throw failure;
    // 一片都没收到时的失败是「连不上」，收到过再失败是「流断了」，两句分开说
    if (received === 0) {
      throw new AgentError("request-failed", `连不上「${url}」：${describe(failure)}`);
    }
    throw new AgentError("stream-failed", `读不了这条流：${describe(failure)}`, {
      cause: failure,
    });
  })();
}
