/** `async_exec`：起一条命令就跑，结果将来投回这一段会话。 */
import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import { objectArg, positiveArg, stringArg } from "../builtin-tools/args.js";
import { resolveIn } from "../builtin-tools/resolve.js";
import type { AsyncTasks } from "./AsyncTasks.js";
import { ASYNC_EXEC_TOOL } from "./names.js";

/**
 * 三格参数照旧版写（`required` 三项、两格可 `null`）：`null` 是「没给」，不是「给了个空」。
 *
 * 工具是**无状态单例**（`TRD.md` §8）：目录从 `ToolCallContext` 取，依赖从根取 —— 这里手上那一格是
 * 模块服务本身（`app.tasks`），不是它替这一层算好的结果。
 *
 * 两个当场拒（`ACCEPTANCE.md` 6.24）：
 * - 没有可投的会话（上下文里没有 `sessionId`）：**抛**。这不是模型填错了什么，而是这把工具出现在了一个
 *   没有收件人的形状上 —— 一次性执行体的调用栈等不到这条结果（装配那一侧已经把它们摘掉了，
 *   `workspace/Assembly.ts` 的 `ONE_SHOT_EXCLUDED`）；
 * - `timeout` 给了却不是正数：**回一句话**，命令一条都不起。参数给法不对是模型能自己改的事，
 *   回一句话它才改得动（`builtin/args.ts` 的头一段）。
 */
export class AsyncExecTool implements Tool {
  readonly name = ASYNC_EXEC_TOOL;
  readonly description =
    "Run a shell command in the background and return immediately. Do not wait for it: this call is " +
    "over the moment it returns. The system will notify you when the command ends (it exits, its " +
    "timeout fires, or it fails to start) by pushing that command's output and exit status back into " +
    "this session as a new message; that notification is the only way the result arrives. So do not " +
    "wait and do not poll: nothing comes back while the command is still running. Use it for long " +
    "commands (builds, test suites, scripts) whose result is worth coming back to.";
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
          "Timeout in milliseconds (null means no timeout). When it fires the whole process group is " +
          "killed, and the pushed result says the command was killed by the timeout.",
      },
    },
    required: ["command", "cwd", "timeout"],
    additionalProperties: false,
  };
  /** 这一格由根上说了算：没装后台任务这一模块（`app.tasks` 不在），两把工具不进候选 */
  readonly requires = "tasks";

  constructor(private readonly tasks: AsyncTasks) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const command = stringArg(args, "command");
    if (command === undefined) return `${ASYNC_EXEC_TOOL} expects "command" to be a string`;

    // 严格模式下的「可选」是「必填但可以是 null」：`null` 与缺格都是「没给」
    const given = args.timeout;
    const timeout =
      given === null || given === undefined ? undefined : positiveArg(args, "timeout");
    if (given !== null && given !== undefined && timeout === undefined) {
      return `${ASYNC_EXEC_TOOL} expects "timeout" to be a positive number of milliseconds when given, got ${JSON.stringify(given)}`;
    }

    const sessionId = ctx.sessionId;
    if (sessionId === undefined) {
      throw new Error(
        `${ASYNC_EXEC_TOOL} needs a session to deliver its result to, and this call has none: ` +
          "an executor without an inbox (one-shot, sub-agent) can never take it back",
      );
    }

    const relative = stringArg(args, "cwd");
    const taskId = this.tasks.exec({
      sessionId,
      agent: ctx.agent,
      command,
      cwd: relative === undefined ? ctx.cwd : resolveIn(ctx.cwd, relative),
      ...(timeout === undefined ? {} : { timeoutMs: timeout }),
    });

    return JSON.stringify({
      started: true,
      taskId,
      command,
      ...(timeout === undefined ? {} : { timeout }),
      note: `The command runs in the background as task "${taskId}". Do not wait for it: the system will notify you by pushing its result into this session when the command ends. Nothing checks a background task, so do not poll.`,
    });
  }
}
