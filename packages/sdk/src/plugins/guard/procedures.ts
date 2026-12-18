/**
 * 防护这一模块的那一条线上过程：`session.updateThresholds`（两条阈值线一起写）。
 *
 * 它从核心表搬到了这里（`TRD.md` §10：设置两条阈值那一条在**模块表**里，不在核心表里）——
 * **线上名字、入参、出参一格没改**：客户端那一侧一个字都不用动，变的只是这条名字由谁登记：不装
 * `guard` 这颗插件，`app.guard` 与这条过程就真的不存在（`§9` 末句）。
 *
 * 表与实现一起写在模块里，但**表在模块里、实现交给服务**（`app.guard`）：写进哪几格、抬到线上那一份
 * 长什么样，都是这一颗的事；这一层只把入参递过去、把回执摆成线上那一格。
 */
import { z } from "zod";

import { type HandlersOf, procedure, type ProcedureTable } from "../../link/Procedures.js";
import { sessionWireRowSchema } from "../../modules/session/records.js";
import type { Guard } from "./Guard.js";

/**
 * 这条过程的表。
 *
 * 写 `satisfies ProcedureTable` 而不是 `: ProcedureTable`：后一种写法会把 schema 的类型抹成基类，
 * 实现表那一侧推出来的入参成了 `unknown`，插件作者得自己标一次类型 —— 那样「实现表由表推出来」
 * 就名存实亡了。`as const` 留着 `kind` 那个字面量（路由器与 `CallerOf` 都按它分档）。
 */
export const guardProcedures = {
  /**
   * 两条阈值线。形状照旧版（`reference/.../modules/api/session.ts:183-199`）：两格都是
   * `number | null`，**两格都必填** —— `null` 是「跟随定义那一格」这个有意义的取值，而入参上「没给」
   * 与「给了 `null`」在实现里分不开（`z.number().nullable()` 收到 `undefined` 只会当成没给），
   * 分开处理就会把「清空」读成「不改」。
   *
   * 不做「硬线必须大于软线」这类校验，照旧版（`session.ts:178-182`：需求给的是建议，不是约束；
   * 硬绑起来之后，用户想先把软线调到硬线之上试一下都做不到）。负数也不拒 —— 这一条写的是
   * 「用户自己的临时覆盖」，与定义那一层的口径不同：定义是长期策略，写盘时校验颠倒
   * （`definition/edits.ts:257-275`，`agent-thresholds-inverted`），而这一段的行只影响这一段，
   * 让人先试一下是它的用处。
   */
  "session.updateThresholds": procedure({
    kind: "mutation",
    input: z.object({
      sessionId: z.string(),
      handoffThreshold: z.number().nullable(),
      guardThreshold: z.number().nullable(),
    }),
    output: z.object({ session: sessionWireRowSchema }),
  }),
} as const satisfies ProcedureTable;

/**
 * 这条过程的实现：两格一次写完，行只落一次。
 *
 * `null` 原样写进那一格（= 跟随定义那一格），而不是当成「没改」—— 那正是「把这一段自己的覆盖清掉」
 * 这个动作本身。顺序与颠倒都不拒，照过程表上那一段话。写与抬都在 `Guard.updateThresholds` 一处，
 * 这里不重写第二遍。
 */
export function guardHandlers(guard: Guard): HandlersOf<typeof guardProcedures> {
  return {
    "session.updateThresholds": ({ sessionId, handoffThreshold, guardThreshold }) => ({
      session: guard.updateThresholds(sessionId, { handoffThreshold, guardThreshold }),
    }),
  };
}
