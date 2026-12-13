/**
 * 族登记表 —— `models[].family` 指到这里。
 *
 * 一张表把「族名」映射到一个构造器（旧版 `models/registry.ts`：位置与形状都是同一份）。族名是配置里
 * 唯一需要写下的形状知识，它是一次**选择**（这个模型用哪种方言说话），不是对形状的描述：形状在代码里。
 *
 * 表里没写的名字写在配置里就在装配那一刻报错（`resolveModel.at`），不做归一化补位 —— 从同一端点上的
 * 其它模型那里猜一个，猜出来的那一份发出去是替用户选了他没选的形状。
 */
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

/** 没写 `family` 时走的那一族：本仓唯一一条请求形状（`POST {baseUrl}/chat/completions`） */
export const DEFAULT_FAMILY = "chat-completions";

type ModelConstructor = new (input: EndpointModelOptions) => Model;

/**
 * 族名 → 构造器。名字里的「面」也算身份的一部分：同一个模型换个面就是一个不同的族。
 *
 * - `chat-completions`：这一仓自己的缺省族，三套自验脚本与手写的配置用这个名；
 * - `openai-chat`：旧版同名族。它唯一的一处覆盖是输出上限写 `max_completion_tokens`
 *   （`dialects.ts` 的 `OpenAIChatCompletionsModel`，旧版 `dialects.ts:24-33`），其余与基础族相同；
 * - `opencode-go-chat` / `opencode-go-responses`：网关把上游几家的差异抹平了，两族的形状与它们各自
 *   的基础族一致（旧版 `dialects.ts:65-88` 那两个空类就是这件事的写法：它们存在只是为了写明
 *   「这个端点上只有这一个面」）；
 * - `deepseek-chat` / `zhipu-chat`：两条 chat 方言，见 `dialects.ts`；
 * - `openai-responses`：Responses 面，见 `ResponsesModel.ts`；
 * - `anthropic-messages`：messages 面，见 `MessagesModel.ts`。名字说的是协议不是哪一家：opencode-go
 *   网关也开 `/messages`，自建的 anthropic 兼容端点同理（旧版这一族叫 `AnthropicMessagesModel`，
 *   它是一个空的子类 `dialects.ts:94-104`；本仓没有第二种写法要覆盖，所以表里直接指基类，
 *   与 `openai-responses` 指 `ResponsesModel` 同一个写法）。出厂清单里 `opencode-go:claude-haiku-5-5`
 *   走的就是这一族：那一面上的思考块带签名（可原样回传），chat 面只给一行明文。
 */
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

/** 配置里那一格 → 表里的键：没写（空串）就是本仓默认那一族 */
export function familyOf(written: string): string {
  return written === "" ? DEFAULT_FAMILY : written;
}

/** 全部族名（报错时列出来，让读的人知道这一版认哪几个） */
export function familyNames(): string[] {
  return Object.keys(MODEL_FAMILIES);
}
