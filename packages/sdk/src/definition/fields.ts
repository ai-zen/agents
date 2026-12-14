/**
 * 一份定义文档里那几格怎么读：四维权限、两条用量线、以及「它是不是一把可被委派的工具」。
 *
 * 读的人有两个：`Definitions`（数据根下 `agents/` 与 `sub-agents/` 那两份目录，运行期与编辑器的
 * 读者）与子代理那一域（项目层 `.agents/sub-agents` 与数据根那一层，只读 `function` 那一格与造工具
 * 要的那几样）。两处各写一套读法，「盘上读得出、项目里读不出」这类分叉就没人能查，所以折法只在这里。
 *
 * 折出来的都是**值**，不是「盘上写了什么」：坏的那一格退回缺省并记一句，不让一行写错的配置把整台
 * 宿主拖住。退回哪个缺省是有讲究的，逐格写在各自的注释里。
 */
import type { AgentNS } from "@ai-zen/agents-core";

import { asRecord, textOf } from "../app/document.js";
import type { Log } from "../app/ports.js";
import { DENY_ALL, type Permissions, permissionsIn } from "./Permissions.js";

/**
 * 两条用量线，单位是 token 的绝对值：交接（软）与防护（硬）。
 * 它是策略不是事实：同一个模型可以被一段每轮都要长上下文的会话与一段短任务共用，两条线画在哪里
 * 是这条定义的事。所以它落在定义上，不在模型那一行。
 */
export interface TokenThresholds {
  readonly handoff: number;
  readonly guard: number;
}

/** 出厂的这两条线：窗口的 40% 触发交接、80% 请求前阻断 */
export const DEFAULT_THRESHOLDS: TokenThresholds = { handoff: 400_000, guard: 800_000 };

/**
 * 「这一条定义也是一把工具」的那一格：有它就能被父 Agent 委派。
 *
 * `parameters` 是一份 JSON Schema 的**对象**。编辑器里写的是文本，写盘之前由 `definition/edits.ts`
 * 解析成对象（旧版 `agents.ts:195-198` 同一条缝），于是盘上与这句话里都只有对象这一种形状。
 */
export interface SubAgentFunction {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
}

/**
 * 那两条线：没写的那一格取出厂值，写了但不是非负数的同样取出厂值并记一句。
 * 一条读坏的线不许变成「没有线」—— 当成 0 会把每一轮都拒掉，当成无穷大则等于把这条线拆了，
 * 两种都是从一份写错的文档里推出一个新策略。
 */
export function thresholdsOf(value: unknown, where: string, log: Log): TokenThresholds {
  const raw = asRecord(value);
  return {
    handoff: lineOf(raw.handoff, "handoff", where, log),
    guard: lineOf(raw.guard, "guard", where, log),
  };
}

function lineOf(
  value: unknown,
  name: keyof TokenThresholds,
  where: string,
  log: Log,
): number {
  const fallback = DEFAULT_THRESHOLDS[name];
  if (value === undefined) return fallback;
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.floor(value);
  log.warn(
    `Cannot read tokenThresholds.${name} of "${where}": it is not a non-negative number, using ${fallback}`,
  );
  return fallback;
}

/**
 * 定义上那一格：折成四维各一格（`permissionsIn`，两种旧写法都认、逐维折、逐维报错）。
 *
 * 折法只写在 `Permissions.ts` 那一处：盘上这份由这里折，直接调装配的调用方由 `Assembly` 那一头
 * 折同一份代码 —— 两处若各写一套读法，「盘上读得出、脚本交进来的读不出」这类分叉就没人能查。
 * `permissions` 整格没写是 `DENY_ALL`（文档上写明的「没写就是不放行」），不记错。
 */
export function permissionsOf(value: unknown, where: string, log: Log): Permissions {
  if (value === undefined || value === null) return DENY_ALL;
  return permissionsIn(value, where, log);
}

/**
 * `function` 那一格：读得出就是一个子代理，读不出就是一条普通定义（`null`）。
 *
 * 三条判据，坏一条就整格当没有 —— 半份 `function`（有名字没有参数结构）造出来的工具模型调不动，
 * 而界面上它会显示成「有这个子代理」。函数名必须非空（它就是模型看到的工具名），`parameters`
 * 必须是一份对象（模型拿它拼调用参数）。
 *
 * 文本形态的 `parameters` 在这里也认：手写的 JSON 文件里两种都可能出现，而「写盘之前解析成对象」
 * 只约束经过 `config.agents.*` 的那条路。
 */
export function subAgentFunctionOf(
  value: unknown,
  where: string,
  log: Log,
): SubAgentFunction | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    log.warn(
      `Cannot read function of "${where}": it is not an object, so this definition is not a tool`,
    );
    return null;
  }
  const raw = asRecord(value);
  const name = textOf(raw.name);
  if (name === undefined || name === "") {
    log.warn(`Cannot read function of "${where}": it has no name, so this definition is not a tool`);
    return null;
  }

  let parameters: unknown = raw.parameters;
  if (typeof parameters === "string") {
    try {
      parameters = JSON.parse(parameters);
    } catch (cause) {
      log.warn(
        `Cannot read function.parameters of "${where}": it is not legal JSON (${describe(cause)}), so this definition is not a tool`,
      );
      return null;
    }
  }
  if (typeof parameters !== "object" || parameters === null || Array.isArray(parameters)) {
    log.warn(
      `Cannot read function.parameters of "${where}": it is not an object (it is a JSON Schema), so this definition is not a tool`,
    );
    return null;
  }

  return {
    name,
    // 描述缺省取空串：模型看到的就是空的一句，比编一句「这是一个工具」更诚实
    description: textOf(raw.description) ?? "",
    parameters: parameters as Record<string, unknown>,
  };
}

/** 一份定义文档里的模板；不是数组就当空的一份（调用方据此判「这条定义没有身份」） */
export function messagesOf(value: unknown): AgentNS.Message[] {
  return Array.isArray(value) ? (value as AgentNS.Message[]) : [];
}


function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
