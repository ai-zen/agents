import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

import type { ToolDeps } from "./BuiltinSource.js";
import { objectArg, positiveArg, stringArg } from "./args.js";
import { commandOutputContent } from "./commandOutput.js";
import { runCommand } from "./commandRun.js";

export const MAX_EXEC_TIMEOUT_MS = 10_000;

export class ExecTool implements Tool {
  readonly name = "exec";
  readonly description =
    "Execute a shell command in the session's project directory and return its output and exit " +
    `code. A timeout in milliseconds is required and must not exceed ${MAX_EXEC_TIMEOUT_MS}; longer ` +
    "commands must be run with async_exec. Each call starts a new process, so a change of directory " +
    "does not carry over. On Windows the command runs in PowerShell (powershell.exe), not in cmd.exe.";
  readonly parameters = {
    type: "object",
    properties: {
      command: { type: "string", description: "Command to execute" },
      timeout: {
        type: "number",
        description: `Timeout in milliseconds (required), at most ${MAX_EXEC_TIMEOUT_MS}. The process is killed on timeout.`,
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
    if (timeout > MAX_EXEC_TIMEOUT_MS) {
      return `exec timeout must be at most ${MAX_EXEC_TIMEOUT_MS} ms (got ${timeout}): run longer commands with async_exec instead`;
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
      limit: this.deps.settings.scoped({ cwd: ctx.cwd }).max_tool_output,
    });
  }
}
