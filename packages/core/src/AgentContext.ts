import { AgentNS } from "./AgentNS.js";
import type { ChatParams, Model } from "./Model.js";
import { PickRequired } from "./Common.js";
import { Tool, type ToolDeclaration } from "./Tool.js";

import type { Agent } from "./Agent.js";
import { DEFAULT_ABORTED_REASON, type AbortedStrategy } from "./Aborted.js";
import { generateMessageId } from "./Message.js";

export interface UnknownToolContext {
  tool_call: AgentNS.ToolCall;

  available_tools: Tool[];

  agent: Agent;

  signal: AbortSignal;
}

export class AgentContext {
  id: string;

  cwd: string;

  session_id?: string;

  model: Model;

  params: ChatParams;
  messages: AgentNS.Message[];

  tools: Tool[];

  sent_tools: ToolDeclaration[];

  aborted_strategy: AbortedStrategy;

  aborted_reason: string;

  lifetime: AgentNS.AgentLifetime;

  new_message_id: () => string;

  constructor(options: PickRequired<AgentContext, "model">) {
    if (!options.model) throw new Error("AgentContext must have a model");
    this.model = options.model;
    this.params = options.params ?? {};
    this.lifetime = options.lifetime ?? "resident";
    this.new_message_id = options.new_message_id ?? generateMessageId;
    this.id = options.id ?? this.new_message_id();
    this.cwd = options.cwd ?? process.cwd();
    this.session_id = options.session_id;
    this.messages = options.messages ?? [];
    this.tools = options.tools ?? [];
    this.sent_tools = options.sent_tools ?? this.tools;
    this.aborted_strategy = options.aborted_strategy ?? "keep";
    this.aborted_reason = options.aborted_reason ?? DEFAULT_ABORTED_REASON;
  }

  append(message: AgentNS.Message) {
    this.messages.push(message);
    return message;
  }
}
