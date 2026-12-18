import { HostError, internalError } from "./hostError.js";

/**
 * 一条挂着的过程流：界面上「这一条挂上了没有 / 还能不能来片 / 怎么停」这三格，与它怎么收场。
 *
 * 为什么住在 `link/` 而不是某一条连接那一侧：这两份形状里没有一格是传输的（没有 ws、没有 tRPC、
 * 没有 socket）。谁按过程名挂一条流（进程内分发、ws 客户端）就交回这两个，调用方只认它们 ——
 * 写在某个传输旁边的话，第二个传输要交同一样东西就只得往那一份里 import。
 */

/**
 * 一条流怎么收的场，两态：
 * - `lost`：对端报了一条失败把这条流关掉，`cause` 就是那条失败（ws 那一路：宿主没了也落在这一态里，
 *   `cause` 是 `HostGoneError`）—— 分得出来的是 `cause`，不是 `kind`；
 * - `completed`：把这条流正常跑完（生成器返回了，没有失败可报）。
 *
 * 两条要分得开：一条订阅的生成器正常返回，在这套代码里只意味着一件事 —— 这一段会话被拆掉了
 * （`packages/sdk/src/session/updates.ts` 的 `sessionUpdates` 只在 `onClosed` 那一支跳出循环），
 * 而失败还要分「这一段不在了」与「路上断了」。
 */
export type HostStreamEnd =
  { readonly kind: "lost"; readonly cause: unknown } | { readonly kind: "completed" };

/** 一条挂着不动的流：`stop` 之后这一段会话上的更新不再往这边来 */
export interface HostStream {
  /**
   * 对端对这条流有过一次答复：挂上了，或者当场收场了。等它不是等成功 —— 失败照旧落到 `onEnd`。
   *
   * 要等这一格再对外说「这一段接上了」：宿主是收到订阅请求之后才去登记那些监听，这之前发生的
   * 更新没有人收。实测的顺序是订阅与紧随其后的那一次投递打包成同一帧发出去，宿主把同一帧里的
   * 几条并发跑 —— 不等这一格，投递里那一片 `user_message` 就在登记之前发掉了，客户端永远收不到。
   */
  readonly settled: Promise<void>;
  /**
   * 这一条流已经收场：对端报错、对端正常结束、宿主没了、或者我们自己 `stop` 过。此后它一片都不会
   * 再交上来。
   *
   * 留着这一格是为了让上层分得出「表里那一条还挂着」与「表里那一条早收场了」：`agent.ts` 的
   * `attach()` 靠它判要不要重挂 —— 拿一条已经收场的流去 `await settled` 是等一个早就 resolve 的
   * promise，等完什么都没做，而这一段此后一片更新都收不到。
   */
  readonly ended: boolean;
  stop(): void;
}

/**
 * 把一条「一片一片交出来」的异步迭代器挂成一条流：`onFrame` 收一片，收场叫一次 `onEnd`，交回那一格
 * `HostStream`。进程内那一条（`Sessions.watch`）与它后面用的人（`AcpAgent.attach`）都只认这两份形状。
 *
 * `settled` 在**第一片到手**那一刻解开（头一次 `next()` 就收场的话，在收场那一刻解开）：这正是「这一条
 * 挂上了」的意思 —— `sessionUpdates` 的生成器第一件事是等一段活物，等到了就说明这一段真的挂上了；等
 * 不到就是当场收场，因此等 `settled` 的人不会一直挂在那里。
 *
 * `stop()` 先把这一条收掉（此后一片都不再交出去），再叫生成器自己收尾 —— `sessionUpdates` 的
 * `finally` 就是在那儿把监听摘干净的。
 *
 * 迭代器抛出来的那一个按 `HostError` 交出去（本来就是的原样，其余折成 `internal`）：收场那一态里那
 * 一格是给上层读的，读它的人不该按「谁抛的」分两种读法。
 */
export function streamOf(
  iterable: AsyncIterable<unknown>,
  onFrame: (frame: unknown) => void,
  onEnd: (end: HostStreamEnd) => void,
): HostStream {
  const iterator = iterable[Symbol.asyncIterator]();

  /** 这一条流收场了没有：自然跑完、抛了、我们自己 `stop`，三条路都经 `finish`，因此只走一次 */
  let ended = false;
  let settle: () => void = () => {};
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });

  /**
   * 收场：解开 `settled`、把 `ended` 置真、再把那一句交给 `onEnd`。
   *
   * `outcome` 是 `undefined` 的情形只可能是我们自己叫的 `stop()`，而那次收场是这一侧要的，因此不往上
   * 叫（与 ws 那一路 `end` 同一个口径）。
   */
  const finish = (outcome: HostStreamEnd | undefined): void => {
    if (ended) return;
    ended = true;
    settle();
    if (outcome !== undefined) onEnd(outcome);
  };

  /** 后台那一趟：一片一片取、一片一片交，直到跑完、抛了、或者被 `stop` */
  void (async () => {
    try {
      for (;;) {
        const step = await iterator.next();
        // 自己 `stop` 过之后，这一片与后面那些都不算数（`finish` 已经跑过了）
        if (ended) return;
        if (step.done === true) {
          finish({ kind: "completed" });
          return;
        }
        onFrame(step.value);
        settle();
      }
    } catch (cause) {
      finish({ kind: "lost", cause: cause instanceof HostError ? cause : internalError(cause) });
    }
  })();

  return {
    settled,
    get ended(): boolean {
      return ended;
    },
    stop(): void {
      finish(undefined);
      const closing = iterator.return?.();
      if (closing !== undefined) void Promise.resolve(closing).catch(() => {});
    },
  };
}
