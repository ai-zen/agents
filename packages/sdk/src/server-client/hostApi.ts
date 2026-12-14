/**
 * 客户端这一侧的调用口：把「一条连接」（{@link HostTransport}）折成「按过程表索引的调用表」。
 *
 * 这一层不认 tRPC、不认 ws、不认发现文件，也不认任何一个过程名 —— 名字、入参、出参全部从
 * `coreProcedures` 那一张表派生（`TRD.md` §10：线上的名字只写在过程表里，路由器与客户端那一侧
 * 的调用口都从表派生，各自不写任何一个过程的名字）。它只做两件事：
 *
 * 1. 按「名字 + 动词」翻成传输上的一次调用。传输那一侧只认字符串路径，认不出这一格该是查还是订。
 * 2. 在**客户端这一侧**按表上那两份 schema 各验一次：入参在发出去之前，出参/每一片在交回调用方之前。
 *    宿主与本仓的表漂了、或者调用方传错了格，当场在这里说清楚是哪一条过程的哪一格 ——
 *    而不是让它跑成一句「界面没数据」然后谁也不知道该去查哪里。
 *
 * 不在这里做的事：ws 与 tRPC、读发现文件、拉起宿主、认退出码、断线重连，以及把线上那一帧折成
 * `ClientError`。那些是 `server-client/` 的其余几处，`connectHostApi` 会站在这一层上把它们接起来；
 * 这一层的接口就是下面那两个（{@link HostTransport} 与 {@link hostApiOf}）。
 */
import type { z } from "zod";

import { coreProcedures, type CoreProcedures } from "../link/coreProcedures.js";
import { mergeProcedures } from "../link/Procedures.js";
import type {
  CallerOf,
  CallersOf,
  Procedure,
  ProcedureTable,
  Subscribed,
} from "../link/Procedures.js";

/**
 * 客户端手里那一张调用表：从核心过程表派生，71 条名字一条都不手抄。
 * 客户端于是写 `api["session.history"].query({ sessionId })`、`api["session.update"].subscribe(...)`，
 * 抄错一个名字、给错一格、拿错动词，都在编译期红。
 */
/**
 * 客户端声明「我懂哪些模块」的那一份：一个元组，每项是一张模块过程表（`handoffProcedures` 这类）。
 *
 * 为什么要它：核心表是静态的那一份，而模块那几条过程**不在核心表里**（`TRD.md` §10）—— 客户端要能
 * 调 `handoff.start`，就得像宿主装插件那样，显式说清自己认哪几张模块表。这一格就是那句话的类型。
 */
export type HostApiRoutes = readonly ProcedureTable[];

type Intersect<T extends readonly ProcedureTable[]> = T extends readonly [
  infer Head extends ProcedureTable,
  ...infer Rest extends readonly ProcedureTable[],
]
  ? Head & Intersect<Rest>
  : unknown;

/**
 * 一张调用口的类型：核心表 + 客户端声明的那几张模块表。
 *
 * 不传模块表时与从前逐格相同（`HostApiOf` 的缺省参数就是空元组）；传了哪几张，那几张上的名字就在
 * 类型里 —— 调一个没声明的模块过程编译期就红，与「宿主上没装那个模块」是同一个事实的两面。
 */
export type HostApiOf<Routes extends HostApiRoutes = readonly []> = CallersOf<
  CoreProcedures & Intersect<Routes>
>;

/** 核心表这一份调用口（不声明任何模块时的形状） */
export type HostApi = HostApiOf;

/**
 * 一条连接上能做的三件事：查、改、订。名字与形状由过程表给，传输只认字符串路径。
 *
 * 这一格是这一层与传输之间的缝：ws + tRPC 那一份（同目录的 `hostClient.ts`）摆得成它，由
 * `hostTransportOf` 挪过来；别处（进程内调用、假传输）照这三格自己摆一份就行。
 */
export interface HostTransport {
  query(name: string, input: unknown): Promise<unknown>;
  mutate(name: string, input: unknown): Promise<unknown>;
  /**
   * 订阅：一片一片地交回来；交回的那个对象能停掉它。
   *
   * `onFrame` 收的是**一片**：这一层验过之后才往下交，形状不对的那一片不会到调用方手里。
   * `onEnd` 的语义由传输那一侧定，这一层只往下递（见 `StreamHand` 的注释）。
   */
  subscribe(
    name: string,
    input: unknown,
    onFrame: (frame: unknown) => void,
    onEnd: (end?: unknown) => void,
  ): Promise<Subscribed>;
}

/**
 * 客户端这一侧当场报出来的形状错：宿主与本仓的表漂了，或者调用方给错了格。
 *
 * `cell` 说的是哪一格，三种：`input`（入参没过表上那份 schema）、`output`（回值或某一片没过）、
 * `verb`（拿错动词：这一条不是查、不是改、也不是订）。`issues` 带上 zod 那几处不合的原话，
 * 日志按它说得清是哪一格、为什么 —— 句子本身已经是成品句，直接能上屏。
 */
export class HostApiMismatch extends Error {
  constructor(
    readonly procedure: string,
    readonly cell: "input" | "output" | "verb",
    message: string,
    readonly issues?: unknown,
  ) {
    super(message);
    this.name = "HostApiMismatch";
  }
}

/** 三档的中文说法：句子要说人话 */
const SAID: Record<Procedure["kind"], string> = {
  query: "查询",
  mutation: "改动",
  subscription: "订阅",
};

/** 三档各用哪个动词叫：错的那一句要顺带说清该用哪一个 */
const VERB: Record<Procedure["kind"], string> = {
  query: "query",
  mutation: "mutate",
  subscription: "subscribe",
};

/** 两处校验的格名：句子要说清是入参还是出参 */
const CELL = { input: "入参", output: "出参" } as const;

/**
 * 拿到一张调用表：表上每一个名字一格，格子里按它自己的 `kind` 决定哪个动词能叫。
 *
 * `routes` 是插件登记进来的那几张（`app.routes.list()`，`TRD.md` §9）：与核心表合并之后一起派生，重名
 * 当场抛（同一个 {@link mergeProcedures}，与路由器那头同一份实现）。交回来的类型仍只写核心那 71 条 ——
 * 模块的过程由模块自己导出类型，这一层不把别人家的表抄进自己的类型里；运行期那一格照实在。
 *
 * 这里把三个动词都摆在每一格上（不按 `kind` 只摆一个）：调用方按名字分派时
 * （`api[name].query(...)`）那一行要能编得过，而「这一条不是查」这件事由类型上那一格 `never` 参数
 * 拦、由运行期 {@link onlyVerb} 再拦一道。两边各拦一次不是重复：类型那一层遇到动态名字已经退化成
 * 三档的并集，拦不住了。
 */
export function hostApiOf<Routes extends HostApiRoutes = readonly []>(
  transport: HostTransport,
  routes?: Routes,
): HostApiOf<Routes> {
  const api: Record<string, CallerOf<Procedure>> = {};
  for (const [name, spec] of Object.entries(mergeProcedures(coreProcedures, routes ?? []))) {
    api[name] = {
      kind: spec.kind,
      query: (input: unknown) => unary(transport, name, spec, "query", input),
      mutate: (input: unknown) => unary(transport, name, spec, "mutation", input),
      subscribe: (
        input: unknown,
        onFrame: (frame: unknown) => void,
        onEnd?: (end?: unknown) => void,
      ) => streaming(transport, name, spec, input, onFrame, onEnd),
    } as unknown as CallerOf<Procedure>;
  }
  return api as unknown as HostApiOf<Routes>;
}

/**
 * 查与改：入参在**发出去之前**验一次，出参在**交回调用方之前**验一次。
 *
 * 两个时刻各管一件事。入参这一道拦住「调用方传错了格」—— 那一条请求本来就不该过网；出参这一道拦住
 * 「宿主与本仓的表漂了」—— 在这里当场说得出是哪一条的哪一格，而不是让界面显示一片空白。
 *
 * 传输收到的入参就是表上那份 schema 交代的那一份（`parse` 之后的值），不另包一层、不换字段名：
 * 过程表是线上的形状，这一层不许在中间再发明一个。
 */
async function unary(
  transport: HostTransport,
  name: string,
  spec: Procedure,
  verb: "query" | "mutation",
  input: unknown,
): Promise<unknown> {
  onlyVerb(name, spec, verb);
  const given = parseCell(name, "input", spec.input, input);
  const answer =
    verb === "query" ? await transport.query(name, given) : await transport.mutate(name, given);
  return parseCell(name, "output", spec.output, answer);
}

/**
 * 订阅：入参在挂上之前验一次，此后每一片在交给 `onFrame` 之前验一次。
 *
 * 片验不过的三件事，按这个次序：先在本地把这一条挡住（再来的片一片都不往下交），再把传输那一头
 * 停掉，最后把那一句抛出来 —— 抛在传输那一侧的调用栈上（`onFrame` 就是那里），也就是「当场」。
 * 不吞是这一层的立身之本：吞掉之后界面上只是「没有新消息」，而真相是宿主与表已经对不上了。
 *
 * 为什么 `handle` 要留一个可能为 `undefined` 的格子：第一片可能比 `subscribe` 的答复先到
 * （`hostClient` 的订阅就是「挂上之前先把先到的那一片交出去」那一路），那之前手里还没有能停的把手。
 */
async function streaming(
  transport: HostTransport,
  name: string,
  spec: Procedure,
  input: unknown,
  onFrame: (frame: unknown) => void,
  onEnd?: (end?: unknown) => void,
): Promise<Subscribed> {
  onlyVerb(name, spec, "subscription");
  const given = parseCell(name, "input", spec.input, input);
  /** 挂上之后的把手：`subscribe` 的答复回来之前是 `undefined` */
  let handle: Subscribed | undefined;
  /** 这一条不再往下交片：自己叫停过，或者某一片验不过 */
  let dropped = false;
  /** 已经交上来的片数：句子要说清是第几片验不过 */
  let arrived = 0;

  const stream = await transport.subscribe(
    name,
    given,
    (frame) => {
      if (dropped) return;
      arrived += 1;
      const parsed = spec.output.safeParse(frame);
      if (!parsed.success) {
        dropped = true;
        // 把手还没到手时这一句是空的：下面那一格等它回来再补一刀
        handle?.stop();
        throw frameMismatch(name, arrived, parsed.error);
      }
      onFrame(parsed.data);
    },
    (end) => onEnd?.(end),
  );
  handle = stream;
  // 第一片就先验不过的那一路：把手到这一刻才到手，补上那一刀
  if (dropped) stream.stop();

  return {
    settled: stream.settled,
    /**
     * 停掉它：先在本地挡住（传输那一侧万一还在推，片也进不来），再交回传输。
     * 自己叫停这一次不叫 `onEnd` —— 那是传输那一侧的判据（`hostClient` 的 `stop` 只 `end(undefined)`），
     * 这一层不另立一套。
     */
    stop: () => {
      dropped = true;
      stream.stop();
    },
  };
}

/**
 * 动词那一档：这一条是查、是改还是订，由表说了算。运行期这一道与类型上那一道不是重复 ——
 * 调用方按名字分派时（`api[name]`），类型那一层已经退化成三档的并集，拦不住了。
 */
function onlyVerb(name: string, spec: Procedure, verb: Procedure["kind"]): void {
  if (spec.kind === verb) return;
  throw new HostApiMismatch(
    name,
    "verb",
    `「${name}」是一条${SAID[spec.kind]}，不是${SAID[verb]}：这一条要用 \`${VERB[spec.kind]}\` 叫，拿 \`${VERB[verb]}\` 叫只会被对端按「这条路没有这个动词」拒掉`,
  );
}

/**
 * 一格验一次。用表上那份 schema 的 `parse`，不自己判：入参与出参的形状只有那一份，
 * 这里是它在客户端那一侧的同一次校验（`TRD.md` §10：过线那一刻的校验只有一处，就是这两份 schema）。
 */
function parseCell(
  name: string,
  cell: "input" | "output",
  schema: z.ZodType,
  value: unknown,
): unknown {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new HostApiMismatch(
    name,
    cell,
    `「${name}」的${CELL[cell]}过不了表上那一份校验：${issuesOf(parsed.error)}`,
    parsed.error.issues,
  );
}

/** 某一片出参没过：句子要带过程名、第几片，以及验不过的那几格 */
function frameMismatch(name: string, nth: number, error: z.ZodError): HostApiMismatch {
  return new HostApiMismatch(
    name,
    "output",
    `「${name}」第 ${nth} 片过不了表上那一份校验：${issuesOf(error)}`,
    error.issues,
  );
}

/**
 * zod 那几处不合的原话。路径写成 `messages.0.content` 这样才指得准；整体不合的那一种 `path` 是空数组，
 * 写成「整体」—— 空着读的人不知道是哪一层。
 *
 * zod 的原文不翻译，接在中文那一句后面：它说的是这一格的哪一种不合（少了、类型不对、字面量不匹配），
 * 换一句中文说法反而把它说糊了。与同目录 `hostClient.ts` 的 `describe()` 同一条口径。
 */
function issuesOf(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.length === 0 ? "整体" : issue.path.join(".")}：${issue.message}`)
    .join("；");
}
