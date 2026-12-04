/**
 * 方言 —— 一族之内「这一家怎么写」的那一层。
 *
 * 只有两件事会被覆盖：参数怎么摆（`formatParams` / `formatReasoningLevel`）与工具声明怎么摆。
 * 消息摆法与流解析到目前为止在所有方言里是同一份：几家的差别是**哪些字段有值**，不是形状不同 ——
 * 那种差别用事实（`declaration`）表达，不用覆盖。
 *
 * 每个方言存在的理由写在它自己的注释里。没有理由的方言不该出现：一条差异说不出「这家与别家
 * 哪里不同」，它就不是方言，是配置写错了。
 */

import { type ReasoningLevel } from "@ai-zen/agents-core";

import { ChatCompletionsModel } from "./ChatCompletionsModel.js";
import { MessagesModel } from "./MessagesModel.js";
import { ResponsesModel } from "./ResponsesModel.js";

/**
 * OpenAI 官方（chat 面）。
 *
 * 与基础族的差别只有一处：输出上限在官方域叫 `max_completion_tokens`，`max_tokens` 在新模型上
 * 会被拒（`Unsupported parameter`）。
 */
export class OpenAIChatCompletionsModel extends ChatCompletionsModel {
  protected override formatParams(params: Parameters<ChatCompletionsModel["formatParams"]>[0]) {
    const formatted = super.formatParams(params);
    if (params.maxOutputTokens !== undefined) {
      delete formatted.max_tokens;
      formatted.max_completion_tokens = params.maxOutputTokens;
    }
    return formatted;
  }
}

/** OpenAI 官方（Responses 面）：形状与基础族一致，没有一处要改 */
export class OpenAIResponsesModel extends ResponsesModel {}

/**
 * DeepSeek 官方（chat 面）。
 *
 * 思考由一个开关加一个档位共同决定：`thinking.type` 必须在，`off` 用 `disabled` 表达，而不是
 * 把档位写成 `none`（官方文档的写法）。
 */
export class DeepSeekChatCompletionsModel extends ChatCompletionsModel {
  protected override formatReasoningLevel(level: ReasoningLevel): Record<string, unknown> {
    if (level === "off") return { thinking: { type: "disabled" } };
    return { thinking: { type: "enabled" }, reasoning_effort: level };
  }
}

/**
 * 智谱（chat 面）。
 *
 * 5.3 系强制思考：没有 `off` 这一档（`declaration.reasoning.levels` 里也没有），传 `disabled`
 * 会被拒。所以这里只补 `thinking.type`，档位照写。
 */
export class ZhipuChatCompletionsModel extends ChatCompletionsModel {
  protected override formatReasoningLevel(level: ReasoningLevel): Record<string, unknown> {
    return { thinking: { type: "enabled" }, reasoning_effort: level };
  }
}

/**
 * opencode-go 网关（chat 面）。
 *
 * 网关把上游几家的差异抹平了：请求侧只有一个 `reasoning_effort`，所以形状与基础族一致。
 * 它存在于这一层，是因为「这个端点上只有这一个面」这件事要有人写明 —— 换一个网关，钩子就可能
 * 不一样了。
 */
export class OpencodeGoChatCompletionsModel extends ChatCompletionsModel {}

/**
 * opencode-go 网关（Responses 面）。
 *
 * 同一个网关也开 `/responses`（实测 200）。上游是 OpenAI 系模型的那些走这一面：工具结果里的
 * 图片可以就地内联，思考以 `reasoning` 条目回传，形状与基础族一致。
 */
export class OpencodeGoResponsesModel extends ResponsesModel {}

/**
 * Anthropic 的 messages 形状（`anthropic-messages`）。
 *
 * 名字说的是协议，不是哪一家：opencode-go 网关也开 `/messages`（实测 claude / deepseek / glm /
 * gpt 都 200），自建的 Anthropic 兼容端点同理。这一面用 `output_config.effort` 控档位 ——
 * claude 不认 `thinking.type = enabled`（它要 `adaptive`），其余几家三种写法都收，取那个到处
 * 都通的写法。
 */
export class AnthropicMessagesModel extends MessagesModel {}
