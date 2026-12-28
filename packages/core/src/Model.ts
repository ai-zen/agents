import { AgentError } from "./AgentError.js";
import type { AgentNS } from "./AgentNS.js";

export const REASONING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export type ReasoningLevel = (typeof REASONING_LEVELS)[number];

export interface ChatParams {
  max_output_tokens?: number;

  reasoning_level?: ReasoningLevel;
  temperature?: number;
  stop?: string[];
}

export interface ChatRequest {
  params: ChatParams;

  messages: readonly AgentNS.Message[];
  tools: readonly AgentNS.ToolDefine[];
}

export interface ModelDeclaration {
  context_window?: number;

  max_output_tokens?: number;

  input: ("text" | "image" | "file")[];

  tools: boolean;

  reasoning?: { levels: ReasoningLevel[] };

  reasoning_visibility?: "text" | "summary" | "encrypted";
}

export abstract class Model<Init = object> {
  abstract readonly id: string;

  abstract readonly declaration: ModelDeclaration;

  readonly endpoint_id?: string;

  async *run(request: ChatRequest, init?: Init): AsyncIterable<AgentNS.Delta> {
    const stream = await this.post(await this.formatBody(request), init);
    yield* this.formatStream(stream);
  }

  protected abstract formatBody(request: ChatRequest): unknown | Promise<unknown>;

  protected abstract post(body: unknown, init?: Init): Promise<AsyncIterable<unknown>>;

  protected abstract formatStream(stream: AsyncIterable<unknown>): AsyncIterable<AgentNS.Delta>;

  protected abstract formatError(error: unknown, code: "request-failed"): AgentError;
}
