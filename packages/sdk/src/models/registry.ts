/**
 * 方言登记表 —— `ModelDefinition.family` 指到这里。
 *
 * 一张表把「族名」映射到一个构造器。族名是配置里唯一需要写下的形状知识，它是一次**选择**
 * （这个模型用哪种方言说话），不是对形状的描述：形状在代码里。
 *
 * 少写 `family` 或写了一个表里没有的名字，装配时立刻报 `config_invalid` —— 不做归一化补位，
 * 也不从同一端点上的其它模型那里猜一个（猜出来的那一份发出去是替用户选了他没选的形状）。
 */

import type OpenAI from "openai";

import { type Model, type ModelDeclaration } from "@ai-zen/agents-core";

import {
  DeepSeekChatCompletionsModel,
  OpenAIChatCompletionsModel,
  OpenAIResponsesModel,
  OpencodeGoChatCompletionsModel,
  AnthropicMessagesModel,
  OpencodeGoResponsesModel,
  ZhipuChatCompletionsModel,
} from "./dialects.js";

/** 造一个方言实例需要的那几样 */
export interface ModelBuildInput {
  /** 配置里那把钥匙 */
  id: string;
  /** 发给端点的模型名 */
  wireName: string;
  declaration: ModelDeclaration;
  /** 已经按端点配好的客户端 */
  client: OpenAI;
  /** 端点的附加头（会话标识、User-Agent）：与客户端拿到的是同一份 */
  headers?: Record<string, string>;
}

type ModelConstructor = new (input: ModelBuildInput) => Model;

/** 族名 → 构造器。名字里的「面」也算身份的一部分：同一个模型换个面就是一个不同的族 */
export const MODEL_FAMILIES: Record<string, ModelConstructor> = {
  "openai-chat": OpenAIChatCompletionsModel,
  "openai-responses": OpenAIResponsesModel,
  "deepseek-chat": DeepSeekChatCompletionsModel,
  "zhipu-chat": ZhipuChatCompletionsModel,
  "opencode-go-chat": OpencodeGoChatCompletionsModel,
  "opencode-go-responses": OpencodeGoResponsesModel,
  "anthropic-messages": AnthropicMessagesModel,
};

/** 表里有没有这个名字（宿主校验配置时用，不构造实例） */
export function isKnownFamily(family: string): boolean {
  return Object.hasOwn(MODEL_FAMILIES, family);
}

/** 全部族名（报错时列出来，让用户知道该填什么） */
export function familyNames(): string[] {
  return Object.keys(MODEL_FAMILIES);
}

/** 按族名造一个实例；族名不认识就抛（调用方把它包成 `config_invalid`） */
export function buildModel(family: string, input: ModelBuildInput): Model {
  const Constructor = MODEL_FAMILIES[family];

  if (Constructor === undefined) {
    throw new Error(
      `未知的模型族 "${family}"：可选 ${familyNames().join(" / ")}（写在 config.models[].family）`,
    );
  }

  return new Constructor(input);
}
