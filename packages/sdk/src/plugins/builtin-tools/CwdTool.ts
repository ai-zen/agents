/** `cwd`：这段会话在哪一个目录里工作。 */
import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

/**
 * 回答的是**这一段会话**所在的那个目录，不是宿主进程的当前目录：一台宿主上同时开着几个项目。
 * 参数是空的，模型不需要猜任何东西。
 */
export class CwdTool implements Tool {
  readonly name = "cwd";
  readonly description =
    "Get the current working directory of this session: the project directory its commands run in";
  readonly parameters = {
    type: "object",
    properties: {},
    required: [],
    additionalProperties: false,
  };

  async call(_input: unknown, ctx: ToolCallContext): Promise<string> {
    return ctx.cwd;
  }
}
