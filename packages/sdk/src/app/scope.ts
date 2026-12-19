/**
 * 安装作用域：一颗插件在 `install(app)` 里登记的每一样都记一笔撤销动作（`TRD.md` §6.6）。
 *
 * 为什么要有这一格：七张登记表（`pipelines` / `on` / `provide` / `routes` / `rows` / `settings` /
 * `sources`）的登记口都只追加、没有卸下的口 —— `install` 抛在中间时，前面那几笔留在表里，根上就是
 * 「半颗插件」：半截中间件、缺一半的模块。而「没装它就没有它那几行」这句话要成立，就得在失败那一刻
 * 把它这一趟加进去的撤干净。
 *
 * 撤销是**反序**的：后登记的先撤，与 `Modules.close()` 那条反序同一手（后加的那一笔可能压着先加的）。
 *
 * 这里会出什么错：把撤销做成「按名字删一次表」。同一个阶段上挂两道中间件、同一批里认领两格时，撤一条
 * 就把另一条也带走（或撤错那一条）—— 所以每一笔记的是**这一次加进去的那一个**。
 */

/** 一笔撤销动作：它只撤这一次登记加进去的那一条（不按名字猜、不整表清） */
export type Undo = () => void;

/**
 * 登记表拿到的那个记录口：`App` 在装配一颗插件的那一趟里把它接到当前的
 * {@link RegistrationScope}；不在那一趟里（核心自己登记那十格、2026-12-19 起十一格、用例里直接调某一格）就是无操作。
 */
export type RecordUndo = (undo: Undo) => void;

/** 一趟安装攒下来的撤销动作 */
export class RegistrationScope {
  private readonly undos: Undo[] = [];

  record(undo: Undo): void {
    this.undos.push(undo);
  }

  /**
   * 把这一趟加进去的按反序撤掉。撤过之后这一份就空了 —— 同一趟不会再撤第二遍
   * （`App.install` 只在 `install` 抛了的那一条路上调它）。
   */
  rollback(): void {
    for (const undo of this.undos.splice(0).reverse()) undo();
  }
}
