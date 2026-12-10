/** 中间件登记表：按阶段挂中间件链，安装期定下、运行期只读。 */

/**
 * 阶段名。核心的钩子落地之后这一格收窄成钩子名去掉 on；在那之前谁都不许在这里加名字。
 * 这里会出什么错：今天它宽成任意字符串，写错一个阶段名不会有任何提示。
 */
export type StageName = string;

/** 一道中间件：next() 之前是进入，之后是退出；返回结果且不调 next() 即短路 */
export type Middleware = (input: unknown, next: () => Promise<unknown>) => Promise<unknown>;

/** 按阶段的中间件链。列表在安装期定下，运行期不变 */
export class Pipelines {
  private readonly chains = new Map<StageName, Middleware[]>();

  use(stage: StageName, middleware: Middleware): void {
    const chain = this.chains.get(stage);
    if (chain === undefined) {
      this.chains.set(stage, [middleware]);
      return;
    }
    chain.push(middleware);
  }

  /** 这一段链的快照：跑一次动作的人拿的是这一份 */
  of(stage: StageName): readonly Middleware[] {
    const chain = this.chains.get(stage);
    if (chain === undefined) return [];
    return [...chain];
  }
}
