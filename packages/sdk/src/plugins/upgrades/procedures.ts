/**
 * 升级这一模块的那一条线上过程：`host.upgrade`。
 *
 * 它从核心表搬到了这里（`TRD.md` §9 那张模块表把 `host.upgrade` 记在 `upgrades` 那一行）。**线上名字、
 * 入参、出参一格没改**：客户端那一侧一个字都不用动，变的只是这条名字由谁登记 —— 不装 `upgrades` 这一颗，
 * `app.upgrades` 与这条过程就真的不存在（§9 末句）。核心表因此少了一个模块名（§10：核心表上一个模块名
 * 都没有）。
 *
 * 表与实现一起写在模块里，但**表在模块里、实现交给服务**（`app.upgrades`）：验「这一版拿得到」、写 pin、
 * 请宿主退出都是那一颗的事；这一层只把入参递过去、把回执摆成线上那一格。
 */
import { z } from "zod";

import { type HandlersOf, procedure, type ProcedureTable } from "../../link/Procedures.js";
import type { Upgrades } from "./Upgrades.js";

/**
 * 这条过程的表。形状照旧版（`reference/agents/packages/host/src/modules/api/host.ts:35-38`）：
 *
 * 入参只有一个版本号，schema 只判「非空」：范围、tag、`latest` 是不是一个具体的号由模块那一侧判
 * （`Upgrades.upgrade`），那一句带着 `invalid-params` 与 `details`。出参那一格 `restarting: true` 是
 * 字面量：交回它就等于说「这台进程随后就退」，调用方别指望这条连接还活着。
 *
 * 写 `satisfies ProcedureTable` 而不是 `: ProcedureTable`：后一种写法会把 schema 的类型抹成基类，实现表
 * 那一侧推出来的入参成了 `unknown`。`as const` 留着 `kind` 那个字面量（路由器与 `CallerOf` 都按它分档）。
 */
export const upgradesProcedures = {
  "host.upgrade": procedure({
    kind: "mutation",
    input: z.object({ version: z.string().min(1) }),
    output: z.object({ version: z.string(), restarting: z.literal(true) }),
  }),
} as const satisfies ProcedureTable;

/**
 * 这条过程的实现：只有一递一接。
 *
 * `restarting` 是字面量，不是这里补的默认值 —— 它由 `Upgrades.upgrade` 交回，这一层若另写一份，两处迟早
 * 只说一处真话（例如将来加上「先不退出、只在下一拍生效」时）。
 */
export function upgradesHandlers(upgrades: Upgrades): HandlersOf<typeof upgradesProcedures> {
  return {
    "host.upgrade": ({ version }) => upgrades.upgrade(version),
  };
}
