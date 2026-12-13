/**
 * `@ai-zen/agents-sdk/acp` 的入口：stdio 上的 ACP 适配。
 *
 * 一条 ACP 连接翻成对常驻宿主的一串过程调用：方法映射与参数（`agent.ts`）、消息与更新方言的折算
 * （`dialect.ts`）、分类 → ACP 的那七个码（`failures.ts`）、一句话怎么取成提示文本（`promptText.ts`）。
 * 底下那一条连接不在这里 —— 它在 `@ai-zen/agents-sdk/server-client`。
 */
export { runAcp } from "./acp.js";
export type { AcpOptions } from "./acp.js";
export { acpMessageUpdateOf } from "./dialect.js";
export type { AcpMessageUpdate } from "./dialect.js";
export { failureOfCategory, invalidParams } from "./failures.js";
export { promptText } from "./promptText.js";
