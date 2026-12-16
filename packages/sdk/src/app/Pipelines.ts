/** 中间件登记表：按阶段挂中间件链，安装期定下、运行期只读。 */
import type { AgentHooks } from "@ai-zen/agents-core";

import type { RecordUndo } from "./scope.js";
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

/**
 * 某一档钩子的入参类型：从内核那一份钩子签名里取，不另写第二份清单。
 *
 * `AgentHooks` 里每一档都是 `(ctx: X) => HookResult`，所以「这一档的中间件拿到什么」只有一个答案。
 * 这里会出什么错：把入参写成 `unknown`，插件作者于是要在自己那一侧转型 —— 而转错了要到真跑一轮才发现，
 * 那时错误表现成「我的中间件拿到的字段是 undefined」，与「这一档钩子没被调用」长得一样。
 */
export type StageContext<K extends StageName> =
  NonNullable<AgentHooks[`on${Capitalize<K & string>}` & keyof AgentHooks]> extends (
    ctx: infer C,
    ...rest: never[]
  ) => unknown
    ? C
    : never;

/**
 * 一道中间件：`next()` 之前是进入，之后是退出；返回结果且不调 `next()` 即短路。
 *
 * 入参是**这一档钩子的上下文**（{@link StageContext}），返回值是内核认的那一份（`string` 是拒绝，
 * `undefined` 是没意见）—— 与 `AgentHooks` 的返回值同形，插件作者不必在两套形状之间翻译。
 */
export type Middleware<K extends StageName = StageName> = (
  input: StageContext<K>,
  next: () => Promise<string | void>,
) => Promise<string | void>;

/** 按阶段的中间件链。列表在安装期定下，运行期不变 */
export class Pipelines {
  private readonly chains = new Map<StageName, Middleware[]>();

  /** `record` 是安装作用域那一格（`app/scope.ts`）：这一条挂上去之后要能只撤它自己 */
  constructor(private readonly record?: RecordUndo) {}

  /**
   * 挂一道中间件。`stage` 与中间件的入参是同一件事的两面：选错了阶段，入参的类型就跟着不对，编译期就红。
   *
   * 这里那次转型只发生在**表里**：表按阶段存，而阶段之间只有「入参不同」这一个区别 —— 存进表之后就不再区分，
   * 取出来交给内核时本来也要按钩子名分派。转型写在登记这一处，读的一侧（{@link hooks}）不必再转第二次。
   */
  use<K extends StageName>(stage: K, middleware: Middleware<K>): void {
    const one = middleware as Middleware;
    let chain = this.chains.get(stage);
    if (chain === undefined) {
      chain = [];
      this.chains.set(stage, chain);
    }
    chain.push(one);
    // 撤的是**这一道**：同一阶段上还挂着别的中间件时，不能把整条链或别人的那一道带走。
    // 撤完那一段空了就把这一档一起删掉 —— 留一个空链，`hooks()` 会给它挂一个什么都不做的钩子，
    // 「这一档上什么都没登记」在折出来的那一份里就看不出来了
    const inChain = chain;
    this.record?.(() => {
      const at = inChain.lastIndexOf(one);
      if (at >= 0) inChain.splice(at, 1);
      if (inChain.length === 0) this.chains.delete(stage);
    });
  }

  /** 这一段链的快照：跑一次动作的人拿的是这一份 */
  of<K extends StageName>(stage: K): readonly Middleware<K>[] {
    const chain = this.chains.get(stage);
    if (chain === undefined) return [];
    return [...chain] as readonly Middleware<K>[];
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
      // 这一处转型是「按钩子名分派」的代价，也是全仓唯一那一处：表按阶段存，内核按钩子名调，
      // 而两者的对应关系由 {@link StageName} 定住 —— 上面那一处转型（`use`）已经把每一条链钉在它自己
      // 那一档上，这里只是在出口处把「哪一档」这件事告诉类型系统一次
      hooks[hookNameOf(stage)] = (ctx?: unknown) => runChain(chain, 0, ctx as StageContext<StageName>);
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
function runChain(
  chain: readonly Middleware[],
  index: number,
  input: StageContext<StageName>,
): Promise<string | void> {
  const middleware = chain[index];
  if (middleware === undefined) return Promise.resolve(undefined);
  return middleware(input, () => runChain(chain, index + 1, input));
}
