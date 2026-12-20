import type { Tool, ToolCallContext } from "@ai-zen/agents-core";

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
