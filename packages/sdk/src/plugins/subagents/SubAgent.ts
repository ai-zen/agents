/**
 * 子代理：一条带 `function` 的定义，同时是一把能被父 Agent 调用的工具。
 *
 * 三个文件各管一件事：
 * - {@link subAgentOf}（本文件）把一份定义文档折成一个子代理要的那几格 —— 模板、四维权限、硬线、
 *   模型、以及那格 `function`；判据全部来自 `definition/fields.ts`（与 `Definitions` 同一套读法）。
 * - `SubAgentTool.ts` 把一条子代理造出来：`AgentToolLazy` + 一个「造子执行体」的回调。
 * - `SubAgentSource.ts` 是这一域在根上的登记：报候选、把放行过的那几个名字造成工具。
 *
 * 为什么子代理不按「会话」那条路走：委派是「干一件已经看得见结果的活」。子执行体是一次性的
 * （`lifetime: "one-shot"`），跑完就散，不进任何登记表，也没有会话行 —— 它的消息只活在这一次工具调用
 * 的返回值里（旧版同一处，`reference/agents/packages/sdk/src/scope/plugins/subagents/subAgentTools.ts`）。
 */
import type { AgentNS } from "@ai-zen/agents-core";

import {
  type SubAgentFunction,
  type TokenThresholds,
  messagesOf,
  permissionsOf,
  subAgentFunctionOf,
  thresholdsOf,
} from "../../definition/fields.js";
import type { Permissions } from "../../definition/Permissions.js";
import { asRecord, textOf } from "../../app/document.js";
import type { Log } from "../../app/ports.js";

/** 一条可被委派的子代理：造工具要的那几样，一次折好 */
export interface SubAgent {
  /** 文件名（也就是定义 id）：诊断与拒因里用它，模型看不到 */
  readonly id: string;
  /** 模型看到的工具名与参数结构 */
  readonly function: SubAgentFunction;
  /** null 表示跟父级用同一台模型、同一份参数 */
  readonly modelId: string | null;
  readonly permissions: Permissions;
  /** 两条用量线：子执行体也要被窗口挡住，硬线在 `guard` */
  readonly tokenThresholds: TokenThresholds;
  /** 模板：最后一条必须是 user（`AgentToolLazy` 会把 `{{参数名}}` 注入进去） */
  readonly messages: AgentNS.Message[];
  /** 从哪儿读到的（诊断用） */
  readonly from: string;
}

/**
 * 一份文档折成一条子代理；没有 `function` 或 `function` 读不出来就是 `null`（那是一条普通定义，
 * 不是一把工具）。模板那两格缺了也算读不出来：`AgentToolLazy` 要求最后一条是 user，
 * 而「最后一条是 user」这件事只能由模板本身保证。
 */
export function subAgentOf(
  document: Record<string, unknown>,
  from: string,
  log: Log,
): SubAgent | null {
  const fn = subAgentFunctionOf(document.function, from, log);
  if (fn === null) return null;

  const messages = messagesOf(document.messages);
  if (messages.length === 0 || messages.at(-1)?.role !== "user") {
    // 这里不 warn：普通定义也走这一条路（它们没有 `function`，早就 return 了），而带 `function`
    // 却没有模板的这份文件在别处已经有一句「读不出定义」的日志
    return null;
  }

  return {
    id: textOf(asRecord(document).id) ?? from,
    function: fn,
    modelId: textOf(document.modelId) ?? null,
    permissions: permissionsOf(document.permissions, from, log),
    tokenThresholds: thresholdsOf(document.tokenThresholds, from, log),
    messages,
    from,
  };
}
