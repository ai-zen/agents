/**
 * ACP 这一层要那一个东西：按过程名调三档动词，外加一个版本号。
 *
 * 为什么单独立一份、不直接用某条连接的接口：这一层只做方法到过程的映射与失败分类，它不知道对面
 * 是谁 —— 今天喂进来的是进程内分发（同一台 App 的过程表），从前是一条 ws 链接。两个实现各自满足
 * 这四格就行，这一层跟着换的只是那一个传进来的对象。
 *
 * 为什么没有 `close()` / `current()` / `onGone()`：这一层一次都不用它们（关连接是接线那一层的事）。
 * 把用不到的格子写进这一份，图的是一个「与连接同形」的安心，代价是每个实现都得假装有。
 */
import type { HostStream, HostStreamEnd } from "../link/stream.js";

export interface AcpHost {
  query(name: string, input: unknown): Promise<unknown>;
  mutate(name: string, input: unknown): Promise<unknown>;
  /**
   * 挂一条流：`onFrame` 收一片，收场叫一次 `onEnd`。交回的那一格带 `settled`（对端对这条流有过
   * 一次答复）与 `ended`（这一条已经收场）—— `agent.ts` 的 `attach()` 靠这两格判「挂上了没有」
   * 「还要不要重挂」。
   */
  subscribe(
    name: string,
    input: unknown,
    onFrame: (frame: unknown) => void,
    onEnd: (end: HostStreamEnd) => void,
  ): Promise<HostStream>;
  /** 身后这台宿主自报的版本号：只在 `host.initialize` 问不到 `versions` 那一格时兜底 */
  version(): string;
}
