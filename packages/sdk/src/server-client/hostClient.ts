/**
 * 对那台常驻宿主的连接：tRPC 的 ws 那一条，只走 `session.*` 那几个过程与订阅。
 *
 * 帧的形状、id 的分配、订阅的挂上与摘掉都在 `@trpc/client` 里（`createWSClient` 那一格），
 * 与宿主那一侧的 `@trpc/server/adapters/ws` 是同一份实现：这一层只剩三个口
 * （query / mutate / subscribe），以及失败怎么落成 `HostFailure`。
 * 过程名是运行期才有的字符串（来自 SDK 的过程表），所以走 `getUntypedClient`：带类型的代理
 * 要求先有一份路由类型，而这一侧手里只有名字。
 * 这里会出什么错：拿 `query` 去调一条订阅（或反过来），会被对端按「这条路没有这个动词」拒掉。
 *
 * 第二件事只能在这一层判：**宿主还在不在**。
 *
 * `createWSClient` 在连接断了之后自己按退避重开一条，并把挂着的订阅搬到新连接上（`@trpc/client`
 * 的 `reconnect` 与 `handOff`：那条 close 事件里，查询与变更当场失败，订阅被留着重发）。于是
 * 「断了」「正在重连」「宿主已经没了」在 `subscribe()` 那一层长得完全一样 —— 宿主被 SIGKILL 之后
 * 挂着的流既不 `onError` 也不 `onComplete`，一直挂到重连成功为止，而那一次重连永远不会成功（宿主
 * 重启之后端口变了，旧地址上没有人再监听）。旧版客户端把这件事叫 `connection_lost`
 * （`reference/agents/packages/client/src/errors.ts:117`），判据是「断线之后一次调用在
 * `handshakeTimeoutMs` 之内没有成功」（那个数的定义在 `packages/client/src/client.ts:74` 的
 * `DEFAULT_HANDSHAKE_TIMEOUT_MS`，落进字段在 `:105`；判死那一段是 `:187` 的 `probe` 与它里面
 * `:203-217` 那次 race）；这一层手里没有一条可探的调用（探一条就等于往一条死链路上排一条请求，
 * 而它自己也会一直挂着），改判**连接状态离开 `pending` 之后过了多久**（{@link HOST_GONE_AFTER_MS}），
 * 同一个意思、不同的一格。
 *
 * 判死之后做三件事：挂着的每一条流以 `lost` 收场（对端因此收到「这一段看不到了」）、还排着等连接的
 * 调用与订阅当场以 `HostGoneError` 失败、这条窗口上不再往下发新的请求；末了叫一遍 `onGone` 的监听
 * （{@link HostConnection.onGone}），那是 `hostLink.ts` 重新读发现文件的起点。连接再回到 `pending`
 * 那一下把窗口关掉：此时还没有任何一条流被判死过的话，它们照旧活着（tRPC 已经把订阅搬过去了），
 * 判死过的话，此后新挂的订阅照常接上 —— 宿主被重新拉起在同一端口上走的就是这一条。
 *
 * 第三件事是交令牌（{@link HostClientOptions.token}）：宿主对这条连接上的每一次调用都要它，交的是
 * 哪一串由调用方给。交错了不会让这一层连不上 —— 宿主答的是 `auth` / `unauthorized` 那一帧，调用方
 * 拿到的是 `ClientError`，与别的失败同一条路。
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

import type { HostTransport } from "./hostApi.js";
import { HostFailure, HostGoneError } from "./failures.js";

/** 这两个类与判它那一个口都在 `failures.ts`（那一处不引 `ws`，包根拿得到）；这里原样转出去 */
export { HostFailure, HostGoneError, isHostGone } from "./failures.js";

/**
 * 一条流怎么收的场，两态：
 * - `lost`：对端报了一条失败（tRPC 订阅上的 `onError`）把这条流关掉，`cause` 就是那条失败；
 *   宿主没了这一路也落在这一态里（`cause` 是 `HostGoneError`）—— 在这一层它同样是「对端不再往
 *   这一条上发」，分得出来的是 `cause`，不是 `kind`；
 * - `completed`：对端把这条流**正常跑完**（`onComplete`：生成器返回了，没有失败可报）。
 *
 * 两条要分得开：一条订阅的生成器正常返回，在这套代码里只意味着一件事 —— 这一段会话被拆掉了
 * （`packages/sdk/src/session/updates.ts` 的 `sessionUpdates` 只在 `onClosed` 那一支跳出循环），
 * 而失败还要分「这一段不在了」与「路上断了」。上层照这一格说几句不同的话（`agent.ts` 的
 * `streamEnded`），日志里于是说得清是「断了」「宿主没了」还是「正常结束」。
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

export interface HostConnection {
  query(path: string, input: unknown): Promise<unknown>;
  mutate(path: string, input: unknown): Promise<unknown>;
  /**
   * 订阅一条流。这一条流收场时叫一次 `onEnd`：对端报错、对端正常结束、宿主没了走同一条收场路，
   * `kind` 与 `cause` 分得开。自己 `stop()` 的那一次不叫：那边要求的收场，上游没有新事实可听。
   *
   * 连接断着的时候挂一条流不会当场失败：它排在等连接的那一列里，连接回来就接上，断满
   * {@link HOST_GONE_AFTER_MS} 就与别的流一起以 `lost` 收场（`settled` 那时解开，`ended` 为真）。
   */
  subscribe(
    path: string,
    input: unknown,
    onFrame: (frame: unknown) => void,
    onEnd: (end: HostStreamEnd) => void,
  ): HostStream;
  /**
   * 判死那一下叫一次，每一扇断线窗口各一次（断满 {@link HOST_GONE_AFTER_MS} 算判死；此后接上、
   * 再断，又是新的一次）。返回摘掉这一条监听。
   *
   * 这一格是给「重连要不要重新发现」用的（`hostLink.ts`）：没有它，判死这件事只能从某一条流的
   * 收场上看见，而一段会话都没挂的连接上 —— 编辑器刚连上来、还没建会话的那一段 —— 宿主没了外面
   * 一点都不知道。旧版客户端在这一格上是反过来的：它的调用方在 `connection_lost` 之后重走一遍
   * `ensureHost`（`reference/agents/packages/client/src/connection.ts:355`），判死的结论来自一次
   * 探不动的调用（`client.ts:203-217`），这里判死的结论来自断线时长（见文件头）。
   */
  onGone(listener: (cause: HostGoneError) => void): () => void;
  /** 此刻已经判死、还没接回来。`hostLink.ts` 换掉这一条之前靠它确认「旧地址上那台没有自己回来」 */
  readonly gone: boolean;
  /**
   * 这一条连接此刻断着：断开的**那一刻**，由 {@link HostClientOptions.now} 那一格钟写下。
   * `undefined` = 此刻连接在手上。
   *
   * 为什么要有这一格：那一格钟写下的值原先只在这一层里当「断没断」的开关用，外面读不到，于是注入一格
   * 固定钟这件事在整条路上没有一处可验；而「这台宿主从什么时候开始不在」本来也是这一条连接的事实。
   * 读它不改变这一层的任何行为。
   */
  readonly lostAt: number | undefined;
  /**
   * 收工：挂着的流以 `lost` 收场、排着等连接的当场失败、在飞的那些**当场中止**（上层按
   * `HostFailure` 收到，`server-client/errors.ts` 折成 `connection_lost`），此后这一条上不再往下发新的
   * 请求。重复调用是同一趟。
   *
   * 那一格中止不是可选的：`socket.close()` 默认先等还没回来的答复，而对端答不答不是这一侧说了算的
   * —— 少了它，收工这一步自己挂住（`dev-docs/ledger/LESSONS.md` 第 3、4 处）。
   */
  close(): Promise<void>;
}

/**
 * 把这条路摆成 SDK 那一份 `HostTransport`（`../server-client/hostApi.ts`，同目录那一个）：
 * 三档各有其一，只有 `subscribe` 那一处形状要挪一下 —— 这条路交回的是同步的 {@link HostStream}，
 * 而 SDK 那一格要的是 `Promise<{ stop, settled }>`；收场那一路一格不动（`onEnd` 的语义照旧由这一层
 * 定：对端报错、对端跑完、宿主没了都叫一次，自己 `stop()` 的那一次不叫）。
 *
 * 为什么不干脆 `implements HostTransport`：差的就是这两处（返回的不是 Promise、`onEnd` 的参数不是
 * 可省的），而这条路是 ACP 那一侧在用的，为了对齐形状去改它的行为与句子不划算。
 * 挪这一下之后，`hostApiOf(hostTransportOf(connection))` 就是一张按过程表派生的调用口 ——
 * 这一层不必知道自己手上是哪一条过程名，客户端也不必知道下面是 ws。
 *
 * 这里会出什么错：`settled` 忘了带过去（交回一个空的那一格），调用方就等不到「对端答复过」，于是把
 * 一条已经挂上的流当成还没挂上、重挂一遍；`stop` 包成新函数而不是转给 `stream.stop()`，重复停就不再
 * 只走一次，对端会收到第二遍退订。
 */
export function hostTransportOf(connection: HostConnection): HostTransport {
  return {
    query: (name, input) => connection.query(name, input),
    mutate: (name, input) => connection.mutate(name, input),
    subscribe: async (name, input, onFrame, onEnd) => {
      const stream = connection.subscribe(name, input, onFrame, (end) => onEnd(end));
      return { settled: stream.settled, stop: () => stream.stop() };
    },
  };
}

/**
 * 连接断了多久算「宿主不在了」—— **缺省值**，调用方可以从 {@link HostClientOptions.goneAfterMs} 给一个
 * 别的（线上那条路不传，行为就是这个数）。
 *
 * 五秒。旧版那一侧等一次调用等十秒（`reference/agents/packages/client/src/client.ts:74` 的
 * `DEFAULT_HANDSHAKE_TIMEOUT_MS`），那十秒是「拉起宿主 + 一次往返」的预算；这一层要等的只是一条已经
 * 挂着的连接重新立起来，短一半仍有余量 —— 同一端口重新拉起的宿主要一两秒才 listen、才写出发现文件，
 * 五秒里容得下几次重连（见 {@link reconnectDelay}）。再长没有意义：编辑器那边一条死流挂着什么都不会
 * 再来，早一点说「看不到了」比晚一点准要紧。
 *
 * 为什么这一格要能换：判死的判据是「断满这么久」，而**「这么久」是一个判断，不是事实** —— 一条连接
 * 到本机宿主断了多久算没了，与一条跨机器的链路不一样，用例里更是三五秒太长。写死在这里的话，
 * 每一条要演判死的用例都得真等满这五秒，而它们要验的是「断满上界就判死」这件事本身。
 */
const HOST_GONE_AFTER_MS = 5_000;

/**
 * 探活：多久发一次 `PING`、等多久 `PONG`。
 *
 * 宿主被 SIGKILL 时内核替它发 FIN，那一路的 close 事件当场就到，用不上探活；探活收的是
 * 「socket 还在、对端不理人」那一路（宿主被冻住、链路半开）。`PONG` 的等待给到三秒：宿主的事件循环
 * 偶尔会被一次大的同步读盘占住，等太短会把一条好连接判死、白重连一次。
 */
const KEEP_ALIVE_INTERVAL_MS = 5_000;
const KEEP_ALIVE_PONG_TIMEOUT_MS = 3_000;

/**
 * 重连的间隔：0 / 250 / 500 / 1000 / 1000…（`attemptIndex` 是第几次重试）。
 *
 * 缺省那一份是 `1s * 2^attemptIndex` 封顶 30 秒（`@trpc/client` 的 `exponentialBackoff`）。
 * 那个 30 秒与本文件的五秒上界撞在一起就自相矛盾：宿主被重新拉起在同一端口上之后，这条连接可能
 * 还要等半分钟才接上，而这半分钟里每一次 `session/resume` 都落在「判死」那一格里、直接失败。
 * 上限压到一秒：重连的代价只是一条空 socket，而断了之后马上接上比省那两个往返要紧。
 */
function reconnectDelay(attemptIndex: number): number {
  return attemptIndex === 0 ? 0 : Math.min(250 * 2 ** (attemptIndex - 1), 1_000);
}

/**
 * `ws` 的客户端选项里 `closeTimeout` 那一格没有进 `@types/ws`，运行时是认的
 * （`ws/lib/websocket.js` 的 `initAsClient` 把它读进 `_closeTimeout`，缺省 30 秒）。
 */
type TunedOptions = WebSocket.ClientOptions & { closeTimeout?: number };

/**
 * 这一层用的那一份 `ws` 客户端：`@trpc/client` 只把 url 传进来（`new this.WebSocketPonyfill(url)`，
 * `node_modules/@trpc/client/dist/wsLink-DYx-NUSN.mjs` 的 `WsConnection.open()`），其余每一格都取
 * `ws` 自己的缺省，而那两个缺省值都是 30 秒：
 * - `closeTimeout`：发完关闭帧之后等对端回执的时限。对端僵住了（被 SIGSTOP、链路半开）就永远等不到，
 *   而 keepAlive 发现「没回 PONG」的做法正是 `ws.close()` —— 于是「三秒没回 PONG」变成「三十三秒之后
 *   才真的断开」；
 * - `handshakeTimeout`：重连时那一条新 socket 等握手答复的时限，同样卡在一个僵住的对端上。
 * 两格都压到一秒级：这一层要的是「对端不理人就当它没了」，不是等它回心转意。
 */
class WatchingWebSocket extends WebSocket {
  constructor(url: string | URL) {
    const tuned: TunedOptions = { closeTimeout: 1_000, handshakeTimeout: 3_000 };
    super(url, [], tuned);
  }
}

/** 表里那一条：外面拿到的是 {@link HostStream}，`end` 只在 `connectHost` 里面用 */
interface LiveStream extends HostStream {
  end(outcome: HostStreamEnd | undefined): void;
}

/** 排队等连接的那一格：连接回来（`undefined`）或者这一次窗口判死了（带那条失败）时叫一次 */
type Waiting = (cause: Error | undefined) => void;

export interface HostClientOptions {
  /**
   * 断多久算「宿主不在了」（{@link HOST_GONE_AFTER_MS} 那一格的替身）。缺省五秒。
   *
   * 这一格决定两件事，两件都跟着它走：那条 `HostGoneError` 里写着的 `waitedMs`（句子按它拼），以及
   * 判死那一下什么时候来。所以判据仍然是「断满这么久就算没了」，只是这个「这么久」由调用方给 ——
   * 给它一个数不会让它提前判、也不会让它晚判，换的只是那个界。
   */
  readonly goneAfterMs?: number;
  /**
   * 连上去要交的那一串令牌（明文）。宿主对每一条连接上的每一次调用都要它，所以这一格必给。
   *
   * 这一层不猜它从哪儿来：本机那一串在 `<数据根>/v2/run/token`（`credential/local.ts` 的
   * `localToken`，`hostLink.ts` 那个本机客户端就把它读进来了），远端那一串是调用方记着的那个
   *（客户端仓的「记住密码」）。不在这里读文件的话：一条链到远端的连接会去读自己这台机器的数据根，
   * 而那一个与它要连的那一台无关。
   */
  readonly token: string;
  /**
   * 读此刻的钟（毫秒）。缺省就是 `Date.now` —— 那是**默认实现**，不是兜底：客户端不持 `App`、拿不到
   * `AppDeps`，所以它这一层的钟只能由调用方注入，而「不注入」这件事得有一个确定的含义。
   *
   * 这一层用它的地方只有一处：{@link HostConnection.lostAt}（连接断开的那一刻）。用例注入一格固定
   * 的钟，好断言那一刻写下的就是给它的那个数，而不必与真时间赛跑。
   */
  readonly now?: () => number;
}

export async function connectHost(
  url: string,
  options: HostClientOptions,
): Promise<HostConnection> {
  /** 这一条连接的判死上界：调用方给的，或者 {@link HOST_GONE_AFTER_MS} */
  const goneAfterMs = options.goneAfterMs ?? HOST_GONE_AFTER_MS;
  /** 这一层的钟：调用方给的，或者 `Date.now`（{@link HostClientOptions.now}） */
  const now = options.now ?? Date.now;
  const socket = createWSClient({
    url,
    // 令牌走握手那一帧（tRPC 的 `connectionParams`），不走 URL：查询串会进访问日志与代理日志，
    // 而这一格只在连接建立那一刻出现一次。宿主那一侧从同一个地方读它（`server/trpc.ts` 的
    // `tokenOf`）。
    connectionParams: { token: options.token },
    // `ws` 那一份实现：本仓用它起服务，两头的握手因此是同一套。子类只是为了压那两个 30 秒的超时
    // （见 {@link WatchingWebSocket}）
    WebSocket: WatchingWebSocket as unknown as typeof globalThis.WebSocket,
    // 探活与重连的节奏：见文件头与上面那两格
    keepAlive: {
      enabled: true,
      intervalMs: KEEP_ALIVE_INTERVAL_MS,
      pongTimeoutMs: KEEP_ALIVE_PONG_TIMEOUT_MS,
    },
    retryDelayMs: reconnectDelay,
  });
  const host = getUntypedClient(
    createTRPCClient<AnyRouter>({ links: [wsLink({ client: socket })] }),
  );
  try {
    await connected(socket, url);
  } catch (cause) {
    // 这一条 socket 自己会一直重连（{@link reconnectDelay} 的退避封顶一秒），关不掉就把本进程的
    // 事件循环一直撑住：`acp` 失败路径实测的后果是「栈打出来了、退出码是 1、进程不退」，编辑器那边
    // 看到的是一个挂着不动的进程。旧版同一处也是先收干净再抛（`probe` 失败之后那句 `close()`，
    // `reference/agents/packages/client/src/client.ts:121-127` 的 `handshake`）。
    await socket.close();
    throw cause;
  }

  /** 挂着的流：`close` 时逐条摘掉，判死时逐条收场 */
  const streams = new Set<LiveStream>();
  /** 此刻还排着等连接的调用与订阅：判死那一下一起收场 */
  const waiting = new Set<Waiting>();
  /**
   * 在飞的那些调用（已经发出去、还没等到答复）：收工时一起中止，让每一条都有一个确定的终局。
   *
   * 为什么非得有这一格：`@trpc/client` 的 `close()` 默认「不丢答复」—— 它先等已经发出去、还没回来的
   * 那几条（`WsClient.close()` 里那句 `await Promise.all(requestsToAwait)`），而对端不理人时那些请求
   * 永远不回来，于是收工这一步自己挂住（`dev-docs/ledger/LESSONS.md` 第 4 处「收工这一步自己挂住」）。
   * 中止之后 tRPC 把它们从那份等待里摘掉，`close()` 等的那一份当场变空；中止本身也让那几条调用当场
   * 失败（第 3 处「在飞的请求无界」），上层按 {@link HostFailure} 收到，`server-client/errors.ts` 折成
   * `connection_lost`。
   */
  const inflight = new AbortController();
  /** 判死那一下要叫的人（`hostLink.ts` 的重新发现） */
  const goneOnlookers = new Set<(cause: HostGoneError) => void>();
  /** 连接断开的那一刻；`undefined` = 此刻连接在手上 */
  let lostAt: number | undefined;
  /** 这一扇窗口已经判死了：还断着的时候新来的等待直接拿它收场 */
  let gone: HostGoneError | undefined;
  let goneTimer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  /** 连接断了：开始给这一扇窗口计时，已经在断线里就不重来 */
  const unlinked = (): void => {
    if (lostAt !== undefined) return;
    lostAt = now();
    goneTimer = setTimeout(declareGone, goneAfterMs);
    // 不为这一格把进程留住：`acp` 那边的进程本来就挂在 stdin 上
    goneTimer.unref?.();
  };

  /**
   * 连上了：这一扇窗口就此关掉，排着的调用与订阅各自接上（订阅在这一刻才真的发出去）。
   * 一道断线窗口里可能先后判死又接上：判死过之后新的订阅是新的等待，不会在这里被判死。
   */
  const linked = (): void => {
    lostAt = undefined;
    gone = undefined;
    stopGoneTimer();
    for (const waiter of [...waiting]) {
      waiting.delete(waiter);
      waiter(undefined);
    }
  };

  const stopGoneTimer = (): void => {
    if (goneTimer === undefined) return;
    clearTimeout(goneTimer);
    goneTimer = undefined;
  };

  /**
   * 断满上界：这一扇窗口里排着与挂着的全部以「宿主没了」收场。
   * 一条流先收场再摘表（`end` 自己摘），排着等连接的流由它自己那一格收场 —— 两条路都落到同一个
   * `lost`，上层于是只写一行说得清的日志、只发一片「看不到了」。
   *
   * 叫监听排在流收场之后：上层（`agent.ts` 的 `streamEnded`）先要把那一片 `unknown` 发出去、
   * 把这一行写掉，`hostLink.ts` 那一边的重新发现是这一件事之后的事 —— 反过来，重新发现可能先连上
   * 一台新宿主、再回头收旧那一条的流，对端看到的两件事就乱了序。
   */
  function declareGone(): void {
    goneTimer = undefined;
    const cause = new HostGoneError(url, goneAfterMs);
    gone = cause;
    for (const waiter of [...waiting]) {
      waiting.delete(waiter);
      waiter(cause);
    }
    for (const stream of [...streams]) stream.end({ kind: "lost", cause });
    for (const listener of [...goneOnlookers]) listener(cause);
  }

  const watch = socket.connectionState.subscribe({
    next(state) {
      if (state.state === "pending") linked();
      else unlinked();
    },
  });

  /** 关掉之后的调用当场失败：`WsClient` 关完之后下一条调用会让它再开一条 socket */
  const closedError = (): Error =>
    new Error(`到宿主「${url}」的连接已经关了：这一次调用发不出去，重开一个客户端再试`);

  /**
   * 等到连接在手上：连着就往下走；断着就排在那一列里；这一扇窗口已经判死了就当场失败。
   * 排着的那一段时间里连接回来了，`linked()` 会把它放行。
   */
  function ready(): Promise<void> {
    if (closed) return Promise.reject(closedError());
    if (gone !== undefined) return Promise.reject(gone);
    if (lostAt === undefined) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      waiting.add((cause) => (cause === undefined ? resolve() : reject(cause)));
    });
  }

  return {
    query: async (path, input) => {
      await ready();
      // 信号挂在收工那一格上：`close()` 一叫，这一条当场结束，不必等对端（见 `inflight`）
      return ask(() => host.query(path, input, { signal: inflight.signal }));
    },
    mutate: async (path, input) => {
      await ready();
      return ask(() => host.mutation(path, input, { signal: inflight.signal }));
    },

    subscribe(path, input, onFrame, onEnd): HostStream {
      let settle: () => void = () => {};
      const settled = new Promise<void>((resolve) => {
        settle = resolve;
      });
      /** 这一条流收场了没有：四条路（对端报错、对端跑完、宿主没了、我们 `stop`）都从这里过，只走一次 */
      let ended = false;
      /** 真的挂上之后才有：还在等连接的那一段里是 `undefined` */
      let unsubscribe: (() => void) | undefined;
      /** 还排在等连接那一列里时的那一格：判死与重连都要靠它摘掉自己 */
      let queued: Waiting | undefined;

      /**
       * 收场：摘表、解开 `settled`、把「这一条收场了」交上去。
       *
       * `onComplete` 走这里，而不是从前那样只 `settle()`：只解开等待的话，一条**正常结束**的流在
       * 这一层与「什么都没发生」长得一样 —— 上层既不知道它已经结束（`agent.ts` 的 `attach()` 于是
       * 把一条已经 resolve 的流当成还活着的那一条），也没有人把这件事说出去。这一段被别的路径关掉时
       * （另一个客户端 `session.close`、宿主换手把它换了）走的正是这条路。
       *
       * `outcome` 是 `undefined` 只可能是我们自己 `stop()`：那一次收场是这边要的，不往上叫。
       *
       * 退订排在收场之后，而不是只由 `stop()` 做：`lost` 里那一格（宿主没了）必须退订 —— tRPC 在
       * 重连之后会把还挂着的订阅搬到新连接上，不退订的话这一条已经收场的流会在新连接上又活过来，
       * 上层拿到一片它以为不会再有的更新。
       */
      const end = (outcome: HostStreamEnd | undefined): void => {
        if (ended) return;
        ended = true;
        if (queued !== undefined) {
          waiting.delete(queued);
          queued = undefined;
        }
        const drop = unsubscribe;
        unsubscribe = undefined;
        streams.delete(stream);
        settle();
        if (outcome !== undefined) onEnd(outcome);
        drop?.();
      };

      const stream: LiveStream = {
        settled,
        get ended(): boolean {
          return ended;
        },
        stop(): void {
          // 先收场再退订：收场只走一次，重复 `stop` 也就只退一次，对端不会收到第二遍
          // `subscription.stop`；对端在退订之后补来的那条 `onComplete` 由 `end` 里那一格挡住
          if (ended) return;
          end(undefined);
        },
        end,
      };
      // 先入表再订阅：`end` 与 `stop` 都按这一条把表里那一格摘掉
      streams.add(stream);

      /** 真的发出去：连接在手上、或者刚刚回到手上时走这里 */
      const open = (): void => {
        const subscription = host.subscription(path, input, {
          onStarted: () => settle(),
          // 第一片也算答复：对端没走 `started` 就直接出数据时，这里不能一直等着
          onData: (frame) => {
            settle();
            onFrame(frame);
          },
          // 这一条流断了（比如这一段会话不在了）：库里此后不再往这一条上发
          onError: (cause) => end({ kind: "lost", cause }),
          // 对端把这一条跑完了（这一段会话被拆掉）：与断掉同一条收场路，只是没有失败可报
          onComplete: () => end({ kind: "completed" }),
        });
        // 发出去之前这一刻就已经收场了（判死那一下正好落在同一步里）：这一条订阅留着只会在
        // 重连之后又活过来，当场退掉
        if (ended) {
          subscription.unsubscribe();
          return;
        }
        unsubscribe = () => subscription.unsubscribe();
      };

      if (closed || gone !== undefined) {
        // 关掉了、或者这一扇窗口已经判死而宿主还没回来：当场收场，别让 `attach()` 去等一个
        // 不会来的答复。延到下一个微任务再收：上层拿到这一条之后才把「它收场了」听走
        //（`agent.ts` 的 `attach()` 是「先入表、再等 `settled`」）。
        const cause = closed ? closedError() : gone;
        queueMicrotask(() => end({ kind: "lost", cause }));
      } else if (lostAt === undefined) {
        open();
      } else {
        // 断着：排在等连接那一列里。连接回来就真的挂上，断满上界就与别的流一起收场
        queued = (cause) => {
          queued = undefined;
          if (ended) return;
          if (cause !== undefined) {
            end({ kind: "lost", cause });
            return;
          }
          open();
        };
        waiting.add(queued);
      }
      return stream;
    },

    onGone(listener: (cause: HostGoneError) => void): () => void {
      goneOnlookers.add(listener);
      return () => {
        goneOnlookers.delete(listener);
      };
    },

    get gone(): boolean {
      return gone !== undefined;
    },

    get lostAt(): number | undefined {
      return lostAt;
    },

    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      stopGoneTimer();
      // 关掉之后不会再有判死：留着监听只会让上层的重新发现挂在一条已经收场的连接上
      goneOnlookers.clear();
      // 排在等连接里的那些不会再有答复：先让它们失败，别把它们留在一条关掉的连接上
      const closing = closedError();
      for (const waiter of [...waiting]) {
        waiting.delete(waiter);
        waiter(closing);
      }
      watch.unsubscribe();
      for (const stream of [...streams]) stream.stop();
      /*
       * 在飞的那些：先中止，再等 socket。
       *
       * 次序不能反 —— `socket.close()` 会先等已经发出去、还没回来的那几条（LESSONS 第 4 处那条判据），
       * 而答不答不是这一侧说了算的；中止之后每一条当场以 `HostFailure` 失败（上层折成
       * `connection_lost`），`close()` 等的那一份也就空了。
       */
      inflight.abort();
      // 关的是那一条 socket：重连停在这里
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
 *
 * 这三格是宿主那一侧填的（`packages/sdk/src/server/trpc.ts` 的 `errorFormatter`），过线的失败一定带着
 * 它们；它们说的是
 * 宿主自己那一套分类与业务码（`not-found` 下面还分 `session-missing` 与 `procedure-missing`），
 * 而业务码只有这里读得到。
 *
 * 不回读 tRPC 自己的码（`cause.shape.code` / `cause.data.code`）：那一格与 `data.hostCategory` 是
 * 同一件事的两种说法 —— 分类按 `CODE_OF_CATEGORY` 映过去，`data.httpStatus` 也跟着它 ——
 * 所以按它分支今天也分得出「会话不在了」与「宿主炸了」。读分类这一格只是省掉一次反向查表：字符串
 * 在这里就是分类本身，而码表那一头还写着 tRPC 自己的名字。
 *（这一句在 `355bb63f` 之前说的不是这样：那时宿主抛的 `HostError` 在 tRPC 边界上被一律收成内部
 * 错误，`shape.code` 恒为内部错误那一档，两件事在那个码上确实分不开。）
 *
 * 连不上、连接断了这一类没有过线的失败原样交回去：它们不是宿主答的，没有分类可挑。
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
            reject(
              new Error(`连不上宿主「${url}」：${describe(state.error)}`, { cause: state.error }),
            ),
          );
        }
      },
    });
    // 订阅那一刻就已经连上：上面那次回调跑在 subscribe 返回之前，订阅还挂着，这里摘掉
    if (settled) watch.unsubscribe();
  });
}

/**
 * 一句话说清一个来路不明的失败：`state.error` 是 `createWSClient` 那边给的（多半是 node 的原话），
 * 原样接在中文句子后面，不翻译。写法与 `sdk/src/shared/document.ts` 的同名函数同一处口径。
 */
function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
