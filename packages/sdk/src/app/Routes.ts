/** 过程表登记：一组过程就是「一张只读表 + 它的实现」，服务器按登记顺序挂上去。 */
import type { AnyHandler, HandlersOf, ProcedureTable } from "../link/Procedures.js";

/**
 * 插件贡献给服务器的那一组过程（`TRD.md` §9：模块把自己的过程表登记进去）。
 *
 * 一处登记两半：**表**（过程名、入参出参 schema、动词）与**实现**（每一条怎么答）。只登记表不登记实现
 * 是一个半成品口 —— 路由器会拿表去核实现，核不上就抛「过程表上有名字没有对应的实现」，于是这个口除了
 * 让路由表多一个名字之外什么都做不到。两半放在同一次调用里，插件作者想漏也漏不了：实现表的形状由表
 * 推出来（`HandlersOf<T>`），少一条编译期就红。
 *
 * 写表时用 `satisfies ProcedureTable` 而不是 `: ProcedureTable`：后一种写法会把每条过程的 schema 类型
 * 抹成基类，于是实现表那一侧推出来的入参成了 `unknown`，插件作者得自己标一次类型 —— 那样「实现表由表
 * 推出来」就名存实亡了。
 *
 * 表本身仍是只读的、仍按登记顺序挂上去：合并与重名判据在 `mergeProcedures` 一处
 *（`link/Procedures.ts`），这一格只负责把两半一起收下。
 */
export class Routes {
  private readonly tables: ProcedureTable[] = [];
  private readonly implementations: Record<string, AnyHandler>[] = [];

  register<T extends ProcedureTable>(table: T, handlers: HandlersOf<T>): void {
    this.tables.push(table);
    this.implementations.push(handlers as unknown as Record<string, AnyHandler>);
  }

  /** 登记进来的表，按登记顺序（路由器与客户端那一侧的调用口都从这一份派生） */
  list(): readonly ProcedureTable[] {
    return [...this.tables];
  }

  /**
   * 登记进来的实现，合成一份：服务器建路由器时把它并进核心实现表。
   *
   * 重名不在这里判：表那一侧已经判过（`mergeProcedures`），实现与表一一对应，所以能到这里的名字
   * 一定在表上且只出现一次。
   */
  handlers(): Record<string, AnyHandler> {
    return Object.assign({}, ...this.implementations);
  }
}
