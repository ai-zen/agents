/** 中间件登记表：按阶段挂中间件链，安装期定下、运行期只读。 */
import type { AgentHooks } from "@ai-zen/agents-core";
/**
 * 阶段名：钩子名去掉 `on`，首字母小写。
 *
 * 它从内核的钩子表派生，不另写一份名单：内核加一档钩子，`app.pipeline("…")` 那一头立刻就有那一档。
 * `onInit` → `init`、`onInnerLoopStart` → `innerLoopStart`、`onOuterLoopStart` → `outerLoopStart`。
 * 这里会出什么错：手写一张阶段表，钩子加了而表里没有，那一档上登记的中间件永远不跑，而且不报错。
 */
export type StageName = {
  [K in keyof AgentHooks]: K extends `on${infer Rest}` ? Uncapitalize<Rest> : K;
}[keyof AgentHooks];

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

  /**
   * 把登记表折成一份内核钩子（`TRD.md` §6.2），交给执行体：`agent.use(app.pipelines.hooks())`。
   *
   * 五条语义都在下面这一折里，不另立第二处：
   *
   * - **洋葱**：同一阶段的链按登记顺序串起来，`next()` 之前是进入、之后是退出 —— 第几道中间件进去，
   *   就按相反的次序出来；
   * - **短路**：某一道不调 `next()` 就返回，这一阶段到此为止（它的返回值就是这一阶段的返回值）；
   * - **拒绝**：返回一个字符串（内核认的那个「拒绝形状」），回到 `dispatchHook` 就是一次拒绝，
   *   内核报一条 `denied` 事实，不当失败；
   * - **抛错**：不在这里捕 —— 内核自己那一层会把插件抛的错报成 `failed` 事件、并把能拒的钩子当拒绝，
   *   在这里再包一层就成了两套处置；
   * - **安装期定死**：折的时候就拷一份链，此后 `use()` 再往上加不影响已经交出去的这一份。
   *
   * 链底那一下返回 `undefined`，不是 `""`：非门钩子的返回值没人读，而能拒的钩子把非 `undefined`
   * 当判决 —— 返回一个空串等于每一轮都被拒一次。
   *
   * 没登记过任何中间件的阶段不出现在这一份里（而不是出现一个空函数）：内核见到没有这一格就跳过，
   * 两条路都正确，但多一个空函数会让「这一档上挂了东西」在一份 dif 里看不出来。
   */
  hooks(): AgentHooks {
    const hooks: Record<string, (ctx?: unknown) => Promise<unknown>> = {};
    for (const [stage, registered] of this.chains) {
      const chain = [...registered];
      hooks[hookNameOf(stage)] = (ctx?: unknown) => runChain(chain, 0, ctx);
    }
    return hooks as AgentHooks;
  }
}

/**
 * 阶段名折回钩子名：`innerLoopStart` → `onInnerLoopStart`。
 *
 * 与 {@link StageName} 是同一个映射的两个方向（那里去掉 `on` 并首字母小写，这里加回去），所以它不能
 * 写死一张表：写死一张，内核加一档钩子时两边就只改一处。
 */
function hookNameOf(stage: StageName): string {
  const name = String(stage);
  return `on${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}

/** 跑链：第 `index` 道中间件的 `next()` 就是下一道，链底交出 `undefined`（见 {@link Pipelines.hooks}） */
function runChain(chain: readonly Middleware[], index: number, input: unknown): Promise<unknown> {
  const middleware = chain[index];
  if (middleware === undefined) return Promise.resolve(undefined);
  return middleware(input, () => runChain(chain, index + 1, input));
}
