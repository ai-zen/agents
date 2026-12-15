/**
 * 客户端那条路的入口：给一个地址，交回一张按过程表派生的调用口、那条连接本身，以及一个关得掉的把手。
 *
 * 这一层只做三件已经存在的事之间的接线，一件新的都不发明：
 * - `connectHost(url, options)`（`hostClient.ts`）：连上去（交令牌）、探活、判死、重连，ws 与 tRPC 都在那一层；
 * - `hostTransportOf(connection)`（同一个文件）：把那条连接摆成过程表派生的调用口要的三格；
 * - `hostApiOf(transport)`（`hostApi.ts`）：按表把三格折成 `api["session.push"].mutate(…)` 那样的口，
 *   并在客户端这一侧按表上那两份 schema 各验一次。
 *
 * 这一层多出来的只有两件事，都是「调用方要什么」决定的：
 * 1. **失败都折成 `ClientError`**（`./errors.js`）：调用方 `try` 住之后按 `category` 与 `code` 分支，
 *    不必知道线上那一帧长什么样、也不必分「这一条是 tRPC 错还是我自己的错」。
 *    两处照旧原样往外抛，因为它们不是宿主答的失败：`HostApiMismatch`（表漂了、调用方给错了格，客户端
 *    这一侧当场判出来的）与 `ClientError` 自己（再折一遍会把原句与 `cause` 链丢掉）。
 * 2. **一个关得掉的把手**：`close()` 之后在飞的调用当场按 `connection_lost` 结束、挂着的订阅自己收场、
 *    `close()` 自己不等对端（那两件事在 `connectHost` 的 `close()` 里做，这一层只转交，不另养一份状态）。
 *
 * 为什么不把这一层并进 `hostApiOf`：那一层要能喂假传输（进程内调用、用例），它连 `ws` 都不该知道；
 * 也不并进 `connectHost`：那一层是 ACP 那一路在用的，它要的是会话级的三格（`query` / `mutate` /
 * `subscribe` 的原始形状），不是按过程表派生的调用表。
 */
import { clientErrorOf } from "./errors.js";
import { hostApiOf, type HostApiOf, type HostApiRoutes } from "./hostApi.js";
import { connectHost, hostTransportOf } from "./hostClient.js";
import type { HostClientOptions, HostConnection } from "./hostClient.js";

/**
 * 一条连着的宿主。
 *
 * 三格各有其用，不是三种叫法：`api` 是干活的那一只（按过程表派生的调用口），`url` 是这条连接连的
 * 那一个地址（日志与「重连到哪儿去了」要说得出它），`connection` 留给人看判死与重连状态
 * （`gone` / `onGone`）—— 那些是连接自己的事，不该挤进调用口。
 */
export interface ConnectedHostApi<Routes extends HostApiRoutes = readonly []> {
  /** 过程表派生的调用口：`api["session.open"].query({ sessionId })` 那样叫 */
  readonly api: HostApiOf<Routes>;
  /** 这条连接连的地址（`ws://127.0.0.1:PORT` 这一种，来自发现文件或调用方） */
  readonly url: string;
  /** 底下那条连接：判死（`gone`）、判死那一下要叫的人（`onGone`）、原始的三格都在这上面 */
  readonly connection: HostConnection;
  /**
   * 收工：在飞的调用当场按 `connection_lost` 结束，挂着的订阅以 `lost` 收场，此后这一条上不再往下
   * 发新的请求。重复调用是同一趟。**不等对端**：它不会因为一条没人回话的请求挂住。
   */
  close(): Promise<void>;
}

/**
 * 连上一台宿主，交回它的调用口。
 *
 * 连不上就抛 `ClientError`（`code` 是 `internal` / `internal`，句子是那一句中文的「连不上宿主…」）——
 * 与调用期的失败同一个形状，调用方不必为握手单写一条 `try`。
 *
 * `options` 原样交给 `connectHost`，这一层不拆不添：那一层的三格 —— 「断多久算判死」（`goneAfterMs`，
 * 缺省五秒，用例传一个几百毫秒的值）、这一条连接要交的那一串令牌（`token`，必给，见下面那一段），
 * 以及读此刻的钟（`now`，缺省 `Date.now`，见 `HostClientOptions`）。
 *
 * 这里会出什么错：拿 `connection` 绕开 `api` 直接发请求，失败就不会折成 `ClientError`（它折的是
 * `HostFailure`）—— 要按分类与码分支的那一侧，走 `api`。
 */
export async function connectHostApi<Routes extends HostApiRoutes = readonly []>(
  url: string,
  /**
   * 连这一条要交的那三样：断多久算判死（可缺，缺省五秒）、这一条连接要交的那一串令牌（必给），
   * 以及那一格钟（可缺，缺省 `Date.now`）。
   *
   * 令牌由调用方给，这一层不读盘：`url` 指的那一台可能跑在另一台机器上，而本机的
   * `<数据根>/v2/run/token` 与它无关。本机那一串是客户端仓从同一个数据根里读出来交进来的
   *（`credential/local.ts` 的 `localToken`）。
   */
  options: HostClientOptions,
  /**
   * 客户端声明自己认哪几张模块过程表（`TRD.md` §10：核心表之外的名字按模块登记）。
   *
   * 不给就是「只懂核心表」（缺省空元组，与从前逐格相同）。给了哪几张，那几张上的过程名才在 `api` 的
   * 类型里 —— 与「宿主要装那颗插件才有那几条」是同一件事的两端：客户端不认识的模块，它当然也不该调。
   *
   * 它**不**改变线上行为：宿主认不认这个名字由它自己的过程表决定，传多了只会在调用时拿到
   * `not-found` / `procedure-missing` 那一类答复。
   */
  routes?: Routes,
): Promise<ConnectedHostApi<Routes>> {
  let connection: HostConnection;
  try {
    connection = await connectHost(url, options);
  } catch (cause) {
    throw clientErrorOf(cause);
  }
  const transport = hostTransportOf(connection);
  const api = hostApiOf({
    query: (name, input) => folded(transport.query(name, input)),
    mutate: (name, input) => folded(transport.mutate(name, input)),
    subscribe: async (name, input, onFrame, onEnd) => {
      try {
        return await transport.subscribe(name, input, onFrame, (end) => onEnd?.(foldedEnd(end)));
      } catch (cause) {
        throw clientErrorOf(cause);
      }
    },
  }, routes);
  return { api, url, connection, close: () => connection.close() };
}

/**
 * 一次调用的失败折成 `ClientError`。
 *
 * 只包在传输那一格上（`query` / `mutate` / `subscribe`），不包 `hostApiOf` 交回来的调用口：那一层自己
 * 还会抛 `HostApiMismatch`，而它不是宿主答的失败 —— 它是「宿主与本仓的表漂了」或者「调用方给错了格」，
 * 折成 `ClientError` 会把 `cell` 与 zod 那几条原话一起埋掉。
 */
async function folded(answer: Promise<unknown>): Promise<unknown> {
  try {
    return await answer;
  } catch (cause) {
    throw clientErrorOf(cause);
  }
}

/**
 * 订阅收场时那一格：`lost` 的 `cause` 折成 `ClientError`，形状（`kind` 与 `completed` 那一支）不动。
 *
 * 为什么连这一格也要折：订阅的失败不走 `try`/`catch`（它落在一个回调上），而调用方拿到那一片
 * 「看不到了」之后要做的判断与调用失败是同一个 —— 按 `category` / `code` 说几句不同的话
 * （`acp/agent.ts` 的 `streamEnded` 就在这一格上分「断了」「宿主没了」「正常结束」）。
 */
function foldedEnd(end: unknown): unknown {
  if (typeof end !== "object" || end === null) return end;
  const outcome = end as { kind?: unknown; cause?: unknown };
  if (outcome.kind !== "lost") return end;
  return { kind: "lost", cause: clientErrorOf(outcome.cause) };
}
