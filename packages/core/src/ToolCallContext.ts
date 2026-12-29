import type { Agent } from "./Agent.js";
import { AgentNS } from "./AgentNS.js";
import type { Tool } from "./Tool.js";

export class ToolCallContext {

  agent: Agent;

  cwd: string;

  session_id?: string;

  tool_call: AgentNS.ToolCall;

  tool?: Tool;

  parsed_args: any;

  result_message: AgentNS.Message;

  parse_error?: string;

  signal: AbortSignal;

  constructor(options: {
    agent: Agent;
    cwd: string;
    session_id?: string;
    tool_call: AgentNS.ToolCall;
    tool?: Tool;
    result_message: AgentNS.Message;
    signal: AbortSignal;
  }) {
    this.agent = options.agent;
    this.cwd = options.cwd;
    this.session_id = options.session_id;
    this.tool_call = options.tool_call;
    this.tool = options.tool;
    this.result_message = options.result_message;
    this.signal = options.signal;

    const functionCall = this.tool_call.function;
    if (functionCall?.arguments) {
      try {
        this.parsed_args = JSON.parse(functionCall.arguments);
      } catch (error) {
        this.parsed_args = undefined;
        this.parse_error = error instanceof Error ? error.message : String(error);
      }
    }
  }
}
