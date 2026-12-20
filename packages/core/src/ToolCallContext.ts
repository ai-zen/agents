import type { Agent } from "./Agent.js";
import { AgentNS } from "./AgentNS.js";
import type { Tool } from "./Tool.js";

export class ToolCallContext {

  agent: Agent;

  cwd: string;

  sessionId?: string;

  tool_call: AgentNS.ToolCall;

  tool?: Tool;

  parsedArgs: any;

  resultMessage: AgentNS.Message;

  parseError?: string;

  signal: AbortSignal;

  constructor(options: {
    agent: Agent;
    cwd: string;
    sessionId?: string;
    tool_call: AgentNS.ToolCall;
    tool?: Tool;
    resultMessage: AgentNS.Message;
    signal: AbortSignal;
  }) {
    this.agent = options.agent;
    this.cwd = options.cwd;
    this.sessionId = options.sessionId;
    this.tool_call = options.tool_call;
    this.tool = options.tool;
    this.resultMessage = options.resultMessage;
    this.signal = options.signal;

    const functionCall = this.tool_call.function;
    if (functionCall?.arguments) {
      try {
        this.parsedArgs = JSON.parse(functionCall.arguments);
      } catch (e: any) {
        this.parsedArgs = undefined;
        this.parseError = e?.message;
      }
    }
  }
}
