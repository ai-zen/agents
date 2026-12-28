import type { AgentError } from "./AgentError.js";

export namespace AgentNS {
  export enum Role {
    Unknown = "unknown",
    System = "system",
    User = "user",
    Assistant = "assistant",
    Function = "function",
    Tool = "tool",
  }

  export enum MessageStatus {
    Unknown = "unknown",
    Pending = "pending",
    Completed = "completed",
    Error = "error",
    Aborted = "abort",
    Writing = "writing",
  }

  export enum FinishReason {
    Unknown = "unknown",
    Stop = "stop",
    Length = "length",
    ContentFilter = "content_filter",
    FunctionCall = "function_call",
    ToolCalls = "tool_calls",
  }

  export interface FunctionCall {
    arguments?: string;
    name?: string;
  }

  export interface ToolCall {
    index?: number;
    id?: string;
    type?: string;
    function?: FunctionCall;
  }

  export interface ImageUrlContentSection {
    index?: number;
    type: "image_url";
    image_url: {
      url: string;

      detail?: "low" | "high" | "original" | "auto";
    };
  }

  export interface TextContentSection {
    index?: number;
    type: "text";
    text: string;
  }

  export interface AssetImageSection {
    index?: number;
    type: "image";

    asset_id: string;
    mime_type?: string;

    width?: number;
    height?: number;

    label?: string;
  }

  export interface FileContentSection {
    index?: number;
    type: "file";
    file_id?: string;
    file_data?: string;
    filename?: string;
  }

  export type MessageContentSection =
    ImageUrlContentSection | TextContentSection | FileContentSection | AssetImageSection;

  export type MessageContent = string | MessageContentSection[];

  export type ContentBlock = TextContentSection | AssetImageSection;

  export type ToolResult = string | readonly MessageContentSection[];

  export interface Reasoning {
    text?: string;
    receipts?: ReasoningReceipt[];
  }

  export type ReasoningReceipt = Record<string, unknown>;

  export interface Message {
    id: string;

    created_at: number;
    name?: string;
    content?: MessageContent;
    function_call?: FunctionCall;
    tool_call_id?: string;
    tool_calls?: ToolCall[];

    model_id?: string;

    reasoning?: Reasoning;
    role: Role;
    status?: MessageStatus;
    finish_reason?: FinishReason;

    usage?: Usage;
    hidden?: boolean;
    omit?: boolean;

    source?: MessageSource;

    error?: AgentError;
  }

  export type MessageSource =
    { kind: "user" } | { kind: "agent"; label: string } | { kind: "system"; label: string };

  export interface InboxEntryWithContent {
    message_id?: string;

    created_at: number;

    priority: "high" | "low";
    source: MessageSource;

    content: MessageContent;
  }

  export interface InboxKey {
    created_at: number;
    priority: "low";
    content?: undefined;
  }

  export type InboxEntry = InboxEntryWithContent | InboxKey;

  export type InboxInput =
    | MessageContent
    | (Omit<InboxEntryWithContent, "message_id" | "created_at"> & { message_id?: string })
    | { content?: undefined };

  export const AGENT_STATES = ["working", "pending", "idle"] as const;

  export type AgentState = (typeof AGENT_STATES)[number];

  export type AgentLifetime = "resident" | "one-shot";

  export interface Delta {
    name?: string;
    content?: MessageContent;
    function_call?: FunctionCall;
    tool_call_id?: string;
    tool_calls?: ToolCall[];

    reasoning?: Reasoning;
    role?: Role;
    status?: MessageStatus;
    finish_reason?: FinishReason;
    hidden?: boolean;
    omit?: boolean;

    usage?: Usage;
  }

  export interface Usage {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;

    cached_tokens?: number;

    cache_write_tokens?: number;

    reasoning_tokens?: number;
  }

  export interface FunctionDefine {
    name: string;
    description: string;
    strict?: boolean;
    parameters: ToolParameters;
  }

  export type ToolParameters = Record<string, unknown>;

  export interface ToolDefine {
    type: "function";
    function: FunctionDefine;
  }
}
