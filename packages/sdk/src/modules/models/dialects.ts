/**
 * 方言 —— 一族之内「这一家怎么写」的那一层。
 *
 * 只有两件事会被覆盖：思考档位怎么摆（`formatReasoningLevel`）与参数怎么摆（`formatParams`）。
 * 消息摆法与流解析在 chat 面里是同一份：几家的差别是**哪些字段有值**，不是形状不同 —— 那种差别用
 * 事实（`declaration`）表达，不用覆盖（旧版 `models/dialects.ts` 的文件头是同一份理由）。
 *
 * 每条方言的存在理由写在它自己的注释里：一条差异说不出「这家与别家哪里不同」，它就不是方言，
 * 是配置写错了。
 */
import type { ChatParams, ReasoningLevel } from "@ai-zen/agents-core";

import { ChatCompletionsModel } from "./ChatCompletionsModel.js";

/**
 * OpenAI 官方（chat 面）。
 *
 * 与基础族的差别只有一处：输出上限在官方域叫 `max_completion_tokens`，`max_tokens` 在新模型上会被拒
 * （`Unsupported parameter`，旧版 `dialects.ts:24-33`）。其余三格与基础族逐字节相同。
 * 这里会出什么错：照基础族发 `max_tokens`，新模型上整条请求被拒，而配置里只是写了 `openai-chat`。
 */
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

/**
 * DeepSeek 官方（chat 面）。
 *
 * 思考由一个开关加一个档位共同决定：`thinking.type` 必须在，`off` 用 `disabled` 表达，而不是把档位
 * 写成 `none`（旧版 `dialects.ts:39-48`）。
 * 这里会出什么错：只写 `reasoning_effort: "off"`，这家端点认不出 `off` 这个取值，要么回 400，
 * 要么当成没写而照常思考 —— 用户选了「不思考」，实际还在思考。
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
 * 5.3 系强制思考：没有 `off` 这一档（`declaration.reasoning.levels` 里也没有），传 `disabled` 会被拒。
 * 所以这里只补 `thinking.type`，档位照写（旧版 `dialects.ts:50-63`）。
 * 这里会出什么错：把 `off` 也翻成 `disabled`，这一家在强制思考的模型上整条请求被拒 —— 而本仓的
 * 档位表里本来就没有 `off`，走到这里只说明配置写了一个这一族不认的档。
 */
export class ZhipuChatCompletionsModel extends ChatCompletionsModel {
  protected override formatReasoningLevel(level: ReasoningLevel): Record<string, unknown> {
    return { thinking: { type: "enabled" }, reasoning_effort: level };
  }
}
