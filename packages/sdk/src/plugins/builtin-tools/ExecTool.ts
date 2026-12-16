/** `exec`：跑一条 shell 命令。 */
import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import type { ToolDeps } from "./BuiltinSource.js";
import { objectArg, positiveArg, stringArg } from "./args.js";
import { commandOutputContent } from "./commandOutput.js";
import { runCommand } from "./commandRun.js";

/**
 * 超时必填：一条跑不完的命令会把这一段会话一直卡在「正在工作」上，而模型没有别的办法叫停它。
 * 超时或被中止时收的是整个进程组（见 `runCommand`），不是只收 shell；`ctx.signal` 是用户点停止
 * 那一刻被 abort 的那一个。
 */
export class ExecTool implements Tool {
  readonly name = "exec";
  readonly description =
    "Execute a shell command. On Windows the command runs in PowerShell (powershell.exe), not in cmd.exe.";
  readonly parameters = {
    type: "object",
    properties: {
      command: { type: "string", description: "Command to execute" },
      timeout: {
        type: "number",
        description: "Timeout in milliseconds (required). The process is killed on timeout.",
      },
    },
    required: ["command", "timeout"],
    additionalProperties: false,
  };

  constructor(private readonly deps: ToolDeps) {}

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    const command = stringArg(args, "command");
    if (command === undefined) return 'exec expects "command" to be a string';
    const timeout = positiveArg(args, "timeout");
    if (timeout === undefined) {
      return `exec expects "timeout" to be a positive number of milliseconds, got ${JSON.stringify(args.timeout)}`;
    }

    const run = runCommand({
      command,
      cwd: ctx.cwd,
      timeoutMs: timeout,
      signal: ctx.signal,
    });
    const result = await run.result;
    return await commandOutputContent({
      tool: "exec",
      result,
      limit: this.deps.settings.maxToolOutput,
    });
  }
}
