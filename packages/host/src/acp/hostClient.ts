/**
 * 对那台常驻宿主的连接：tRPC 的 ws 那一条，只走 `session.*` 那几个过程与订阅。
 *
 * 帧的形状、id 的分配、订阅的挂上与摘掉都在 `@trpc/client` 里（`createWSClient` 那一格），
 * 与宿主那一侧的 `@trpc/server/adapters/ws` 是同一份实现：这一层只剩三个口
 * （query / mutate / subscribe），以及失败怎么落成 `HostFailure`。
 * 过程名是运行期才有的字符串（来自 SDK 的过程表），所以走 `getUntypedClient`：带类型的代理
 * 要求先有一份路由类型，而这一侧手里只有名字。
 * 这里会出什么错：拿 `query` 去调一条订阅（或反过来），会被对端按「这条路没有这个动词」拒掉。
 */
import {
  createTRPCClient,
  createWSClient,
  getUntypedClient,
  isTRPCClientError,
  wsLink,
  type TRPCWebSocketClient,
} from "@trpc/client";
import type { AnyRouter } from "@trpc/server";
import WebSocket from "ws";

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

/** 一条挂着不动的流：`stop` 之后这一段会话上的更新不再往这边来 */
export interface HostStream {
  /**
   * 对端对这条流有过一次答复：挂上了，或者当场拒了。等它不是等成功 —— 失败照旧落到 `onLost`。
   *
   * 要等这一格再对外说「这一段接上了」：宿主是收到订阅请求之后才去登记那些监听，这之前发生的
   * 更新没有人收。实测的顺序是订阅与紧随其后的那一次投递打包成同一帧发出去，宿主把同一帧里的
   * 几条并发跑 —— 不等这一格，投递里那一片 `user_message` 就在登记之前发掉了，客户端永远收不到。
   */
  readonly settled: Promise<void>;
  stop(): void;
}

export interface HostConnection {
  query(path: string, input: unknown): Promise<unknown>;
  mutate(path: string, input: unknown): Promise<unknown>;
  /** 订阅一条流；订阅自己断了的时候叫 `onLost` */
  subscribe(
    path: string,
    input: unknown,
    onFrame: (frame: unknown) => void,
    onLost: (cause: unknown) => void,
  ): HostStream;
  close(): Promise<void>;
}

export async function connectHost(url: string): Promise<HostConnection> {
  const socket = createWSClient({
    url,
    // `ws` 那一份实现：本仓用它起服务，两头的握手因此是同一套
    WebSocket: WebSocket as unknown as typeof globalThis.WebSocket,
  });
  const host = getUntypedClient(
    createTRPCClient<AnyRouter>({ links: [wsLink({ client: socket })] }),
  );
  await connected(socket, url);

  /** 挂着的流：`close` 时逐条摘掉，此后这一段会话上的更新不再往这边来 */
  const streams = new Set<HostStream>();

  return {
    query: (path, input) => ask(() => host.query(path, input)),
    mutate: (path, input) => ask(() => host.mutation(path, input)),

    subscribe(path, input, onFrame, onLost): HostStream {
      let settle: () => void = () => {};
      const settled = new Promise<void>((resolve) => {
        settle = resolve;
      });
      const subscription = host.subscription(path, input, {
        onStarted: () => settle(),
        // 第一片也算答复：对端没走 `started` 就直接出数据时，这里不能一直等着
        onData: (frame) => {
          settle();
          onFrame(frame);
        },
        // 这一条流断了（比如这一段会话不在了）：库里此后不再往这一条上发
        onError: (cause) => {
          settle();
          onLost(cause);
        },
        onComplete: () => settle(),
      });
      const stream: HostStream = {
        settled,
        stop(): void {
          // 先摘表再退订：重复 `stop` 只退一次，对端也就不会收到第二遍 `subscription.stop`
          if (!streams.delete(stream)) return;
          settle();
          subscription.unsubscribe();
        },
      };
      streams.add(stream);
      return stream;
    },

    async close(): Promise<void> {
      for (const stream of [...streams]) stream.stop();
      // 关的是那一条 socket：路上还没答的调用随之收场，重连也停在这里
      await socket.close();
    },
  };
}

/** 一次调用：宿主答的失败落成 `HostFailure`，别的一律原样往上抛 */
async function ask(call: () => Promise<unknown>): Promise<unknown> {
  try {
    return await call();
  } catch (cause) {
    throw failureOf(cause);
  }
}

/**
 * 那一帧里的失败：句子是我们的成品句，业务码与分类在 `data` 下
 * （`hostCode` / `hostCategory` / `hostDetails`）。
 * 连不上、连接断了这一类没有过线的失败原样交回去：它们不是宿主答的，没有分类可挑。
 * 这里会出什么错：拿 `cause.shape.code` 去分支 —— 那是 tRPC 自己的数字码，同一件事在这一边
 * 就成了另一个码，会话不在了与宿主炸了分不开。
 */
function failureOf(cause: unknown): unknown {
  if (!isTRPCClientError(cause)) return cause;
  const data = (cause.data ?? {}) as Record<string, unknown>;
  return new HostFailure(
    typeof data["hostCategory"] === "string" ? data["hostCategory"] : undefined,
    typeof data["hostCode"] === "string" ? data["hostCode"] : undefined,
    cause.message,
    data["hostDetails"],
  );
}

/**
 * 等到第一条连接真的挂上：`createWSClient` 自己在后台重试，不等这一下就返回 ——
 * 此后每一次调用都排进一条可能永远连不上的连接，失败要到很久以后才落下来。
 * `connectionState` 是 BehaviorSubject：订阅时先放一遍当前状态，所以「早就连上了」那一路
 * 会在 `subscribe` 返回之前就跑完，那一次 `watch` 还没有值。
 * 这里会出什么错：第一次就连不上时一直重试、调用方永远等不到答复，`acp` 连「宿主不在」都报不出来。
 */
function connected(socket: TRPCWebSocketClient, url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let watch: { unsubscribe(): void } | undefined;
    const settle = (outcome: () => void): void => {
      if (settled) return;
      settled = true;
      watch?.unsubscribe();
      outcome();
    };
    watch = socket.connectionState.subscribe({
      next(state) {
        if (state.state === "pending") settle(resolve);
        else if (state.state === "connecting" && state.error !== null) {
          settle(() =>
            reject(new Error(`Cannot reach the host at ${url}`, { cause: state.error })),
          );
        }
      },
    });
    // 订阅那一刻就已经连上：上面那次回调跑在 subscribe 返回之前，订阅还挂着，这里摘掉
    if (settled) watch.unsubscribe();
  });
}
