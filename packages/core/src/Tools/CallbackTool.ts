import { AgentNS } from "../AgentNS.js";
import { Tool } from "../Tool.js";
import { ToolCallContext } from "../ToolCallContext.js";

/**
 * 用函数拼一把工具：声明那三格原样收下，执行交给 `callback`。
 * 回调拿到的是解析好的参数与完整 ctx（要 agent / signal / 那条工具调用都不必另存闭包）。
 */
export class CallbackTool implements Tool {
  readonly name: string;
  readonly description: string;
  readonly parameters: AgentNS.FunctionDefine["parameters"];
  callback?: (parsedArgs: any, ctx: ToolCallContext) => any;

  constructor(options: {
    function: AgentNS.FunctionDefine;
    callback: (parsedArgs: any, ctx: ToolCallContext) => any;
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
