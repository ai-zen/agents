/**
 * `@ai-zen/agents-sdk/acp` 的入口：stdio 上的 ACP 出口 —— 这台 App 的第二颗出口插件。
 *
 * `acpExit()` 是那颗插件（`app.acp` 是它挂上去的服务，每来一条连接就 `attach` 一次，`AcpExit.ts`）；
 * 线上那一道口子的两条过程在 `procedures.ts`（`acp.attach` / `acp.frame`），它们把一对 `AcpStdio`
 * 架到 ws 上（`Remote.ts`）；一条 ACP 连接里的方法映射与参数在 `agent.ts`，消息与更新方言的折算在
 * `dialect.ts`，分类 → ACP 的那七个码在 `failures.ts`，`prompt` 的内容块怎么折成那一条投递的
 * `content` 在 `promptText.ts`（整句全是文字时是一句话，夹了图是一组内容段）。
 *
 * 这一层调的是域自己的那几格服务（`services.ts` 的 `AcpServices`：建、叫醒、投、读历史、挂流、
 * 素材上传……）：它不按过程名调，也不 import 某一个出口的控制器 —— 同一件事在 tRPC 那个出口上调的是
 * 同一份。
 */
export { AcpExit, acpExit } from "./AcpExit.js";
export type { AcpConnection, AcpStdio } from "./AcpExit.js";
export type { AcpServices, Versions } from "./services.js";
export { acpMessageUpdateOf } from "./dialect.js";
export type { AcpMessageUpdate } from "./dialect.js";
export { failureOfCategory, invalidParams } from "./failures.js";
export { promptText } from "./promptText.js";
