/**
 * 把「来了就回调」的 SSE 客户端驱动成一条可以 `for await` 的流。
 *
 * 重试一次都不做：聊天流重连会把同一段正文再吐一遍，用户看到的是答案里突然接上一段重复的话。
 * 所以 `onerror` 直接把错误抛出去，由这一层折成一句成品句子。
 * 这里会出什么错：把回调里的错误吞掉，调用方会看到一条「正常结束、但没有收尾帧」的流——
 * 半截答案被当成完整答案。
 */
import { fetchEventSource, type EventSourceMessage } from "@ai-zen/node-fetch-event-source";

import { AgentError } from "@ai-zen/agents-core";

import { describe } from "../shared/document.js";

export function eventsFrom(
  url: string,
  init: RequestInit & { signal?: AbortSignal },
): AsyncIterable<EventSourceMessage> {
  const queue: EventSourceMessage[] = [];
  let received = 0;
  let closed = false;
  let failure: unknown;
  let wake: (() => void) | undefined;

  const notify = (): void => {
    const once = wake;
    wake = undefined;
    once?.();
  };

  const settle = (cause?: unknown): void => {
    if (cause !== undefined && failure === undefined) failure = cause;
    closed = true;
    notify();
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
      if (response.ok) return;
      // 端点自己那句话通常已经说清是哪个参数不对，压成一行带出来比只报状态码有用
      const detail = (await response.text()).replace(/\s+/g, " ").trim().slice(0, 300);
      throw new AgentError(
        "request-failed",
        `Cannot read response: HTTP ${response.status}${detail === "" ? "" : ` ${detail}`}`,
      );
    },
    onmessage: (message) => {
      received += 1;
      queue.push(message);
      notify();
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
    for (;;) {
      const next = queue.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      if (closed) break;
      await new Promise<void>((resolve) => {
        wake = resolve;
        // 挂上等待之后再查一次：事情落在检查与挂等待之间时，叫醒的那个人还不存在
        if (queue.length > 0 || closed) notify();
      });
    }

    if (failure === undefined) {
      /**
       * 中止必须抛出去，哪怕这一侧看起来是「正常收完」：这一条流被掐掉时上层要知道这一轮没说完。
       * 上面那三个回调谁先到不由我们决定，`onclose` 可能先到并把它收成一个干净的结束——
       * 只看 `failure` 的话，被中止的一轮会被当成「答完了」，`finish_reason` 落成 `end_turn`。
       */
      if (init.signal?.aborted === true) {
        throw new AgentError("request-failed", `Cannot read stream from ${url}: it was aborted`);
      }
      return;
    }
    if (failure instanceof AgentError) throw failure;
    // 一片都没收到时的失败是「连不上」，收到过再失败是「流断了」，两句分开说
    if (received === 0) {
      throw new AgentError("request-failed", `Cannot reach ${url}: ${describe(failure)}`);
    }
    throw new AgentError("stream-failed", `Cannot read stream: ${describe(failure)}`, {
      cause: failure,
    });
  })();
}
