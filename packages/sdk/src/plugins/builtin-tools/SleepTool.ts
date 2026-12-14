/** `sleep`：等一会儿。 */
import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import { numberArg, objectArg } from "./args.js";

/** 一次等多久的上限（毫秒）。再长就不是「等一等」，而是把这一段会话挂在一个不会来的事情上 */
const MAX_WAIT_MS = 300_000;

/**
 * 被中止时提前交回 `aborted: true`，而不是等够时间再说一句「其实早就停了」。
 * 超过 {@link MAX_WAIT_MS} 直接拒：不给一个「成功但没睡够」的结果 —— 那种结果模型没法分辨。
 */
export class SleepTool implements Tool {
  readonly name = "sleep";
  readonly description =
    "Wait for the specified time in milliseconds. Use it when a delay is needed, for example to wait for another operation to finish or to space out actions. Note: long waits slow down responses; keep it at or below 30000 milliseconds (30 seconds).";
  readonly parameters = {
    type: "object",
    properties: {
      ms: {
        type: "number",
        description:
          "Milliseconds to wait (1 second = 1000 milliseconds). Values above 30000 (30 seconds) are not recommended.",
      },
    },
    required: ["ms"],
    additionalProperties: false,
  };

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const ms = numberArg(args, "ms");
    if (ms === undefined || ms < 0) {
      return JSON.stringify({ success: false, error: "ms must be a non-negative number" });
    }
    if (ms > MAX_WAIT_MS) {
      return JSON.stringify({
        success: false,
        error: `Wait time ${ms}ms is too long, keep it at or below ${MAX_WAIT_MS}ms (5 minutes). For longer waits, split them into shorter steps`,
      });
    }

    await wait(ms, ctx.signal);
    if (ctx.signal.aborted) {
      return JSON.stringify({ success: false, aborted: true, error: "Wait aborted" });
    }
    return JSON.stringify({
      success: true,
      aborted: false,
      waitedMs: ms,
      waitedSeconds: (ms / 1000).toFixed(1),
      message: `Waited ${ms}ms (${(ms / 1000).toFixed(1)} seconds)`,
    });
  }
}

/** 等到点或被中止，两者都是「这一次等待结束」；定时器一定要清掉，否则一个满额等待会把进程挂住 */
async function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort(): void {
      clearTimeout(timer);
      resolve();
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
