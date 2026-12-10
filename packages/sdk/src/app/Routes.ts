/** 过程表登记：一组过程就是一张只读表，服务器按登记顺序挂上去。 */

/** 一组过程：过程名到过程本身。tRPC 路由器由这些表派生，谁都不手写过程名 */
export type RouteTable = Readonly<Record<string, unknown>>;

/** 服务器挂几组过程。核心表与模块表都走这一处 */
export class Routes {
  private readonly tables: RouteTable[] = [];

  register(table: RouteTable): void {
    this.tables.push(table);
  }

  list(): readonly RouteTable[] {
    return [...this.tables];
  }
}
