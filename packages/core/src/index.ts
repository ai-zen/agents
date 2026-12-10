/** 内核的公开出口：执行体、模型契约、工具端口、消息、增量与拼装规则。 */
export { Agent } from "./Agent.js";
export type { AgentDeps } from "./Agent.js";
export { AgentError } from "./AgentError.js";
export { AgentNS } from "./AgentNS.js";
export { DENIABLE_HOOKS } from "./Hooks.js";
export type {
  AgentHooks,
  HookContext,
  HookDenial,
  HookName,
  HookResult,
  InnerLoopHookContext,
  LifecycleHookContext,
  StageName,
  SubAgentHookContext,
  ToolHookContext,
} from "./Hooks.js";
export { Message, newMessageId } from "./Message.js";
export { inboxMessage, inboxNote, textEntry } from "./Inbox.js";
export { Model } from "./Model.js";
export type { ChatRequest, ModelDeclaration } from "./Model.js";
export type { Tool } from "./Tool.js";
export type { AgentContext, ToolCallContext } from "./ToolCallContext.js";
export { applyChunk } from "./applyChunk.js";
