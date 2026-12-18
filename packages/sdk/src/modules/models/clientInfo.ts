/**
 * 造一个服务方那一侧的会话标识：端点声明了 `providerSessionHeader` 时，它进那个头。
 *
 * 口径照旧版（`reference/agents/packages/sdk/src/shared/clientInfo.ts:36`）：「一个活的执行体一个」。
 *
 * - 一段会话的主执行体：宿主把会话 id 直接给它（`Sessions.bootstrap` 那一处，重启后仍是同一串，
 *   服务方那一侧的前缀缓存才跨重启命中）；
 * - 一次性会话（`runtime.agent.runOnce`）：没有会话行，也就没有 id 可给，现造一串；
 *
 * 前缀 `az-` 让服务方那一侧一眼看出是谁的流量；后缀是随机串，不需要可读。
 */
import { randomUUID } from "node:crypto";

export function newProviderSessionId(): string {
  return `az-${randomUUID()}`;
}
