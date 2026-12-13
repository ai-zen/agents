/** 模块容器：挂在根上的具名服务，名字由提供方选。 */

/**
 * 挂在根上的具名服务。名字由提供方选，核心不认识任何一个模块名。
 * 这里会出什么错：重名挂两次是错，第二次必须抛，不许悄悄覆盖 —— 覆盖之后先挂的那一颗就没入口了。
 */
export class Modules {
  private readonly values = new Map<string, unknown>();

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
  }

  /**
   * 收尾：把一个模块服务的收尾交给**它自己**（`app.stop()` 的最后一步走这里）。
   *
   * 「要不要收、怎么收」只有模块知道：它手里握着的可能是子进程、可能是长连接。核心能做的只有一件
   * 事 —— 按反序（后挂上的可能压着先挂上的，`requires` 就是这么用的）把「服务上写着 `close()`」的
   * 那几个都等一遍，一个都没写就是这一台没有要收的东西（这一格因此不给模块作者添一个必写的口：
   * `provide` 的形状仍是「交一个对象」）。
   *
   * 一个模块抛了错，**其余的照收**：收尾做一半就停的话，后面那几个就永远没人收。收完之后把失败的
   * 那几个一起抛出去（`AggregateError`，句子点名是哪几个模块）—— 「收尾没做完」不许静默。
   *
   * 这里会出什么错：把某一件事的收尾抄到核心（比如在这里 `import` 某个模块再调它一格）——
   * 那一句就让这台根认识了一个模块名（§9 末句），而没装那一颗的宿主会在这里撞上一个不存在的对象。
   */
  async close(): Promise<void> {
    const failed: { readonly name: string; readonly cause: unknown }[] = [];
    for (const [name, value] of [...this.values].reverse()) {
      const closing = closingOf(value);
      if (closing === undefined) continue;
      try {
        await closing();
      } catch (cause) {
        failed.push({ name, cause });
      }
    }
    if (failed.length === 0) return;
    throw new AggregateError(
      failed.map((one) => one.cause),
      `这几个模块收尾没做完：${failed.map((one) => one.name).join("、")}`,
    );
  }
}

/**
 * 一个模块服务的收尾动作：服务上写着 `close()` 就用它（同步、异步都行），没写就是这一模块没有要
 * 收的东西。不看更细：`provide` 交出来的对象长什么样由模块自己定，容器只认这一格。
 */
function closingOf(value: unknown): (() => void | Promise<void>) | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const close = (value as { readonly close?: unknown }).close;
  if (typeof close !== "function") return undefined;
  return () => (close as () => void | Promise<void>).call(value);
}
