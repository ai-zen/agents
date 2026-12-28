import { AgentNS } from "../AgentNS.js";
import { Tool } from "../Tool.js";
import { ToolCallContext } from "../ToolCallContext.js";

export class CallbackTool implements Tool {
  readonly name: string;
  readonly description: string;
  readonly parameters: AgentNS.FunctionDefine["parameters"];
  callback?: (parsed_args: any, ctx: ToolCallContext) => any;

  constructor(options: {
    function: AgentNS.FunctionDefine;
    callback: (parsed_args: any, ctx: ToolCallContext) => any;
  }) {
    this.name = options.function.name;
    this.description = options.function.description;
    this.parameters = options.function.parameters;
    this.callback = options.callback;
  }

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const result = this.callback === undefined ? undefined : await this.callback(input, ctx);
    if (typeof result === "string") return result;
    if (Array.isArray(result)) return result as AgentNS.ContentBlock[];
    return JSON.stringify(result) ?? "";
  }
}
