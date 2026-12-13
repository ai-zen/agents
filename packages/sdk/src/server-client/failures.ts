/**
 * 连接层的那两个失败：宿主答回来的那一帧折出来的（{@link HostFailure}），与这条路上什么都没有了
 * （{@link HostGoneError}）。
 *
 * 为什么单独一个文件：这两个类要被**两个方向**用到 —— `hostClient.ts` 抛它们，`errors.ts` 折它们，
 * 而 `errors.ts` 折出来的 `ClientError` 要能从包根拿到（`packages/sdk/src/index.ts`）。放在
 * `hostClient.ts` 里的话，包根引 `ClientError` 就顺带把 `ws` 拖进客户端的产物 —— 包根只该放类型与
 * 错误（`index.ts` 上那段注释说的就是这件事）。这两个类一行 `ws` 都不需要，于是挪出来单独一格。
 *
 * 与 `shared/hostError.ts` 那一对的关系：那一对是宿主**抛**的（分类 + 业务码 + 成品句），这一对是
 * 客户端**收到**的（已经过线的失败，或者路上断了的结论）。`errors.ts` 把两样折成 `ClientError`。
 */

/** 宿主那一侧答回来的失败：分类、业务码、成品句子、可选细节，与 `HostError` 那四格一一对上 */
export class HostFailure extends Error {
  constructor(
    readonly category: string | undefined,
    readonly hostCode: string | undefined,
    message: string,
    readonly details: unknown,
  ) {
    super(message);
    this.name = "HostFailure";
  }
}

/**
 * 宿主不在了：这条连接断开之后，超过判死上界（缺省五秒，`hostClient.ts` 的 `HOST_GONE_AFTER_MS`，
 * 可由 `connectHost` 的 `goneAfterMs` 换掉）还没有再连上。
 *
 * `waitedMs` 就是那个上界 —— 句子按它拼，所以换过一个上界之后这句话仍然说得准。
 *
 * 与「这一段会话不在了」（`HostFailure` 的 `not-found`）要分得开：前者是这条路上什么都没有了，
 * 对端能做的是等宿主回来；后者是路上少了一段，对端不要再惦记它。旧版客户端那一格叫
 * `connection_lost`，另外还分「连都没连上」（`host_unavailable`）—— 这一层在 `acp.ts` 里第一次
 * 连不上时是 `ensureHost` 与 `connected()` 报的，走不到这里。
 */
export class HostGoneError extends Error {
  constructor(
    readonly url: string,
    readonly waitedMs: number,
  ) {
    super(`连不上宿主「${url}」：这条连接断开之后 ${waitedMs}ms 之内没有再接上`);
    this.name = "HostGoneError";
  }
}

/** 那条失败是不是「宿主没了」：上层按它把日志那一行说准（`agent.ts` 的 `streamEnded`） */
export function isHostGone(cause: unknown): cause is HostGoneError {
  return cause instanceof HostGoneError;
}
