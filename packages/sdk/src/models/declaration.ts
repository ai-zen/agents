/**
 * 配置里那一行 → 模型的事实（`declaration`）。
 *
 * 一处派生，几处共读：装配模型时用它填 `Model.declaration`；还没有模型实例的地方（工具在筛候
 * 选集、内容块在决定降级）也用它 —— 读同一份派生，比各自去读 `ModelDefinition.vision` 更稳，
 * 因为「图片算不算支持」这件事只在这里定义一次。
 */

import type { ModelDeclaration, ReasoningLevel } from "@ai-zen/agents-core";

import type { EndpointDefinition, ModelDefinition } from "../types/index.js";

export function declarationOf(
  definition: ModelDefinition,
  endpoint: EndpointDefinition | null | undefined,
): ModelDeclaration {
  const input: ModelDeclaration["input"] = ["text"];
  if (definition.vision === true) input.push("image");
  if (endpoint?.capabilities?.filesApi === true) input.push("file");

  const levels = definition.reasoningLevels;

  return {
    ...(definition.contextWindow === undefined ? {} : { contextWindow: definition.contextWindow }),
    ...(definition.maxOutputTokens === undefined
      ? {}
      : { maxOutputTokens: definition.maxOutputTokens }),
    input,
    tools: true,
    ...(levels === undefined ? {} : { reasoning: { levels: levels as ReasoningLevel[] } }),
    ...(definition.reasoningVisibility === undefined
      ? {}
      : { reasoningVisibility: definition.reasoningVisibility }),
  };
}

/** 这个模型能不能收图片（「怎么发」的判据只有这一处） */
export function acceptsImages(declaration: ModelDeclaration): boolean {
  return declaration.input.includes("image");
}
