import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import type { DomainName } from "../workspace/Sources.js";
import { objectArg, positiveArg, stringArg } from "../builtin-tools/args.js";
import { resolveIn } from "../builtin-tools/resolve.js";
import type { AsyncTasks } from "./AsyncTasks.js";
import { ASYNC_EXEC_TOOL } from "./names.js";

export class AsyncExecTool implements Tool {
  readonly name = ASYNC_EXEC_TOOL;
  readonly description =
    "Run a shell command in the background and return immediately: the result arrives later as a " +
    "message pushed into this session. Nothing checks the task, so do not wait and do not poll. " +
    "Use it for long commands such as builds and test suites. On Windows the command runs in " +
    "PowerShell.";
  readonly parameters = {
    type: "object",
    properties: {
      command: {
        type: "string",
        description: "Command to execute (parsed and run by the shell)",
      },
      cwd: {
        type: ["string", "null"],
        description: "Working directory (null means the current working directory)",
      },
      timeout: {
        type: ["number", "null"],
        description:
          "Timeout in milliseconds (null means no timeout). When it fires, the command and " +
          "everything it started are ended, and the pushed result says the command was killed by the timeout.",
      },
    },
    required: ["command", "cwd", "timeout"],
    additionalProperties: false,
  };

  readonly requires: DomainName = "asyncTasks";

  constructor(private readonly tasks: AsyncTasks) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const command = stringArg(args, "command");
    if (command === undefined) return `${ASYNC_EXEC_TOOL} expects "command" to be a string`;

    const given = args.timeout;
    const timeout =
      given === null || given === undefined ? undefined : positiveArg(args, "timeout");
    if (given !== null && given !== undefined && timeout === undefined) {
      return `${ASYNC_EXEC_TOOL} expects "timeout" to be a positive number of milliseconds when given, got ${JSON.stringify(given)}`;
    }

    const session_id = ctx.session_id;
    if (session_id === undefined) {
      throw new Error(
        `${ASYNC_EXEC_TOOL} needs a session to deliver its result to, and this call has none: ` +
          "an executor without an inbox (one-shot) can never take it back",
      );
    }

    const relative = stringArg(args, "cwd");
    const task_id = this.tasks.exec({
      session_id,
      agent: ctx.agent,
      command,
      cwd: relative === undefined ? ctx.cwd : resolveIn(ctx.cwd, relative),
      ...(timeout === undefined ? {} : { timeoutMs: timeout }),
    });

    return JSON.stringify({
      started: true,
      task_id,
      command,
      ...(timeout === undefined ? {} : { timeout }),
      note: `The command runs in the background as task "${task_id}". Do not wait for it: the system will notify you by pushing its result into this session when the command ends. Nothing checks a background task, so do not poll.`,
    });
  }
}
