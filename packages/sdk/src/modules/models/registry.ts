import type { Model } from "@ai-zen/agents-core";

import { ChatCompletionsModel } from "./ChatCompletionsModel.js";
import {
  DeepSeekChatCompletionsModel,
  OpenAIChatCompletionsModel,
  ZhipuChatCompletionsModel,
} from "./dialects.js";
import type { EndpointModelOptions } from "./EndpointModel.js";
import { MessagesModel } from "./MessagesModel.js";
import { ResponsesModel } from "./ResponsesModel.js";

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
