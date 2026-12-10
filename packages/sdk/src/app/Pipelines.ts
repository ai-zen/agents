/** 中间件登记表：按阶段挂中间件链，安装期定下、运行期只读。 */
import type { AgentPlugin } from "@ai-zen/agents-core";

/**
 * 阶段名：钩子名去掉 `on`，首字母小写。
 *
 * 它从内核的钩子表派生，不另写一份名单：内核加一档钩子，`app.pipeline("…")` 那一头立刻就有那一档。
 * `onInit` → `init`、`onInnerLoopStart` → `innerLoopStart`、`onOuterLoopStart` → `outerLoopStart`。
 * 这里会出什么错：手写一张阶段表，钩子加了而表里没有，那一档上登记的中间件永远不跑，而且不报错。
 */
export type StageName = {
  [K in keyof AgentPlugin]: K extends `on${infer Rest}` ? Uncapitalize<Rest> : K;
}[keyof AgentPlugin];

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
