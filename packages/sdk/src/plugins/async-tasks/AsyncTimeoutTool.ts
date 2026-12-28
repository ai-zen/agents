import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import type { DomainName } from "../workspace/Sources.js";
import { numberArg, objectArg, stringArg } from "../builtin-tools/args.js";
import type { AsyncTasks } from "./AsyncTasks.js";
import { ASYNC_TIMEOUT_TOOL } from "./names.js";

export class AsyncTimeoutTool implements Tool {
  readonly name = ASYNC_TIMEOUT_TOOL;
  readonly description =
    "Set a timer and return immediately: the message arrives later as a push into this session, " +
    "carrying the timer's id and its label. Nothing checks a timer, so do not wait and do not poll. " +
    "Use it when the wait itself is the point: give another process a head start, or return to a " +
    "value later. No upper limit on ms. Cancel a timer with async_cancel.";
  readonly parameters = {
    type: "object",
    properties: {
      ms: {
        type: "number",
        description:
          "Milliseconds to wait before the message is delivered (a positive number, no upper limit).",
      },
      label: {
        type: ["string", "null"],
        description:
          "Optional label: comes back in the message when the timer fires (null means none).",
      },
    },
    required: ["ms", "label"],
    additionalProperties: false,
  };

  readonly requires: DomainName = "asyncTasks";

  constructor(private readonly tasks: AsyncTasks) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const ms = numberArg(args, "ms");
    if (ms === undefined || ms <= 0) {
      return `${ASYNC_TIMEOUT_TOOL} expects "ms" to be a positive number of milliseconds, got ${JSON.stringify(args.ms)}`;
    }

    const given = args.label;
    const label = given === null || given === undefined ? undefined : stringArg(args, "label");
    if (given !== null && given !== undefined && label === undefined) {
      return `${ASYNC_TIMEOUT_TOOL} expects "label" to be a string when given, got ${JSON.stringify(given)}`;
    }

    const session_id = ctx.session_id;
    if (session_id === undefined) {
      throw new Error(
        `${ASYNC_TIMEOUT_TOOL} needs a session to deliver its message to, and this call has none: ` +
          "an executor without an inbox (one-shot) can never take it back",
      );
    }

    const task_id = this.tasks.timer({ session_id, agent: ctx.agent, ms, label });

    return JSON.stringify({
      started: true,
      task_id,
      ms,
      ...(label === undefined ? {} : { label }),
      note: `The timer runs as task "${task_id}". Do not wait for it: the system will notify you in ${ms}ms. Nothing checks a timer, so do not poll.`,
    });
  }
}
