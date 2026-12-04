/**
 * 工具声明的两道门 —— 首版明确不支持的形状，在这里当场拦下。
 *
 * 只有一个理由值得单独一个文件：两个族都要它，而「什么算支持」必须是一处口径。
 *
 * 拦下的两种：
 * - **非函数工具**。这一版只认 `type: "function"` + JSON Schema；别的类型（Responses 的
 *   `custom` / freeform 工具、Anthropic 的 server tool）需要一套本仓还没有的定义形状与回传规则，
 *   硬发出去只会得到一句服务方的 400，或者更糟 —— 静默丢掉参数约束。
 * - **没有 JSON Schema 的函数工具**。`parameters` 缺了或者不是 object schema，模型那一侧就无从
 *   约束参数；这一版不做「空 schema 顶替」，因为那等于把「没写」变成「什么都行」。
 */

import { AgentError, type AgentNS } from "@ai-zen/agents-core";

export function checkTools(tools: readonly AgentNS.ToolDefine[]): void {
  for (const tool of tools) {
    const name = tool.function?.name ?? "（未命名）";

    if (tool.type !== "function") {
      throw new AgentError(
        "request-failed",
        `工具 "${name}" 的类型是 "${tool.type}"：这一版只支持 function 工具（JSON Schema + 函数调用）`,
      );
    }

    const parameters = tool.function?.parameters as { type?: string } | undefined;

    if (parameters === undefined || parameters.type !== "object") {
      throw new AgentError(
        "request-failed",
        `工具 "${name}" 没有 JSON Schema 形式的 parameters：freeform 工具这一版不支持`,
      );
    }
  }
}
