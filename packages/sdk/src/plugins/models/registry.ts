import type { ChatParams, Model, ReasoningLevel } from "@ai-zen/agents-core";

import { ChatCompletionsModel } from "./ChatCompletionsModel.js";
import type { EndpointModelOptions } from "./EndpointModel.js";
import { MessagesModel } from "./MessagesModel.js";
import { ResponsesModel } from "./ResponsesModel.js";

export class OpenAIChatCompletionsModel extends ChatCompletionsModel {
  protected override formatParams(params: ChatParams | undefined): Record<string, unknown> {
    const wire = super.formatParams(params);
    if (params?.max_output_tokens !== undefined) {
      delete wire.max_tokens;
      wire.max_completion_tokens = params.max_output_tokens;
    }
    return wire;
  }
}

export class DeepSeekChatCompletionsModel extends ChatCompletionsModel {
  protected override formatReasoningLevel(level: ReasoningLevel): Record<string, unknown> {
    if (level === "off") return { thinking: { type: "disabled" } };
    return { thinking: { type: "enabled" }, reasoning_effort: level };
  }
}

export class ZhipuChatCompletionsModel extends ChatCompletionsModel {
  protected override formatReasoningLevel(level: ReasoningLevel): Record<string, unknown> {
    return { thinking: { type: "enabled" }, reasoning_effort: level };
  }
}

export const DEFAULT_FAMILY = "chat-completions";

type ModelConstructor = new (input: EndpointModelOptions) => Model;

export const MODEL_FAMILIES: Record<string, ModelConstructor> = {
  "chat-completions": ChatCompletionsModel,
  "openai-chat": OpenAIChatCompletionsModel,
  "deepseek-chat": DeepSeekChatCompletionsModel,
  "zhipu-chat": ZhipuChatCompletionsModel,
  "openai-responses": ResponsesModel,
  "opencode-go-chat": ChatCompletionsModel,
  "opencode-go-responses": ResponsesModel,
  "anthropic-messages": MessagesModel,
};

export function familyOf(written: string): string {
  return written === "" ? DEFAULT_FAMILY : written;
}

export function familyNames(): string[] {
  return Object.keys(MODEL_FAMILIES);
}
