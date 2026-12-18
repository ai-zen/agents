/**
 * `@ai-zen/agents-sdk/acp` 的入口：stdio 上的 ACP 出口 —— 这台 App 的第二颗出口插件。
 *
 * `acpExit()` 是那颗插件（`app.acp` 的服务起停在 `App.start()` / `App.stop()` 的最后一步，
 * `AcpExit.ts`）；一条 ACP 连接里的方法映射与参数在 `agent.ts`，消息与更新方言的折算在 `dialect.ts`，
 * 分类 → ACP 的那七个码在 `failures.ts`，`prompt` 的内容块怎么折成那一条投递的 `content` 在
 * `promptText.ts`（整句全是文字时是一句话，夹了图是一组内容段）。
 *
 * 这一层调过程的那一端是 `AcpHost`（`host.ts`）：它只认「按过程名查、改、订」那三格与版本号，因此
 * 换一个后端（进程内分发，或者一条 ws 链接）改的是传进来的那个对象，这一层不动。
 */
export { AcpExit, acpExit } from "./AcpExit.js";
export type { AcpExitOptions, AcpStdio } from "./AcpExit.js";
export type { AcpHost } from "./host.js";
export { acpMessageUpdateOf } from "./dialect.js";
export type { AcpMessageUpdate } from "./dialect.js";
export { failureOfCategory, invalidParams } from "./failures.js";
export { promptText } from "./promptText.js";
