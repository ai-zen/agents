import type { ChatParams, ReasoningLevel } from "@ai-zen/agents-core";

import { ChatCompletionsModel } from "./ChatCompletionsModel.js";

export class OpenAIChatCompletionsModel extends ChatCompletionsModel {
  protected override formatParams(params: ChatParams | undefined): Record<string, unknown> {
    const wire = super.formatParams(params);
    if (params?.maxOutputTokens !== undefined) {
      delete wire.max_tokens;
      wire.max_completion_tokens = params.maxOutputTokens;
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
