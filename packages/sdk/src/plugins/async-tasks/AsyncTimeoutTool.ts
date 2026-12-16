/** `async_timeout`：定时器，到点投一条消息回来。 */
import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import { numberArg, objectArg } from "../builtin-tools/args.js";
import type { AsyncTasks } from "./AsyncTasks.js";
import { ASYNC_TIMEOUT_TOOL } from "./names.js";

/**
 * 两件事与 `async_exec` 同一口径：没有可投的会话就**抛**（这把工具不该出现在没有收件人的形状上），
 * `ms` 不成立就**回一句话**、定时器一格都不排（`ACCEPTANCE.md` 6.25）。
 *
 * `ms` 没有上界：`ms` 长到 `setTimeout` 吃不下时由模块分段排（`AsyncTasks.timer`），对外仍是一次定时。
 * 那一句描述里写着「没有上界」，模型才敢排一次跨天的等待 —— 描述里说「最多多少」而实现能吃更长，
 * 模型就会去拆成几十次短等待，把一件一次能说完的事变成一串轮询。
 */
export class AsyncTimeoutTool implements Tool {
  readonly name = ASYNC_TIMEOUT_TOOL;
  readonly description =
    "Set a timer and return immediately: the message arrives later as a push into this session, " +
    "carrying the timer's id. Nothing checks a timer, so do not wait and do not poll. Use it when " +
    "the wait itself is the point: give another process a head start, or return to a value later. " +
    "No upper limit on ms.";
  readonly parameters = {
    type: "object",
    properties: {
      ms: {
        type: "number",
        description:
          "Milliseconds to wait before the message is delivered (a positive number, no upper limit).",
      },
    },
    required: ["ms"],
    additionalProperties: false,
  };
  /** 与 `async_exec` 同一格：没装后台任务这一模块，这把工具不进候选 */
  readonly requires = "tasks";

  constructor(private readonly tasks: AsyncTasks) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const ms = numberArg(args, "ms");
    if (ms === undefined || ms <= 0) {
      return `${ASYNC_TIMEOUT_TOOL} expects "ms" to be a positive number of milliseconds, got ${JSON.stringify(args.ms)}`;
    }

    const sessionId = ctx.sessionId;
    if (sessionId === undefined) {
      throw new Error(
        `${ASYNC_TIMEOUT_TOOL} needs a session to deliver its message to, and this call has none: ` +
          "an executor without an inbox (one-shot, sub-agent) can never take it back",
      );
    }

    const taskId = this.tasks.timer({ sessionId, agent: ctx.agent, ms });

    return JSON.stringify({
      started: true,
      taskId,
      ms,
      note: `The timer runs as task "${taskId}". Do not wait for it: the system will notify you in ${ms}ms. Nothing checks a timer, so do not poll.`,
    });
  }
}
