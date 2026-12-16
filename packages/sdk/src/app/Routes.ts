/** 过程表登记：一组过程就是「一张只读表 + 它的实现」，服务器按登记顺序挂上去。 */
import { coreProcedures } from "../link/coreProcedures.js";
import type { AnyHandler, HandlersOf, ProcedureTable } from "../link/Procedures.js";
import type { RecordUndo } from "./scope.js";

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

  /** `record` 是安装作用域那一格（`app/scope.ts`）：这一张表要能只撤它自己 */
  constructor(private readonly record?: RecordUndo) {}

  /**
   * 登记一张过程表与它的实现。两半的名字在**这一刻**就核（`TRD.md` §6.6）：
   *
   * - 撞核心表或此前登记过的表：留到 `listen()` 里的 `mergeProcedures` 才抛时，`app.start()` 已经跑完，
   *   一颗写错名字的插件会把整台宿主挡在起来之前 —— 而这一颗本该只是自己不装；
   * - 表与 `handlers` 的键集对不上：少一条是「那条过程没有实现」，多一条是那条实现永远调不到。
   *   两样都是这一次登记写错了，不是路由器那一层的事。
   */
  register<T extends ProcedureTable>(table: T, handlers: HandlersOf<T>): void {
    const names = Object.keys(table);
    for (const name of names) {
      if (Object.hasOwn(coreProcedures, name)) {
        throw new Error(`过程重名：${name}（核心表上已经有这一条，插件登记的表不许顶掉它）`);
      }
      if (this.tables.some((one) => Object.hasOwn(one, name))) {
        throw new Error(`过程重名：${name}（已经有别的一颗插件登记过这一条）`);
      }
    }
    const given = Object.keys(handlers as Record<string, unknown>);
    const missing = names.filter((name) => !given.includes(name));
    const extra = given.filter((name) => !names.includes(name));
    if (missing.length > 0 || extra.length > 0) {
      const parts = [
        ...missing.map((name) => `表上有「${name}」而实现里没有`),
        ...extra.map((name) => `实现里有「${name}」而表上没有`),
      ];
      throw new Error(`过程表与实现表对不上：${parts.join("、")}`);
    }
    this.tables.push(table);
    this.implementations.push(handlers as unknown as Record<string, AnyHandler>);
    // 两张表是并推的，撤的时候按同一个位置一起撤 —— 只撤一张的话两边的序号就错开了
    this.record?.(() => {
      const at = this.tables.lastIndexOf(table);
      if (at < 0) return;
      this.tables.splice(at, 1);
      this.implementations.splice(at, 1);
    });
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
