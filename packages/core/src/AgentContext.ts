import { AgentNS } from "./AgentNS.js";
import type { ChatParams, Model } from "./Model.js";
import { PickRequired } from "./Common.js";
import { Tool, type ToolDeclaration } from "./Tool.js";

import type { Agent } from "./Agent.js";
import {
  DEFAULT_ABORTED_TOOL_ROUND_REASON,
  type AbortedToolRoundStrategy,
} from "./AbortedToolRounds.js";
import { type AbortedMessageStrategy } from "./AbortedMessages.js";
import { generateMessageId } from "./Message.js";

export interface UnknownToolContext {

  toolCall: AgentNS.ToolCall;

  availableTools: Tool[];

  agent: Agent;
}

export class AgentContext {

  id: string;

  cwd: string;

  sessionId?: string;

  model: Model;

  params: ChatParams;
  messages: AgentNS.Message[];

  tools: Tool[];

  sentTools: ToolDeclaration[];

  abortedToolRoundStrategy: AbortedToolRoundStrategy;

  abortedToolRoundReason: string;

  abortedMessageStrategy: AbortedMessageStrategy;

  lifetime: AgentNS.AgentLifetime;

  newMessageId: () => string;

  constructor(options: PickRequired<AgentContext, "model">) {
    if (!options.model) throw new Error("AgentContext must have a model");
    this.model = options.model;
    this.params = options.params ?? {};
    this.lifetime = options.lifetime ?? "resident";
    this.newMessageId = options.newMessageId ?? generateMessageId;
    this.id = options.id ?? this.newMessageId();
    this.cwd = options.cwd ?? process.cwd();
    this.sessionId = options.sessionId;
    this.messages = options.messages ?? [];
    this.tools = options.tools ?? [];
    this.sentTools = options.sentTools ?? this.tools;
    this.abortedToolRoundStrategy = options.abortedToolRoundStrategy ?? "fill";
    this.abortedToolRoundReason =
      options.abortedToolRoundReason ?? DEFAULT_ABORTED_TOOL_ROUND_REASON;
    this.abortedMessageStrategy = options.abortedMessageStrategy ?? "drop";
  }

  append(message: AgentNS.Message) {
    this.messages.push(message);
    return this.messages.at(-1)!;
  }
}
