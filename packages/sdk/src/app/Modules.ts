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

  /** 挂着的模块名，按挂上去的先后；握手那一格靠它报「这台宿主装了哪些模块」 */
  names(): string[] {
    return [...this.values.keys()];
  }

  set(name: string, value: unknown): void {
    if (this.values.has(name)) throw new Error(`模块重名：${name}`);
    this.values.set(name, value);
  }
}
