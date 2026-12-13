/**
 * 交接这一模块的插件入口（`TRD.md` §6.1 / §9）。
 *
 * 它今天只做一件事：认领会话行上那三格，并把它们挂在根上当 `app.handoff`。这是插件的第五个口
 * （`app.rows.claim`）的**第一个真消费者**，也是 `app.modules` 第一次非空 —— 握手那一格
 * （`host.initialize` 的 `modules`）报的就是它。
 *
 * 为什么它必须是一个真模块而不是 `session/records.ts` 里的一句 import：那三格归交接这一模块所有
 * （`§9` 的表格：交接模块自带「会话行与定义上的扩展字段」），而核心文件不许出现模块名。装配期由这一颗
 * 插件的 `install` 认领，行过线时 `session/records.ts` 按认领把那一袋折到顶格 —— 于是「装不上这个
 * 模块，行上就没有这三格」（§4.2）在代码里是结构性的，不是一句口头约定。
 *
 * 还没搬进来的：交接那四条过程（`handoff.start` / `handoff.cancel` / `handoff.status` /
 * `session.updateAutoHandoff`，今天在核心表 `session/procedures.ts` 里）、自动交接与交接门那两颗钩子
 * （今天硬挂在 `session/Sessions.ts` 的 `bootstrap`）。它们与这一颗是同一个模块，搬进来之后
 * `Sessions` 里不再出现交接的名字（§9 末句）。
 */
import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import {
  extWithHandoff,
  handoffCellsOf,
  handoffRowCells,
  type ExtBag,
  type HandoffCells,
} from "../../handoff/cells.js";

/**
 * 交接模块挂在根上的那份服务（读作 `app.handoff`）。
 *
 * 行上那三格的读写都由它一处给：读是 `cellsOf`（读坏了取出厂值），写是 `withCells`（叠上去，别的模块
 * 认领的键一个字不动）。今天搬进来的只有这两件 —— 交接那一趟本身（`handoff/Document.ts`）还在直接调
 * 那一对函数，等它整颗搬进来之后会改成走这里。
 */
export class Handoff {
  /** 这一段行上那三格（自动交接开关、两条阈值线） */
  cellsOf(row: ExtBag | undefined): HandoffCells {
    return handoffCellsOf(row);
  }

  /** 把要改的那几格叠到现有的那一袋上（别的模块认领的键不动），交回新的一袋 */
  withCells(ext: Record<string, unknown>, changes: Partial<HandoffCells>): Record<string, unknown> {
    return extWithHandoff(ext, changes);
  }
}

export const handoff: Plugin = {
  id: "handoff",
  install(app: App): void {
    // 认领在前：`app.handoff` 一挂上就说明这三格有人认领，行过线时才折得上
    app.rows.claim("session", handoffRowCells);
    app.provide("handoff", () => new Handoff());
  },
};
