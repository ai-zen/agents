/**
 * 防护这一模块在**定义**那一行上认领的那一格：这条定义的防护线（硬线，越过就拒这一次请求）。
 *
 * `TRD.md` §4.2 说定义上的两条用量阈值属于**扩展**字段、不装模块就不存在；§9 那张模块表里 `guard`
 * 自带的是「会话行与定义上的扩展字段（防护线）」。会话行那一半它写在交接那一袋里（`guard` 这一颗
 * `requires: ["handoff"]`，那三格由交接认领，`handoff/cells.ts` 的 `guardThreshold`）；定义这一半
 * 是它自己的一格，就是这一份。
 *
 * 文件里那一格还在原地（`tokenThresholds.guard`）：人可编辑的那份 JSON 一个字不用改，读的时候按
 * `fileKey` 归到 `ext.guard` 那一格。
 */
import { z } from "zod";

import { asRecord, textOf } from "../../app/document.js";
import type { RowCells } from "../../app/Rows.js";
import { HostError } from "../../link/hostError.js";
import { lineInFile } from "../handoff/line.js";

/** 这一袋 JSON 里由防护认领的那一个键（`ext.guard`） */
export const GUARD_EXT_KEY = "guard";

/**
 * 防护线没写时的那一个数：窗口的 80% 请求前阻断。它是**防护这一模块的**缺省 —— 文件里没写那一格、
 * 或者写坏了，读出来是这个数；一条读坏的线不许变成「没有线」，而当成 0 会把每一次请求都拒掉。
 *
 * 交接那一颗不代它补这个数（`handoff/thresholds.ts` 的 `thresholdsOf` 交回 `guard: null`）：那一格
 * 归这一颗，补缺省也归这一颗（`Guard.judge`）。
 */
export const DEFAULT_GUARD_LINE = 800_000;

/** 定义行那一袋（`ext.guard`）里防护认领的那一格：只有一条线 */
const guardLineSchema = z.object({ threshold: z.number() });

function guardLineOf(row: { readonly ext: Record<string, unknown> }): number {
  const read = guardLineSchema.safeParse(row.ext[GUARD_EXT_KEY]);
  return read.success ? read.data.threshold : DEFAULT_GUARD_LINE;
}

/**
 * 防护这一模块在定义行上认领的那一格（`app/Rows.ts` 的 `claim("definition", …)`）。
 *
 * `fileKey` 指的是文件里那一格（`tokenThresholds.guard`），`fromFile` 把它归一成 `ext.guard` 那一袋，
 * `fold` 把它抬成 `guardThreshold`（定义行过线之后的名字）。
 */
export const guardDefinitionCells: RowCells = {
  key: GUARD_EXT_KEY,
  fileKey: "tokenThresholds.guard",
  fromFile: (value, where, log) => ({
    threshold: lineInFile(value, "tokenThresholds.guard", where, log, DEFAULT_GUARD_LINE),
  }),
  fold: (row) => ({ guardThreshold: guardLineOf(row) }),
  /**
   * 装了防护这一颗，写进来的那一份定义就得有防护线，而且交接线要低于它。
   *
   * 「两条都得是数字」那一条判据因此不在核心的 `definition/edits.ts` 里：交接那一半是交接那一颗的
   * （`handoff/cells.ts` 的 `checkFile`），这一半是这一颗的。两条线的**大小关系**归这里，因为这一颗
   * `requires: ["handoff"]`，两格都在它手上 —— 交接那一颗看不见防护线那一格。
   *
   * 硬线不高于软线时，交接要等上下文最满那一刻才触发，而那一刻请求已经被硬线拦掉 —— 这段会话从此
   * 只会撞墙，交接永远轮不到。
   */
  checkFile: (document) => {
    const id = textOf(document.id) ?? "";
    const thresholds = asRecord(document.tokenThresholds);
    const guard = thresholds.guard;
    if (typeof guard !== "number") {
      throw new HostError(
        "invalid-params",
        "agent-thresholds-missing",
        `助手定义「${id}」的防护阈值得是数字：tokenThresholds.guard`,
        { entity: "agentDefinition", agentDefinitionId: id },
      );
    }
    const handoff = thresholds.handoff;
    // 交接那一格不是数字时由交接那一颗判（认领在它那边、它先跑）；这一处只判大小关系
    if (typeof handoff === "number" && handoff >= guard) {
      throw new HostError(
        "invalid-params",
        "agent-thresholds-inverted",
        `助手定义「${id}」的交接阈值是 ${handoff}，防护阈值是 ${guard}：交接线必须低于防护线，否则要等请求已经被挡下来才轮得到交接`,
        { entity: "agentDefinition", agentDefinitionId: id, handoff, guard },
      );
    }
  },
};

/**
 * 类型那一半：那一格在定义行**过线之后**的形状上（`definition/records.ts` 的 `DefinitionWireCells`）。
 *
 * 与 `handoff/cells.ts` 同一手：谁认领谁自己合并进去，核心文件里不出现模块名（§9 末句）。
 * 写着 `number | undefined` —— `undefined` 是「这一颗没装，所以这一条定义上没有这一格」。
 */
declare module "../../modules/definition/records.js" {
  interface DefinitionWireCells {
    readonly guardThreshold?: number;
  }
}
