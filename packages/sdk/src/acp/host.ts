/**
 * ACP 这一层调过程的那一端：按过程名查、改、订。
 *
 * 为什么单独立一份、而不直接用某条连接或某个分发器的接口：`AcpAgent` 只做方法到过程的映射与失败
 * 分类，它不知道对面是谁 —— 今天喂进来的是进程内分发（`hostDispatchOf(app)`，同一台 App 的过程表），
 * 从前是一条 ws 链接。两个实现各自满足这三格就行，因此换后端时 `agent.ts` 一行都不用动。
 *
 * 为什么没有 `close()` / `current()` / `onGone()`：`agent.ts` 一次都不用它们，关连接与判死是接线那一层
 * 的事。版本号也不在这里：它由 `AcpAgent` 构造时单独交进来的那一格给（见 `AcpAgent` 的构造函数），
 * 而那一格的值不随后端变。
 */
import type { HostStream, HostStreamEnd } from "../link/stream.js";

export interface AcpHost {
  query(name: string, input: unknown): Promise<unknown>;
  mutate(name: string, input: unknown): Promise<unknown>;
  /**
   * 挂一条流：`onFrame` 收一片，收场时叫一次 `onEnd`。交回的那一格带 `settled`（对端对这条流有过一次
   * 答复）与 `ended`（这一条已经收场），因为 `agent.ts` 的 `attach()` 靠这两格判「挂上了没有」与
   * 「还要不要重挂」。
   */
  subscribe(
    name: string,
    input: unknown,
    onFrame: (frame: unknown) => void,
    onEnd: (end: HostStreamEnd) => void,
  ): Promise<HostStream>;
}
