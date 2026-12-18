/**
 * 交接这一模块认领的扩展格：**会话行**上三格（自动交接开关、两条阈值线）、**定义行**上一格（这条
 * 定义的交接线）。
 *
 * 会话行那三格的来路：旧版它们是会话行上的**正式字段**（`reference/agents/packages/host/src/modules/session/types.ts:35`
 * 的 `autoHandoff: boolean`、`:38-39` 的 `handoffThreshold: number | null` 与 `guardThreshold: number | null`），
 * 建行时由 `SessionService.create` 一次写齐（`modules/session/service.ts:35-38`：`autoHandoff` 取调用方
 * 给的那个值，两条线落 `null`）。本仓的会话行没有这些固定列，只有「模块认领的扩展格」那一袋 JSON
 * （`session/records.ts` 的 `ext`），于是它们落成 `ext.handoff` 那一格 —— 认领它们的是交接这一模块
 * （下一片就是它的 `HandoffService`），不是会话域：会话域只借出那一袋，键与归一由认领方给。
 *
 * 定义行那一格是 `TRD.md` §4.2 的直语：定义上那两条用量阈值属于**扩展**字段，不装模块就不存在。
 * 文件里那一格还在原地（人可编辑的那份 JSON 一个字不用改，`fileKey` 说的就是从哪一格读），
 * 变的是行上那一袋归谁：不装这一颗就没有 `ext.handoff`，也没有人要求文件里那一格有数。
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

import { asRecord, textOf } from "../../app/document.js";
import type { RowCells } from "../../app/Rows.js";
import { HostError } from "../../link/hostError.js";
import { lineInFile } from "./line.js";

/** 这一袋 JSON 里由交接认领的那一个键（`ext.handoff`） */
export const HANDOFF_EXT_KEY = "handoff";

/**
 * 三格，名字与类型照旧版：
 * - `autoHandoff`：越过软线是自动交接（`true`）还是先问用户（`false`）；
 * - `handoffThreshold`：软线（交接），`null` = 跟随它名下那条定义上的交接线；
 * - `guardThreshold`：硬线（防护，越过就拒这一次请求），`null` = 跟随定义与防护那一颗的缺省。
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
 * 定义行那一格：这条定义的交接线（软线），单位是 token 的绝对值。
 *
 * 它是**策略**不是事实：同一个模型可以被一段每轮都要长上下文的会话与一段短任务共用，所以线画在
 * 这一条定义上，不在模型那一行。
 *
 * 缺省 `DEFAULT_HANDOFF_LINE` 是**交接这一模块的**：文件里没写那一格、或者写坏了，读出来是这个数
 * （旧版的出厂值：窗口的 40% 触发交接）。一条读坏的线不许变成「没有线」—— 当成 0 会把每一轮都交出去。
 *
 * 为什么读的时候宽容、写的时候严格：盘上那份文件可能是手写的、也可能比这一颗模块老，读不出来就
 * 按模块的缺省走（`fromFile`）；而经过 `config.agents.*` 写进来的那一份由 `checkFile` 要求它有数
 * （装了这一颗才要求 —— 没装就连这一格都不在）。
 */
export const DEFAULT_HANDOFF_LINE = 400_000;

/** 定义行那一袋（`ext.handoff`）里交接这一颗认领的那一格：只有一条线 */
const handoffLineSchema = z.object({ threshold: z.number() });

function handoffLineOf(row: { readonly ext: Record<string, unknown> }): number {
  const read = handoffLineSchema.safeParse(row.ext[HANDOFF_EXT_KEY]);
  return read.success ? read.data.threshold : DEFAULT_HANDOFF_LINE;
}

/**
 * 交接这一模块在**定义**那一行上认领的那一格（`app/Rows.ts` 的 `claim("definition", …)`）。
 *
 * 四样各一条，都是这一格的：`key` 是 `ext` 那个键（`handoff`）、`fileKey` 是文件里那一格
 * （`tokenThresholds.handoff` —— 文件形状不动，人可编辑的那份 JSON 一个字不用改）、`fromFile`
 * 是文件里那个值怎么归一成 `ext` 那一袋、`checkFile` 是写盘之前那一判。
 */
export const handoffDefinitionCells: RowCells = {
  key: HANDOFF_EXT_KEY,
  fileKey: "tokenThresholds.handoff",
  fromFile: (value, where, log) => ({
    threshold: lineInFile(value, "tokenThresholds.handoff", where, log, DEFAULT_HANDOFF_LINE),
  }),
  fold: (row) => ({ handoffThreshold: handoffLineOf(row) }),
  /**
   * 装了交接这一颗，写进来的那一份定义就得有交接线 —— 一个数，不是别的。
   *
   * 两条线的**大小关系**（交接线必须低于防护线）不在这里：那一句话要同时看见两条线，而防护线那一格
   * 是 `guard` 那一颗认领的（它 `requires: ["handoff"]`，两格都在它手上）。
   */
  checkFile: (document) => {
    const id = textOf(document.id) ?? "";
    const written = asRecord(document.tokenThresholds).handoff;
    if (typeof written !== "number") {
      throw new HostError(
        "invalid-params",
        "agent-thresholds-missing",
        `助手定义「${id}」的交接阈值得是数字：tokenThresholds.handoff`,
        { entity: "agentDefinition", agentDefinitionId: id },
      );
    }
  },
};

/**
 * 类型那一半：那三格在会话行**过线之后**的形状上（`session/records.ts` 的 `SessionWireCells`）。
 *
 * 用声明合并而不是让 `records.ts` import 这里：核心文件不许出现模块名（§9 末句），而客户端读的
 * `row.autoHandoff` 这一格又必须留在类型里。合并让这两条同时成立 —— 谁认领谁自己写上去。
 */
declare module "../../modules/session/records.js" {
  interface SessionWireCells extends HandoffCells {}
}

/**
 * 类型那一半在**定义行**上（`definition/records.ts` 的 `DefinitionWireCells`），同一手。
 *
 * 写着 `number | undefined`：`undefined` 是「这一颗没装，所以这一条定义上没有这一格」（§4.2 末句）。
 * 写成必在的数字，就等于允许某一处把一个不存在的数拿去判线。
 */
declare module "../../modules/definition/records.js" {
  interface DefinitionWireCells {
    readonly handoffThreshold?: number;
  }
}
