/**
 * 造一个服务方那一侧的会话标识：端点声明了 `providerSessionHeader` 时，它进那个头。
 *
 * 口径照旧版（`reference/agents/packages/sdk/src/shared/clientInfo.ts:36`）：「一个活的执行体一个」。
 *
 * - 一段会话的主执行体：宿主把会话 id 直接给它（`Sessions.bootstrap` 那一处，重启后仍是同一串，
 *   服务方那一侧的前缀缓存才跨重启命中）；
 * - 一次性会话（`runtime.agent.runOnce`）：没有会话行，也就没有 id 可给，现造一串；
 * - 子代理：它带的是自己的上下文（自己的历史、自己的工具），自己绑了模型的那些现造一串 ——
 *   拿父会话那一串去报自己的请求，等于告诉服务方「这还是那段对话」，路由与缓存都会指错地方。
 *   跟着父模型跑的那些（技能派活、没绑模型的子代理）用的是父那一台模型实例，标识也就跟着父那一串，
 *   与旧版同一条（`reference/.../subagents/subAgentTools.ts:51-57` 与 `.../skills/skillTools.ts:183-185`
 *   各是各的做法）。
 *
 * 前缀 `az-` 让服务方那一侧一眼看出是谁的流量；后缀是随机串，不需要可读。
 */
import { randomUUID } from "node:crypto";

export function newProviderSessionId(): string {
  return `az-${randomUUID()}`;
}
