/**
 * 两条阈值线的**唯一**取值处：会话行上 > 它名下那条定义 > 出厂。
 *
 * 为什么必须只有一处：硬线（`plugins/guard/Guard.ts`，越过就拒这一次请求）与软线（交接，下一片的
 * `HandoffService`）判的是同一段会话身上的同一对数字。两处各写一遍读法，用户在会话行上设的覆盖
 * 就只对其中一条生效 —— 那种分叉不会报错，只会表现为「软线按行上那个数、硬线按定义上那个数」，
 * 于是 `handoff < guard` 这条前提在用户看来一会儿成立一会儿不成立。
 *
 * 旧版的顺序就是这三层，只是分在两个文件里（`reference/agents/packages/host/src/modules/agent/materials.ts:188-192`
 * 的硬线、`:230-235` 的软线，两处都是 `会话行那一格 ?? 定义那一份`，而定义那一份的出厂缺省在
 * `sdk/src/config/constants.ts:21` 折好）：
 *
 * - **行上一格**（`ext.handoff` 的 `handoffThreshold` / `guardThreshold`）：这一段自己的临时覆盖，
 *   用户随时改，`null` 表示没有覆盖；
 * - **定义上那一份**（`AgentDefinition.tokenThresholds`）：这个助手的策略 —— 同一个模型可以被两条
 *   画法不同的会话共用，所以两条线画在定义上，不在模型那一行（`definition/Definitions.ts:52-57`）；
 * - **出厂**（`DEFAULT_THRESHOLDS`）：定义没写那一格时 `Definitions` 自己已经折进去了
 *   （`definition/Definitions.ts:262-283`），这份兜底只多罩一种情形 —— 行上那个 `agentId` 指不到定义
 *   （定义被删了，而这一段还在跑）。
 *
 * **现读、不缓存快照**：阈值每次判定现读，改完定义或改完行上那两格之后下一次判定就按新值，执行体
 * 不重建（旧版同一口径，`materials.ts:175-186` 的 `thresholds` 快照只做装配期的底，行上覆盖每次现读）。
 * 把这一对数字算在装配那一刻存下来的话说的是另一件事：用户调到线下的那一次仍然被拒，而界面上那条线
 * 明明已经改过了。
 */
import type { App } from "../../app/App.js";
import { DEFAULT_THRESHOLDS, type TokenThresholds } from "../../definition/Definitions.js";
import type { SessionRow } from "../../session/records.js";
import { handoffCellsOf } from "./cells.js";

/**
 * 现读一行会话的那一格。只留这一个方法，不把整个 `Sessions` 借进来：取值只需要「按 id 读一行」，
 * 而借整台会话域会让这个模块顺手拿去做别的事。会话域自己（`Sessions`）与根上那一格（`App.sessions`）
 * 都满足它。
 */
export interface SessionRowReader {
  row(id: string): SessionRow | undefined;
}

/** 取值要读的那两处：定义那一层，与「这一段现在那一行」（行上那一层） */
export type ThresholdsDeps = Pick<App, "definitions"> & { readonly rows: SessionRowReader };

/**
 * 这是哪一段会话：`sessionId` 用来现读它那一行（行上有覆盖就按行上），`agentId` 是行不在时
 * 还认得出的那条定义（一段会话在跑、行刚被删掉的那一刻：按它名下那条定义算，而不是掉回出厂）。
 */
export interface ThresholdTarget {
  readonly sessionId: string;
  readonly agentId: string;
}

/**
 * 这一段会话的两条线（单位是 token 的绝对值）。
 *
 * 交回的一定是两个数：`null`（没覆盖）在解析这一步就落到了下一层，两条线的每一层都为数字
 * —— 判线的那两处因此不必各自再判一次「这个数有没有」。
 */
export function thresholdsOf(app: ThresholdsDeps, target: ThresholdTarget): TokenThresholds {
  const row = app.rows.row(target.sessionId);
  const cells = handoffCellsOf(row);
  // 行上那一格是这一段的身份，它认得出定义时以它为准（行被改指另一条定义之后，两条线跟着走）
  const declared = app.definitions.get(row?.agentId ?? target.agentId)?.tokenThresholds;

  return {
    handoff: cells.handoffThreshold ?? declared?.handoff ?? DEFAULT_THRESHOLDS.handoff,
    guard: cells.guardThreshold ?? declared?.guard ?? DEFAULT_THRESHOLDS.guard,
  };
}
