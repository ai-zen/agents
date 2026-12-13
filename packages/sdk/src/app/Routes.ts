/** 过程表登记：一组过程就是一张只读表，服务器按登记顺序挂上去。 */
import type { ProcedureTable } from "../api/Procedures.js";

/**
 * 插件贡献给服务器的那几张过程表（`TRD.md` §9：模块把自己的过程表登记进去）。
 *
 * 表的形状只有一处定义（`api/Procedures.ts` 的 {@link ProcedureTable}）：这一格以前自己写了一份
 * `Record<string, unknown>`，于是「登记进来的是什么」在类型上说不清，路由器那头合并时只能靠转型 ——
 * 转错了要到线上调一次才发现。
 *
 * 服务器挂几组过程。核心表与模块表都走这一处
 */
export class Routes {
  private readonly tables: ProcedureTable[] = [];

  register(table: ProcedureTable): void {
    this.tables.push(table);
  }

  list(): readonly ProcedureTable[] {
    return [...this.tables];
  }
}
