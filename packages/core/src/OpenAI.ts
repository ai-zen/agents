import { AgentError } from "./AgentError.js";
import { AgentNS } from "./AgentNS.js";
import { Model, type ChatRequest, type ModelDeclaration } from "./Model.js";

export interface OpenAIChatCompletions {
  create(
    body: Record<string, unknown>,
    options?: { readonly signal?: AbortSignal },
  ): Promise<AsyncIterable<unknown>>;
}

export interface OpenAIClient {
  readonly chat: { readonly completions: OpenAIChatCompletions };
}

export interface FromOpenAIOptions {
  readonly model: string;
  readonly id?: string;
  readonly declaration?: ModelDeclaration;
}

interface CallInit {
  readonly signal?: AbortSignal;
  readonly onopen?: () => void;
}

const DEFAULT_DECLARATION: ModelDeclaration = { input: ["text"], tools: true };

export function fromOpenAI(client: OpenAIClient, options: FromOpenAIOptions): Model {
  return new OpenAIModel(client, options);
}

class OpenAIModel extends Model<CallInit> {
  readonly id: string;
  readonly declaration: ModelDeclaration;

  private readonly client: OpenAIClient;
  private readonly wireModel: string;

  constructor(client: OpenAIClient, options: FromOpenAIOptions) {
    super();
    this.id = options.id ?? options.model;
    this.declaration = options.declaration ?? DEFAULT_DECLARATION;
    this.client = client;
    this.wireModel = options.model;
  }

  protected formatBody(request: ChatRequest): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: this.wireModel,
      messages: request.messages.map(wireMessage),
      stream: true,
      stream_options: { include_usage: true },
    };
    if (request.tools.length > 0) body.tools = request.tools;
    const params = request.params;
    if (params.maxOutputTokens !== undefined) body.max_tokens = params.maxOutputTokens;
    if (params.temperature !== undefined) body.temperature = params.temperature;
    if (params.stop !== undefined) body.stop = params.stop;
    if (params.reasoningLevel !== undefined && params.reasoningLevel !== "off") {
      body.reasoning_effort = params.reasoningLevel;
    }
    return body;
  }

  protected async post(body: unknown, init?: CallInit): Promise<AsyncIterable<unknown>> {
    const options = init?.signal === undefined ? undefined : { signal: init.signal };
    return await this.client.chat.completions.create(body as Record<string, unknown>, options);
  }

  protected async *formatStream(stream: AsyncIterable<unknown>): AsyncIterable<AgentNS.Delta> {
    for await (const chunk of stream) {
      const delta = wireDeltaOf(chunk);
      if (delta !== undefined) yield delta;
    }
  }

  protected formatError(error: unknown, code: "request-failed"): AgentError {
    const message = error instanceof Error ? error.message : String(error);
    return new AgentError(code, message, { cause: error });
  }
}

interface WireToolCall {
  index?: number;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

interface WireChunk {
  choices?: {
    delta?: {
      content?: string | null;
      role?: string | null;
      tool_calls?: WireToolCall[];
      reasoning_content?: string | null;
    };
    finish_reason?: string | null;
  }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  } | null;
}

function wireMessage(message: AgentNS.Message): Record<string, unknown> {
  const wire: Record<string, unknown> = { role: message.role };
  if (message.content !== undefined) wire.content = wireContent(message.content);
  if (message.tool_calls !== undefined && message.tool_calls.length > 0) {
    wire.tool_calls = message.tool_calls.map((call) => ({
      id: call.id ?? "",
      type: call.type ?? "function",
      function: {
        name: call.function?.name ?? "",
        arguments: call.function?.arguments ?? "",
      },
    }));
  }
  if (message.tool_call_id !== undefined) wire.tool_call_id = message.tool_call_id;
  if (message.name !== undefined) wire.name = message.name;
  return wire;
}

function wireContent(content: AgentNS.MessageContent): unknown {
  if (typeof content === "string") return content;
  const blocks: unknown[] = [];
  for (const section of content) {
    if (section.type === "text") blocks.push({ type: "text", text: section.text });
    else if (section.type === "image_url") blocks.push({ type: "image_url", image_url: section.image_url });
    else if (section.type === "file") {
      blocks.push({
        type: "file",
        ...(section.file_id === undefined ? {} : { file_id: section.file_id }),
        ...(section.file_data === undefined ? {} : { file_data: section.file_data }),
        ...(section.filename === undefined ? {} : { filename: section.filename }),
      });
    } else {
      throw new AgentError(
        "asset-unsupported",
        `image section "${section.assetId}" has no URL: pass an image_url section instead`,
      );
    }
  }
  return blocks;
}

function wireDeltaOf(raw: unknown): AgentNS.Delta | undefined {
  const chunk = raw as WireChunk;
  const delta: AgentNS.Delta = {};
  const choice = chunk.choices?.[0];

  const content = choice?.delta?.content;
  if (typeof content === "string" && content !== "") delta.content = content;

  const role = choice?.delta?.role;
  if (typeof role === "string" && isRole(role)) delta.role = role;

  const calls = choice?.delta?.tool_calls;
  if (Array.isArray(calls) && calls.length > 0) {
    delta.tool_calls = calls.map((call) => {
      const one: AgentNS.ToolCall = {};
      if (typeof call.index === "number") one.index = call.index;
      if (typeof call.id === "string" && call.id !== "") one.id = call.id;
      if (typeof call.type === "string" && call.type !== "") one.type = call.type;
      const name = call.function?.name;
      const args = call.function?.arguments;
      if (name !== undefined || args !== undefined) {
        one.function = {
          ...(name === undefined ? {} : { name }),
          ...(args === undefined ? {} : { arguments: args }),
        };
      }
      return one;
    });
  }

  const reasoning = choice?.delta?.reasoning_content;
  if (typeof reasoning === "string" && reasoning !== "") delta.reasoning = { text: reasoning };

  const finish = choice?.finish_reason;
  if (typeof finish === "string" && finish !== "") delta.finish_reason = finishReasonOf(finish);

  const usage = chunk.usage;
  if (
    usage !== null &&
    usage !== undefined &&
    typeof usage.prompt_tokens === "number" &&
    typeof usage.completion_tokens === "number" &&
    typeof usage.total_tokens === "number"
  ) {
    delta.usage = {
      prompt_tokens: usage.prompt_tokens,
      completion_tokens: usage.completion_tokens,
      total_tokens: usage.total_tokens,
    };
  }

  return Object.keys(delta).length > 0 ? delta : undefined;
}

function finishReasonOf(reason: string): AgentNS.FinishReason {
  switch (reason) {
    case "stop":
      return AgentNS.FinishReason.Stop;
    case "length":
      return AgentNS.FinishReason.Length;
    case "content_filter":
      return AgentNS.FinishReason.ContentFilter;
    case "function_call":
      return AgentNS.FinishReason.FunctionCall;
    case "tool_calls":
      return AgentNS.FinishReason.ToolCalls;
    default:
      throw new AgentError("stream-failed", `unknown finish_reason "${reason}"`);
  }
}

function isRole(value: string): value is AgentNS.Role {
  return value === "system" || value === "user" || value === "assistant" || value === "tool";
}

