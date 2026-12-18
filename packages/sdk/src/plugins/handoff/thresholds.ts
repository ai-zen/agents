/**
 * 两条阈值线的**唯一**取值处：会话行上 > 它名下那条定义 > 模块给的缺省。
 *
 * 为什么必须只有一处：硬线（`plugins/guard/Guard.ts`，越过就拒这一次请求）与软线（交接，`Auto.ts`）
 * 判的是同一段会话身上的同一对数字。两处各写一遍读法，用户在会话行上设的覆盖就只对其中一条生效
 * —— 那种分叉不会报错，只会表现为「软线按行上那个数、硬线按定义上那个数」，于是 `handoff < guard`
 * 这条前提在用户看来一会儿成立一会儿不成立。
 *
 * 三层，与旧版同形（`reference/agents/packages/host/src/modules/agent/materials.ts:188-192` 的硬线、
 * `:230-235` 的软线，两处都是 `会话行那一格 ?? 定义那一份`）：
 *
 * - **行上一格**（`ext.handoff` 的 `handoffThreshold` / `guardThreshold`）：这一段自己的临时覆盖，
 *   用户随时改，`null` 表示没有覆盖；
 * - **定义上那一格**（`handoffThreshold` / `guardThreshold`，`definition/records.ts` 抬上来的）：这个
 *   助手的策略 —— 同一个模型可以被两条画法不同的会话共用，所以两条线画在定义上，不在模型那一行。
 *   这两格是模块认领的扩展格（§4.2）：谁认领谁读文件、谁给缺省；
 * - **模块的缺省**：只有交接这一颗在**自己**那条线上补（`DEFAULT_HANDOFF_LINE`）；防护线那一格的缺省
 *   是 `guard` 那一颗的（`DEFAULT_GUARD_LINE`），这里不代它补 —— 补了就等于核心替一个可能没装的模块
 *   拿出了一条线，而那一格本来就不在（§4.2 末句）。
 *
 * **现读、不缓存快照**：阈值每次判定现读，改完定义或改完行上那两格之后下一次判定就按新值，执行体
 * 不重建（旧版同一口径，`materials.ts:175-186` 的 `thresholds` 快照只做装配期的底，行上覆盖每次现读）。
 * 把这一对数字算在装配那一刻存下来的话说的是另一件事：用户调到线下的那一次仍然被拒，而界面上那条线
 * 明明已经改过了。
 */
import type { App } from "../../app/App.js";
import type { SessionRow } from "../../modules/session/records.js";
import { DEFAULT_HANDOFF_LINE, handoffCellsOf } from "./cells.js";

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

/** 这一段会话的两条线（单位是 token 的绝对值），见文件头那三层。
 *
 * `guard` 可以是 `null`：它的意思是「这一边没有那一格」—— `guard` 那一颗没装，或者这一段名下那条
 * 定义不在了且行上也没设覆盖。防护线那一颗装着的宿主里它一定有数（它自己有缺省），判线的那一处
 * 因此各自把 `null` 读成「这条线不存在」，不在这里替它编一个数。
 */
export interface ThresholdLines {
  readonly handoff: number;
  readonly guard: number | null;
}

/** 折法只有这一份（见文件头）：两处入口就是「读定义」与「按 id 读一行」 */
export function thresholdsOf(app: ThresholdsDeps, target: ThresholdTarget): ThresholdLines {
  const row = app.rows.row(target.sessionId);
  const cells = handoffCellsOf(row);
  // 行上那一格是这一段的身份，它认得出定义时以它为准（行被改指另一条定义之后，两条线跟着走）
  const declared = app.definitions.get(row?.agentId ?? target.agentId);

  return {
    handoff: cells.handoffThreshold ?? declared?.handoffThreshold ?? DEFAULT_HANDOFF_LINE,
    guard: cells.guardThreshold ?? declared?.guardThreshold ?? null,
  };
}
