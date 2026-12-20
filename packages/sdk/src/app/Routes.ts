import { builtinProcedures } from "../link/tables.js";
import type { AnyHandler, HandlersOf, ProcedureTable } from "../link/Procedures.js";
import type { RecordUndo } from "./scope.js";

export class Routes {
  private readonly tables: ProcedureTable[] = [];
  private readonly implementations: Record<string, AnyHandler>[] = [];

  constructor(private readonly record?: RecordUndo) {}

  register<T extends ProcedureTable>(table: T, handlers: HandlersOf<T>): void {
    const names = Object.keys(table);
    for (const name of names) {
      // 撞名与表-实现对不上都在登记这一刻抛，不等 listen 时 app.start() 已经跑完。
      if (builtinProcedures.some((table) => Object.hasOwn(table, name))) {
        throw new Error(`过程重名：${name}（内置过程表上已经有这一条，插件登记的表不许顶掉它）`);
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

    this.record?.(() => {
      const at = this.tables.lastIndexOf(table);
      if (at < 0) return;
      this.tables.splice(at, 1);
      this.implementations.splice(at, 1);
    });
  }

  list(): readonly ProcedureTable[] {
    return [...this.tables];
  }

  handlers(): Record<string, AnyHandler> {
    return Object.assign({}, ...this.implementations);
  }
}
