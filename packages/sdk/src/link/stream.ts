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
