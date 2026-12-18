/**
 * 接线层：把一张过程表挂成一条线上路由，再把这条路由挂到一条 WebSocket 上。
 *
 * 为什么这一层在 SDK 而不在 `packages/host`：`packages/host` 只留产品决定（数据根、端口、出厂清单、
 * 命令行、进程生命周期），而「过程表怎么变成线上的一条路由」「失败帧长什么样」「一条连接里的现场是哪
 * 几格」三件事与产品无关 —— 换一批过程、换一个端口，这一层一个字都不用改。放在 SDK 里，宿主与将来
 * 的进程内调用共用同一份实现，不会各自手写一遍失败帧。
 *
 * 进来的人要带令牌：每条连接在握手那一帧交一串（`connectionParams` 的 `token` 那一格），路由器
 * 上那一道闸拿它去 `app.credentials.verify()` 问，问不到就把这一次调用答成 `auth` / `unauthorized`
 *（见 `createHostApiRouter` 里的 `gate`）。这一层定的是「令牌从哪一格进来、不成立时那一帧长什么样」；
 * 哪一串算有效是凭证域的事（`credential/`），这一层不存也不判。
 *
 * 产品决定从这里进来，不在这里判：端口与地址、写不写发现文件、发现文件在哪儿、这台是哪一版、服务的是
 * 哪个数据根，全部是 {@link ListenOptions} 上的入参。
 */
import { initTRPC } from "@trpc/server";
import type {
  AnyProcedure,
  AnyRouter,
  TRPCDefaultErrorShape,
  TRPCError,
  TRPC_ERROR_CODE_KEY,
} from "@trpc/server";
import {
  TRPC_ERROR_CODES_BY_KEY,
  getStatusCodeFromKey,
} from "@trpc/server/unstable-core-do-not-import";
import type { WebSocket } from "ws";

import type { ProcedureTable, HandlerContext } from "../link/Procedures.js";
import { mergeProcedures } from "../link/Procedures.js";
import type { App } from "../app/App.js";
import { HostError, internalError } from "../link/hostError.js";
import type { HostErrorCategory } from "../link/hostError.js";
import { writeHostFile } from "./HostFile.js";

/**
 * 一条连接交进过程的现场：根，以及「这条连接还在不在」。
 *
 * 形状不是这一层定的：它由过程表定（`link/Procedures.ts` 的 `HandlerContext`，实现表按它声明每一格）。
 * 这里只给它一个过线那一层的名字 —— 读这一层的人问的是「连过来的那个客户端能拿到什么」，而那个答案
 * 就是这几格。另立一份形状的话，两处迟早对不上，而编译器只会拦住其中一处。
 */
export type HostApiContext = HandlerContext;

/**
 * 路由器那一边的现场：交给过程看的 {@link HostApiContext} 那两格，再加这一条连接在握手时交上来的
 * 令牌。
 *
 * 令牌那一格只给下面那道闸用：它不进 `HandlerContext`（过程实现拿不到它），这一层也不把它写进
 * 任何一句日志、任何一帧失败。为什么不在这里验完就把明文丢掉、改留一个「验过了」的结论：
 * `token revoke` 的用处就是让那一串当场作废，留结论的话，已经连着的那一条在它自己断掉之前一直好使
 * —— 吊销与行上 `revokedAt` 那一格（「什么时候失效」）就对不上了。
 */
export interface ConnectionContext extends HostApiContext {
  /** 客户端在握手那一帧里交上来的那一串明文；没交是 `null`。**只给闸用** */
  readonly token: string | null;
}

/**
 * 令牌在凭证域里查不到时那一句。客户端拿到就上屏（`TRD.md` 附录 A.5），所以是成品句、不是模板。
 *
 * 不区分「没带」「带错了」「已吊销」：客户端对那几种处境的动作是同一个（重新取一次令牌），而把那
 * 一串是什么写进句子，等于把它写进日志。
 */
const TOKEN_REJECTED = "宿主访问令牌无效";

/**
 * 一条过程的实现。
 * 入参声明成 never：任何按自己那份 schema 收入参的实现都接得住它，实现表因此能原样交给路由器，
 * 不必逐个转型。过线那一刻校验过的值由路由器交进来，形状由过程表上的 schema 保证。
 */
export type Handler = (input: never, ctx: HostApiContext) => unknown;

/**
 * 一条失败落到线上那一帧时是哪个 `HostError`。
 *
 * 实现抛的 `HostError` 原样过线，业务码与分类都留着。其余看 tRPC 自己在边界上认出来的那两档：
 * 点名了一个没有的过程是 `not-found`，入参过不了 schema 是 `invalid-params`。剩下的经
 * `internalError` 收成 `internal`，栈与原始对象形状因此不出网。
 *
 * **「过程在、而动词不对」这一档今天没有来路，所以这里没有那一支**：tRPC 的路由是一张「路径 → 一条
 * 过程」的表，一条路径只装一个动词（见下面 `createHostApiRouter` 的装表那一段），于是拿 `query` 去调
 * 一条 `mutation` 时它答的是 `NOT_FOUND`（「No "query"-procedure on path …」），不是
 * `METHOD_NOT_SUPPORTED`。要和那一档分开，只能去解它那句英文，或者自己重写一层派发 —— 前者把一句
 * 实现细节当判据，后者为了一个没人报过的分支换掉整个路由。两样都不做：这种调用落在
 * `not-found` / `procedure-missing` 那一档，与「名字不存在」同一句话，客户端拿到的是
 * 「这条路过不去」（它本来就要把入口关掉）。
 * `unsupported` 这个分类本身照旧有来路：实现那一侧自己抛的（今天有三条业务码），映到 tRPC 的码在
 * `CODE_OF_CATEGORY` 里。
 *
 * 这里会出什么错：全都落进 `internal`，客户端会把「这条路这台宿主没有」与「宿主自己炸了」当成
 * 同一件事 —— 前者该把界面上的入口关掉，后者该报一个 bug。
 */
function foldFailure(shape: TRPCDefaultErrorShape, error: TRPCError): HostError {
  const cause = error.cause ?? error;
  if (cause instanceof HostError) return cause;
  // 这两句里嵌的是 tRPC 自己的原文（它说得出那条过程的名字与哪一格入参不对）：不翻译它，
  // 只在前面把「是哪一件事没成」用中文说一句 —— 客户端上屏的第一眼要看得懂
  if (error.code === "NOT_FOUND") {
    return new HostError("not-found", "procedure-missing", `过程表上没有这一条：${shape.message}`);
  }
  if (error.code === "BAD_REQUEST") {
    return new HostError(
      "invalid-params",
      "input-invalid",
      `这一次调用的入参不成立：${shape.message}`,
    );
  }
  return internalError(cause);
}

/**
 * 分类落到 tRPC 自己的码：分类是给客户端问「这是不是会话不在了」用的，而一帧失败里读者会拿去分支的
 * 就是 `code` 那一格（名字那个与数字那个，见 `errorFormatter`）。表写成一个常量而不是七条分支：
 * 分类加一档时这里漏了，类型当场报错（`Record` 要求七档齐全），而七条 `if` 漏一档只会静默落进
 * 兜底 —— 兜底是「内部错误」，加一档就等于加一次「宿主炸了」。
 * `busy` 落在 `CONFLICT`：它不说这一条请求写错了，说的是此刻改不了、等一等再试。
 * `cancelled` 落在 `CLIENT_CLOSED_REQUEST`：对端自己收了手，那一次请求没有结果可言。
 */
const CODE_OF_CATEGORY: Readonly<Record<HostErrorCategory, TRPC_ERROR_CODE_KEY>> = {
  "invalid-params": "BAD_REQUEST",
  "not-found": "NOT_FOUND",
  unsupported: "METHOD_NOT_SUPPORTED",
  cancelled: "CLIENT_CLOSED_REQUEST",
  auth: "UNAUTHORIZED",
  busy: "CONFLICT",
  internal: "INTERNAL_SERVER_ERROR",
};

/** 一条路由要的那两样：过程表与实现表。根不在里面 —— 路由器一行都用不到它（见下面那一段） */
export interface HostApiRouterOptions {
  readonly procedures: ProcedureTable;
  /**
   * 插件登记进来的那几张（`app.routes.list()`，`TRD.md` §9）：与核心表合并，重名当场抛。
   * 不给就是只有核心表 —— 用例与别人的装配只要那 71 条时不必造一个空数组。
   */
  readonly routes?: readonly ProcedureTable[];
  readonly handlers: Record<string, Handler>;
}

/**
 * 从过程表派生出线上那一条路由，一个过程名都不手写。
 *
 * 根（`App`）不从这里进：过程名自己不必查表，实现是外面装好的（`coreHandlers(app)` 那样），根由
 * {@link listen} 的 `createContext` 交给每一条过程。硬塞一格 `app` 进来只会让读的人以为这一层要用它。
 *
 * 这里会出什么错：过程表上添一个名字而实现表没跟上（漏装一个域、改名时只改了一边），那条路在线上
 * 就是「没有这一条」；所以对不上就当场抛，不等到客户端撞上才知道。
 */
export function createHostApiRouter(options: HostApiRouterOptions): AnyRouter {
  const procedures = mergeProcedures(options.procedures, options.routes ?? []);
  const { handlers } = options;
  const missing = Object.keys(procedures).filter((name) => !Object.hasOwn(handlers, name));
  if (missing.length > 0) {
    throw new Error(`过程表上有名字没有对应的实现：${missing.join(", ")}`);
  }

  /**
   * 过线的那一帧里有两套码：`code` 按分类映到 tRPC 自己的取值表（`CODE_OF_CATEGORY`），业务码与
   * 分类挂在 `data` 下（`hostCode` / `hostCategory` / `hostDetails`）。`message` 换成成品句子，
   * 客户端拿到就能上屏。
   *
   * 为什么非映不可：实现抛的是 `HostError`，不是 `TRPCError` —— tRPC 在边界上认不出它，一律按内部
   * 错误收场，于是「这一段会话不在了」与「宿主自己炸了」在线上是同一个码，按码或按状态码分支的读者
   * 全部落进兜底。分类算出来的就是那件事本身，映过来即可。
   *
   * 一处事实在这一帧里有三个副本，同一件事不改三遍就是让这一帧自己跟自己打架：
   * - `code`（外层）是 tRPC 表里的数字，读协议那一层与按 `shape.code` 分支的读者读它；
   * - `data.code` 是同一个码的名字，tRPC 客户端把 `error.data.code` 交出去的就是它；
   * - `data.httpStatus` 由 `data.code` 推出来，HTTP 适配器直接拿它当响应的状态码
   *（`@trpc/server` 的 node-http：`res.statusCode = shape.data.httpStatus`）—— 这一格不改，
   *  `not-found` 在 HTTP 上仍是 500。
   *
   * 这里会出什么错：句子照 tRPC 的缺省留着（它只是原错误的 `message`，比如一句「Unexpected
   * error」），客户端只能自己按码再拼一句话，同一件事在命令行与桌面端就成了两句不同的话。
   */
  const t = initTRPC.context<ConnectionContext>().create({
    errorFormatter: ({ shape, error }) => {
      const host = foldFailure(shape, error);
      const code = CODE_OF_CATEGORY[host.category];
      const onWire = TRPC_ERROR_CODES_BY_KEY[code];
      return {
        ...shape,
        code: onWire,
        message: host.message,
        data: {
          ...shape.data,
          code,
          httpStatus: getStatusCodeFromKey(code),
          hostCode: host.code,
          hostCategory: host.category,
          ...(host.details === undefined ? {} : { hostDetails: host.details }),
        },
      };
    },
  });

  /**
   * 每一档过程共用的一道闸：这一条连接交的令牌在凭证域里查不到，这条路上的每一次调用都以
   * `HostError("auth", "unauthorized", …)` 失败。
   *
   * 判据只有一条 —— `app.credentials.verify()` 认不认那一串：没带、空串、从没造过、已吊销，四种
   * 处境的结论相同，所以不各写一支。**没有「本机回环就放行」那一支**：同一台机器上的另一个进程
   * 一样能把这一串读走，回环在人家旁边不构成任何保证，拿它当旁路等于这一层根本没有鉴权。
   *
   * 为什么是一次调用问一次、而不是建连接时问一次：`token revoke` 要的是这一串当场作废（见
   * {@link ConnectionContext}）；一次问就是一次摘要索引上的查一行（`credentials_digest`）。
   */
  const gate = t.middleware(({ ctx, next }) => {
    const token = ctx.token;
    if (token === null || ctx.app.credentials.verify(token) === undefined) {
      throw new HostError("auth", "unauthorized", TOKEN_REJECTED);
    }
    return next();
  });
  const record: Record<string, AnyProcedure> = {};

  for (const [name, spec] of Object.entries(procedures)) {
    // 入参已经按 spec.input 校验过，这里把它交给实现；handlers[name] 的入参类型只有它自己知道
    const run = ({ input, ctx }: { input: unknown; ctx: HostApiContext }) =>
      handlers[name](input as never, ctx);
    // 闸装在入参校验之前：连令牌都不对的调用，没必要先告诉它哪一格入参不对
    const validated = t.procedure.use(gate).input(spec.input);

    if (spec.kind === "subscription") {
      const output = spec.output;
      /**
       * 订阅的出参逐片校验：tRPC 把 `.output()` 用在整条流这个值上，对 AsyncIterable 必然校验
       * 失败，所以这一档不放 `.output()`，改在每一片出网之前校验。
       * 这里会出什么错：漏掉这一处，实现自己拼错的片会原样出网，客户端拿到的就是一份坏数据。
       */
      record[name] = validated.subscription(async function* ({
        input,
        ctx,
      }: {
        input: unknown;
        ctx: HostApiContext;
      }) {
        const stream = await handlers[name](input as never, ctx);
        for await (const item of stream as AsyncIterable<unknown>) yield output.parse(item);
      });
      continue;
    }

    const built = validated.output(spec.output);
    // 名字原样过线：workspace.list 就是一个键，tRPC 按点分路径查表，两种写法的路径都是这一串
    record[name] = spec.kind === "query" ? built.query(run) : built.mutation(run);
  }

  return t.router(record);
}

/** 路由本身那一个类型：调用方要拿它建 caller（进程内自验、将来的进程内调用）时不必再写一遍 `AnyRouter` */
export type HostApiRouter = ReturnType<typeof createHostApiRouter>;

/**
 * 起一条线上服务要的几样，全是产品决定。
 *
 * 没有一格是「怎么挂上去」的技术细节：那一半由这一层自己定，宿主不必知道 `WebSocketServer` 长什么样。
 */
export interface ListenOptions {
  /** 根：过程实现都在它上面跑，`createContext` 把它交给每一条过程 */
  readonly app: App;
  /** 监听地址（`127.0.0.1` / `0.0.0.0` / 一个具体网卡）：开的哪一面对外是产品决定 */
  readonly host: string;
  /** 监听端口；`0` 表示由系统挑一个，实际那一个是 {@link Listening.port} */
  readonly port: number;
  /** 装上哪些过程：核心表，加上宿主自己那几条 */
  readonly procedures: ProcedureTable;
  /** 那几条过程各自的实现；表上有几个名字这里就得有几个，对不上当场抛 */
  readonly handlers: Record<string, Handler>;
  /**
   * 发现文件写哪儿（这一版是 `<数据根>/v2/run/host.json`）。位置是产品的位置 —— 客户端不问也能找到
   * 它，所以它必须与客户端读的那一处同一个，不能由这一层猜。
   */
  readonly discoveryFile: string;
  /** 写进发现文件的那两格产品事实：这台是哪一版、服务的是哪个数据根 */
  readonly version: string;
  readonly dataRoot: string;
}

/** 一条起来了的服务。停它由 {@link Listening.close}，收尾那一趟由调 `listen` 的那一侧负责 */
export interface Listening {
  /** 客户端连过来的地址；`--port 0` 时只有这里知道实际是哪一个端口 */
  readonly url: string;
  readonly port: number;
  /** 这条服务挂着的那条路由（进程内自验要按同一张表建 caller 时用得着） */
  readonly router: HostApiRouter;
  /** 只停服务这一层：断连、关服务。重复调用是同一趟，不再拆第二遍 */
  close(): Promise<void>;
  /**
   * 第二个出口：把一条已经连好的 ws socket 交给同一张路由服务（见 `server/ws.ts` 头一段）。
   * 中转那一路就是宿主的拨号线自己连出去拿回来的那条 socket 从这里交进来。
   */
  accept(socket: WebSocket): void;
}

/**
 * 在一条 WebSocket 上服务一张过程表，交回它的地址。
 *
 * 服务到什么程度上由调用方定：这里只管挂上去、交出地址、留下一份发现文件；收尾那一趟（停监听 →
 * 根收尾 → 清发现文件 → 关库）不在这里 —— 那几件事里没有一件是这一层做得主的。
 *
 * 这里会出什么错：端口被同机另一台宿主占着时，`listen` 那一步就报错，调用方要按启动失败收场；
 * 发现文件写不进去（目录不可写、磁盘满）也当这次没起来，先把端口放开再抛 —— 留着一条没人认领的监听，
 * 进程会停在半启动上。
 */
export async function listen(options: ListenOptions): Promise<Listening> {
  const { app, host, port } = options;

  const router = createHostApiRouter({
    procedures: options.procedures,
    // 插件登记的过程（`app.routes.register`）与核心表合成一张：这一层只多读一格，不认任何一个模块名
    routes: app.routes.list(),
    // 插件登记的过程带着实现一起来（`app.routes.register(table, handlers)`）：并在这里，而不是交给每个
    // 装配方自己记得并一次 —— 漏并的那一处只会表现为「过程表上有名字没有对应的实现」，而那句话说的是
    // 症状，不是「你忘了合并插件那一份」
    handlers: { ...options.handlers, ...app.routes.handlers() },
  });

  // ws 那一层从根上取（`AppDeps.serve`）：这一层只交「听哪儿、挂哪条路由、一条连接的现场是什么」，
  // 不认识 `WebSocketServer`，也不认识 tRPC 的 ws 适配器 —— 换一个 ws 实现改的是那一格。
  // 缺这一格在这里报：只有真的要起服务的地方才需要它，而在别处猜一个实现就是替产品决定用哪个 ws
  const serve = app.serve;
  if (serve === undefined) {
    throw new Error(
      "起不了服务：这颗根上没有 serve 那一格（`AppDeps.serve`）。装配方交 ws 那一台（`wsServe()`）或自己那份",
    );
  }
  const serving = await serve.listen({
    host,
    port,
    router,
    contextOf: ({ signal, connectionParams }): ConnectionContext => ({
      app,
      signal,
      token: tokenOf(connectionParams),
    }),
  });
  const actualPort = serving.port;

  const url = `ws://${host}:${actualPort}`;
  /**
   * 发现文件在这里写：端口真的绑上了才写，绑不上就抛出去了，磁盘上不会留下一份指着死端口的地址。
   * `pid` 与 `startedAt` 由这里填 —— 「哪一台进程在服务」「什么时候起来的」是这一处才知道的事实，
   * 不是产品决定；`version` 与 `dataRoot` 反过来，只有调用方说得出来，所以从入参来。
   *
   * 端到端用例（`test/e2e-acp.test.ts`、`test/e2e-relay.test.ts`）从 stderr 里匹配到
   * `listening on ws://…` 那一行、拿到端口之后，立刻读 `<数据根>/v2/run/host.json`；因为发现文件若写在
   * 这一行之后，用例就会读到 `ENOENT`，所以 `listen` 先调 `writeHostFile`，再打这一行日志。写失败时
   * 在这里就抛出去，那一行不会被打出来。
   */
  try {
    writeHostFile(options.discoveryFile, {
      pid: process.pid,
      url,
      version: options.version,
      dataRoot: options.dataRoot,
      startedAt: new Date().toISOString(),
    });
  } catch (cause) {
    await serving.close();
    throw cause;
  }

  // 这一行是「服务起来了」唯一的出口，走根上那一格日志（默认 stderr）：命令行的 `serve` 与自验脚本
  // 都按它取端口，所以它不能是可选的
  app.log.warn(`listening on ${url}`);

  return {
    url,
    port: actualPort,
    router,
    close: serving.close,
    accept: serving.accept,
  };
}

/**
 * 握手那一帧里那一串令牌。
 *
 * 交上来的那一份已经被 tRPC 的 ws 适配器收窄过（值是字符串的对象，或者 `null`），这一层只取
 * `token` 那一格：没有那一格、或者那一格不是字符串，都是「没带」。不把「没带」折成空串再往下走：
 * 空串与没带在闸那里的结论相同，两支成一支只会让「交了一个空串」看不出是哪一种。
 *
 * 为什么不自己造一个令牌、也不从环境变量里取一个：这一层不知道哪一串是这一台的有效凭证，
 * 猜一个就是替产品的凭证域说话（凭证域在 `credential/`）。
 */
function tokenOf(params: Readonly<Record<string, string | undefined>> | null): string | null {
  const token = params?.["token"];
  return typeof token === "string" ? token : null;
}
