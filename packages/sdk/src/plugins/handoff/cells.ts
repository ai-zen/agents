/**
 * 交接这一模块认领的会话行扩展格：自动交接开关一格、两条阈值线两格。
 *
 * 旧版这三格是会话行上的**正式字段**（`reference/agents/packages/host/src/modules/session/types.ts:35`
 * 的 `autoHandoff: boolean`、`:38-39` 的 `handoffThreshold: number | null` 与 `guardThreshold: number | null`），
 * 建行时由 `SessionService.create` 一次写齐（`modules/session/service.ts:35-38`：`autoHandoff` 取调用方
 * 给的那个值，两条线落 `null`）。本仓的会话行没有这些固定列，只有「模块认领的扩展格」那一袋 JSON
 * （`session/records.ts` 的 `ext`），于是它们落成 `ext.handoff` 那一格 —— 认领它们的是交接这一模块
 * （下一片就是它的 `HandoffService`），不是会话域：会话域只借出那一袋，键与归一由认领方给。
 *
 * 为什么要抬到线上顶格（见 `session/records.ts` 的 `sessionWireRowSchema`）：旧版的客户端读的是
 * `row.autoHandoff` / `row.handoffThreshold` / `row.guardThreshold` 这三格（名字与类型都在上面那两行），
 * 形状在线上不能因为内部换了存放位置而变。
 *
 * 这里会出什么错：把三格摊平成 `ext.autoHandoff` 这类裸键 —— 那一袋里每一个键都该说得清是谁认领的，
 * 摊平之后「这一格没了归谁清」就没人答得上来；或者读的时候按 `ext.handoff.autoHandoff ?? false` 现拼，
 * 缺省于是散在每一处读的地方。
 */
import { z } from "zod";

import type { RowCells } from "../../app/Rows.js";

/** 这一袋 JSON 里由交接认领的那一个键（`ext.handoff`） */
export const HANDOFF_EXT_KEY = "handoff";

/**
 * 三格，名字与类型照旧版：
 * - `autoHandoff`：越过软线是自动交接（`true`）还是先问用户（`false`）；
 * - `handoffThreshold`：软线（交接），`null` = 跟随它名下那条定义的 `tokenThresholds.handoff`；
 * - `guardThreshold`：硬线（防护，越过就拒这一次请求），`null` = 跟随定义与出厂。
 *
 * 两条线的 `null` 是有意义的取值（旧版 `SessionRecord` 那两格就是 `number | null`）：它说的是
 * 「这一段没有自己的临时覆盖」，而不是「这一段没有线」。
 */
export const handoffCellsSchema = z.object({
  autoHandoff: z.boolean(),
  handoffThreshold: z.number().nullable(),
  guardThreshold: z.number().nullable(),
});

export type HandoffCells = z.infer<typeof handoffCellsSchema>;

/**
 * 没人写过这一格时读到的三格：与旧版建行写进去的取值逐字相同
 * （`reference/.../modules/session/service.ts:35-38` 与 `modules/session/create.ts:63`：
 * 人建的会话 `autoHandoff: false`，两条线 `null`）。
 */
export const DEFAULT_HANDOFF_CELLS: HandoffCells = {
  autoHandoff: false,
  handoffThreshold: null,
  guardThreshold: null,
};

/** 认领这一袋要的只是「有一个 `ext` 那一袋」：库里的行、过线的行都收，不绑定行的完整形状 */
export interface ExtBag {
  readonly ext: Record<string, unknown>;
}

/**
 * 一行会话上这三格。没装认领它的模块（`ext.handoff` 整个不在）、或者那一格被写坏了（不是对象、
 * 某一格类型不对）时按 {@link DEFAULT_HANDOFF_CELLS} 读 —— 与 `Definitions` 读坏一份定义文件时同一条
 * 口径：读不出来就取出厂值，不把「一份写坏的 JSON」当成一个新策略（当成 0 会把每一次请求都拒掉）。
 *
 * 逐格取缺省而不是整袋作废：`updateThresholds` 一次写两格，其中一格被别的写入方改成字符串之后，
 * 另一格（比如用户刚设的软线）不该跟着失效。
 */
export function handoffCellsOf(row: ExtBag | undefined): HandoffCells {
  const bag = row?.ext[HANDOFF_EXT_KEY];
  if (typeof bag !== "object" || bag === null || Array.isArray(bag)) return DEFAULT_HANDOFF_CELLS;

  const read = handoffCellsSchema.partial().safeParse(bag);
  if (!read.success) return DEFAULT_HANDOFF_CELLS;

  return {
    autoHandoff: read.data.autoHandoff ?? DEFAULT_HANDOFF_CELLS.autoHandoff,
    handoffThreshold: read.data.handoffThreshold ?? null,
    guardThreshold: read.data.guardThreshold ?? null,
  };
}

/**
 * 把要改的那几格叠到现有的那一袋上，交回新的一袋：**别的模块认领的键一个字不动**（这一袋是好几个
 * 模块共用的，整袋替换就是把别人的格清掉）。给到的格之外的格子保持现在的值。
 *
 * 写这一格的地方只有 `Sessions.patch`（行上的写口只有一个），这里只交出「新的一袋」这一件值。
 */
export function extWithHandoff(
  ext: Record<string, unknown>,
  changes: Partial<HandoffCells>,
): Record<string, unknown> {
  return {
    ...ext,
    [HANDOFF_EXT_KEY]: { ...handoffCellsOf({ ext }), ...changes },
  };
}

/**
 * 交接这一模块认领的那几格（`app/Rows.ts` 的 `claim` 那一口）：`ext` 的键是 `handoff`，抬到线上的是旧版
 * 那三个顶格的名字。
 *
 * 认领与挂模块是同一句（`plugins/handoff/index.ts` 的 `provide`）：拿得到 `app.handoff` 就说明这三格
 * 已经有人认领。不装这个模块，会话行上就没有这三格（§4.2），`session/records.ts` 也不会去折它。
 */
export const handoffRowCells: RowCells = {
  key: HANDOFF_EXT_KEY,
  fold: (row) => handoffCellsOf(row),
  /**
   * 建行那一刻这三格写什么（`TRD.md` §4.2 的「模块声明自己的扩展字段」那一半）。
   *
   * 两条线落 `null`（跟随定义/出厂）；**开关按「谁建的这一段」**——旧版是两处各自写死的：人建的会话
   * `autoHandoff: false`（`reference/.../modules/session/create.ts:63`：「人建的会话默认不自动交接」），
   * 而对等会话反过来默认开（`reference/.../host/src/app.ts:422-425`：「撞线之后自动交班，不询问用户」）。
   * 两处写死两个值，在这里折成一条判据：有 `lineage` 就是别人开的子会话，默认自动交接。
   */
  defaults: ({ lineage }) => ({
    autoHandoff: lineage !== null,
    handoffThreshold: null,
    guardThreshold: null,
  }),
};

/**
 * 类型那一半：那三格在会话行**过线之后**的形状上（`session/records.ts` 的 `SessionWireCells`）。
 *
 * 用声明合并而不是让 `records.ts` import 这里：核心文件不许出现模块名（§9 末句），而客户端读的
 * `row.autoHandoff` 这一格又必须留在类型里。合并让这两条同时成立 —— 谁认领谁自己写上去。
 */
declare module "../../session/records.js" {
  interface SessionWireCells extends HandoffCells {}
}
