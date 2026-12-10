/** 中间件登记表：按阶段挂中间件链，安装期定下、运行期只读。 */
import type { StageName } from "@ai-zen/agents-core";

export type { StageName };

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
