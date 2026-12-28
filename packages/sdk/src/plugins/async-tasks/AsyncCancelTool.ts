import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import type { DomainName } from "../workspace/Sources.js";
import { objectArg, stringArg } from "../builtin-tools/args.js";
import type { AsyncTasks } from "./AsyncTasks.js";
import { ASYNC_CANCEL_TOOL } from "./names.js";

export class AsyncCancelTool implements Tool {
  readonly name = ASYNC_CANCEL_TOOL;
  readonly description =
    "Cancel a task started by async_exec or async_timeout: a running command is killed with " +
    "everything it started, a timer is cleared. Answers whether the task was still running; a " +
    "task that already finished, an unknown id, or one that belongs to another session answers " +
    "false.";
  readonly parameters = {
    type: "object",
    properties: {
      task_id: {
        type: "string",
        description: 'The task id a tool returned, for example "async_exec-1".',
      },
    },
    required: ["task_id"],
    additionalProperties: false,
  };

  readonly requires: DomainName = "asyncTasks";

  constructor(private readonly tasks: AsyncTasks) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const task_id = stringArg(args, "task_id");
    if (task_id === undefined || task_id === "") {
      return `${ASYNC_CANCEL_TOOL} expects "task_id" to be a non-empty string, got ${JSON.stringify(args.task_id)}`;
    }

    return JSON.stringify({ task_id, cancelled: this.tasks.cancel(task_id, ctx.session_id) });
  }
}
