/** 模块容器：挂在根上的具名服务，名字由提供方选。 */
import type { RecordUndo } from "./scope.js";

/** 服务上那一格的名字：起来那一档与收尾那一档（`Modules.start` / `Modules.close` 各认一格） */
type ModuleCell = "start" | "close";

/**
 * 挂在根上的具名服务。名字由提供方选，核心不认识任何一个模块名。
 * 这里会出什么错：重名挂两次是错，第二次必须抛，不许悄悄覆盖 —— 覆盖之后先挂的那一颗就没入口了。
 */
export class Modules {
  private readonly values = new Map<string, unknown>();

  /** `record` 是安装作用域那一格（`app/scope.ts`）：这一格挂上去要能只撤它自己 */
  constructor(private readonly record?: RecordUndo) {}

  has(name: string): boolean {
    return this.values.has(name);
  }

  /**
   * 按名字取一个挂着的服务；没装就是 `undefined`。
   *
   * `T` 由取的一方从**模块自己导出的类型**填（`TRD.md` §9：模块的类型由模块自己导出，核心只认这个
   * 容器）。这一格不认识任何一个名字，也不为哪个模块开第二份形状 —— 名字是字符串，类型是调用方的事。
   *
   * 装没装与「名字在不在」是同一件事：`provide` 只往这张表里放，`undefined` 因此只有一个含义 ——
   * 这台宿主没装那一颗。取的一方不许把它当成「装了但还没准备好」接着往下等。
   */
  get<T>(name: string): T | undefined {
    return this.values.get(name) as T | undefined;
  }

  /** 挂着的模块名，按挂上去的先后；握手那一格靠它报「这台宿主装了哪些模块」 */
  names(): string[] {
    return [...this.values.keys()];
  }

  set(name: string, value: unknown): void {
    if (this.values.has(name)) throw new Error(`模块重名：${name}`);
    this.values.set(name, value);
    // 只删这一格：根上那一格由 `App.provide` 自己撤（它写了两处，两处一起进出）
    this.record?.(() => this.values.delete(name));
  }

  /**
   * 起来：把一个模块服务的准备交给**它自己**（`app.start()` 的最后一步走这里）。
   *
   * 与 {@link close} 是一条轴的两头：**起来按挂上去的次序，收尾按反序**。挂的次序就是插件装进来的
   * 次序（`requires` 保证被依赖的那一颗在前），所以「先起谁」与「谁依赖谁」是同一件事；两处都按反序
   * 写的话，起来的次序就与依赖没有关系了。
   *
   * 谁没有要准备的就不写 `start()` —— 这一格是可选的，`provide` 的形状仍是「交一个对象」。
   * 抛错的处置与 {@link close} 同一条（见 {@link run}）。
   *
   * 这里会出什么错：把「根起来」这件事整个搬进模块（例如让某个模块在这里读配置、读定义）——
   * 那两件事是根自己的活（`config.reload` / `definitions.load`），挪进来的话没装那一颗的宿主就少读
   * 一份。
   */
  async start(): Promise<void> {
    await this.run("start", "这几个模块没起来", [...this.values]);
  }

  /**
   * 收尾：把一个模块服务的收尾交给**它自己**（`app.stop()` 的最后一步走这里）。
   *
   * 「要不要收、怎么收」只有模块知道：它手里握着的可能是子进程、可能是长连接。核心能做的只有一件
   * 事 —— 按反序（后挂上的可能压着先挂上的，`requires` 就是这么用的）把「服务上写着 `close()`」的
   * 那几个都等一遍，一个都没写就是这一台没有要收的东西（这一格因此不给模块作者添一个必写的口：
   * `provide` 的形状仍是「交一个对象」）。
   *
   * 这里会出什么错：把某一件事的收尾抄到核心（比如在这里 `import` 某个模块再调它一格）——
   * 那一句就让这台根认识了一个模块名（§9 末句），而没装那一颗的宿主会在这里撞上一个不存在的对象。
   */
  async close(): Promise<void> {
    await this.run("close", "这几个模块收尾没做完", [...this.values].reverse());
  }

  /**
   * 两头共用的一趟：逐个问「服务上有没有这一格」，有就等它。
   *
   * 一个模块抛了错，**其余照做**：做到一半就停的话，后面那几个就永远没人问 —— 收尾做到一半是子进程
   * 留在机器上，起来做到一半是「一半模块准备好了、一半没有」，两种都比一句错话更坏。做完之后把失败
   * 的那几个一起抛出去，句子点名是哪几个模块 —— 「没做完」不许静默，也不许折成一个 `false`。
   *
   * `AggregateError` 而不是只抛第一个：哪一个错都是真事，丢掉剩下的只会让排后面的那几件下一次再犯。
   */
  private async run(
    cell: ModuleCell,
    failure: string,
    entries: readonly (readonly [string, unknown])[],
  ): Promise<void> {
    const failed: { readonly name: string; readonly cause: unknown }[] = [];
    for (const [name, value] of entries) {
      const action = actionOf(value, cell);
      if (action === undefined) continue;
      try {
        await action();
      } catch (cause) {
        failed.push({ name, cause });
      }
    }
    if (failed.length === 0) return;
    throw new AggregateError(
      failed.map((one) => one.cause),
      `${failure}：${failed.map((one) => one.name).join("、")}`,
    );
  }
}

/**
 * 一个模块服务上那一格的动作：写着 `start()` / `close()` 就用它（同步、异步都行），没写就是这一模块
 * 没有那一档。不看更细：`provide` 交出来的对象长什么样由模块自己定，容器只认这两格。
 */
function actionOf(value: unknown, cell: ModuleCell): (() => void | Promise<void>) | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const action = (value as Readonly<Record<ModuleCell, unknown>>)[cell];
  if (typeof action !== "function") return undefined;
  return () => (action as () => void | Promise<void>).call(value);
}
