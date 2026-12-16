/**
 * `@ai-zen/agents-sdk/send` 的入口：把一句话投给一段具名会话（`agents-host send` 的后一半）。
 *
 * 底下那一条连接不在这里 —— 它在 `@ai-zen/agents-sdk/server-client`；这一份只把「哪一段、投什么、
 * 投不进去怎么说」摆成一次调用。
 */
export { sendToSession } from "./send.js";
export type { SendOptions, SendOutcome } from "./send.js";
