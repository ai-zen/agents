/**
 * 客户端这一侧的失败：一个分类、一个业务码、一句能直接上屏的句子、可选的细节 —— 与宿主那一侧的
 * `HostError` 是同一件事的两种写法（那一个是 `throw` 出来的，这一个是折出来的）。
 *
 * 折的是三种来路，三种落法：
 * - **宿主答的失败**（线上那一帧：`data.hostCategory` / `hostCode` / `hostDetails` 三格，见
 *   `server/trpc.ts` 的 `errorFormatter`）：分类、码、细节逐格照搬，`message` 用宿主渲染好的那一句
 *   **原文**——句子已经在宿主那一侧拼成了成品（`prd/11-text.md` 与 `TRD.md` 附录 A.5），客户端再渲染
 *   一遍就会成为同一件事的第二句话。这里会出什么错：客户端按码重拼一句中文、或者截断/加前缀，命令行
 *   与桌面端于是各说各的。
 * - **连接层的失败**（`HostGoneError`：这条连接断开之后超过判死上界还没接回来 —— 那个上界缺省五秒，
 *   可以由 `connectHost` 的 `goneAfterMs` 换掉）：落成
 *   {@link CONNECTION_LOST}，句子是本仓自己那一句（见下面那一格）。
 * - **其余**（一个裸 `Error`、一个字符串）：落成 `internal`，句子取原错误的原文 —— 认不出来的失败不
 *   等于事实没有，只是没有更细的话可说。
 *
 * 分类与业务码的类型不在这里：分类是 `shared/hostError.ts` 的 `HostErrorCategory`，码是
 * `link/errors.ts` 的 `HostErrorCode` / `BoundaryCode`（那两处各是唯一声明）。这一层只把线上那三格搬
 * 进来，不另立一套码，也不把码收窄成一小把。
 */
import { isTRPCClientError } from "@trpc/client";

import type { BoundaryCode, HostErrorCode } from "../link/errors.js";
import type { HostErrorCategory } from "../shared/hostError.js";
import { HostFailure, HostGoneError } from "./failures.js";

/**
 * 连接断了那一路的句子。**本仓唯一一句自己写的成品句**：`connection_lost` 没有宿主那一句可接
 * （它不是宿主答的失败），而让调用方拿 tRPC 那句英文上屏只会把「谁说的」搅浑。
 *
 * 为什么不带宿主地址、也不带断了多久：这一句要给的是「这一段此后收不到更新了」这一件事实。地址与
 * 等了多少毫秒在 `cause` 上（`HostGoneError` 自己那一句里写着），日志读得到，界面上不必再多一句话。
 */
const CONNECTION_LOST = "与宿主的连接断了，这一段此后收不到任何更新";

/**
 * 一次失败的完整描述（旧版客户端 `reference/agents/packages/client/src/errors.ts:165` 那四格，
 * 按本仓的名字：`category` 是本仓的七档分类，`code` 是本仓的码表）。
 *
 * `message` 可以直接上屏，调用方不需要（也不该）再拼一句。`details` 是结构化事实 ——
 * 它只在宿主真的带了 `hostDetails` 时才有（哪一个字段不对、还差什么），按什么形状读由那个码自己约定，
 * 不要解析句子去猜。`cause` 是折之前的原物：日志与排查读它，上屏不读。
 */
export class ClientError extends Error {
  /** 七个分类之一：客户端的第一层分支看它（「这一段不在了」／「这一次请求不成立」……） */
  readonly category: HostErrorCategory;
  /**
   * 业务码（第二层分支），或者边界上那两档之一，或者本仓这一档 `connection_lost`。
   * 宿主版本比本仓新的时候，`code` 可能是表上没有的字符串：原样交出去，不改写、也不缩成 `internal`
   * —— 那是宿主的事实，改写之后反而查不出是哪一条路没跟上。
   */
  readonly code: HostErrorCode | BoundaryCode | "connection_lost";
  /** 宿主带回来的结构化事实；宿主没带时整格是 `undefined` */
  readonly details?: unknown;
  /** 折之前的原物（`HostFailure` / `HostGoneError` / 裸 `Error`） */
  readonly cause?: unknown;

  constructor(
    category: HostErrorCategory,
    code: HostErrorCode | BoundaryCode | "connection_lost",
    message: string,
    options: { details?: unknown; cause?: unknown } = {},
  ) {
    super(message);
    this.name = "ClientError";
    this.category = category;
    this.code = code;
    this.details = options.details;
    this.cause = options.cause;
  }
}

/** 「连接断了」这个码：它不在码表上 —— 宿主从不发它，那是客户端这一侧判出来的事实 */
export const CONNECTION_LOST_CODE = "connection_lost";

/**
 * 这个码归哪一档：`internal`。
 *
 * 七档里没有「路上断了」这一档（它们说的是宿主答的失败分成哪几类），而客户端的处置与 `internal` 是
 * 同一件事：别改请求、别换会话、别重试同一条死路上的调用，等它回来。落到 `busy` 会被读成「等一等
 * 再试同一条连接」，落到 `not-found` 会被读成「这一段没了」—— 两个都不对。
 * 分得出「这不是宿主自己炸了」的是业务码那一格：`connection_lost` 是一个七档之外的值，服务器永不发它。
 */
const CONNECTION_LOST_CATEGORY: HostErrorCategory = "internal";

/**
 * 把一次失败折成 {@link ClientError}：宿主那一帧、连接层、裸错误三条路都从这里过。
 *
 * 已经是 `ClientError` 的原样交回 —— 一层一层折下去会把原始那一句与 `cause` 链条丢掉，
 * 而调用方在两层里各 catch 一次是常事（`connectHostApi` 折一次，用它的地方再折一次）。
 */
export function clientErrorOf(cause: unknown): ClientError {
  if (cause instanceof ClientError) return cause;
  // 宿主不在了：这条连接断开之后没接回来。它不是宿主答的失败，没有分类与业务码可搬
  if (cause instanceof HostGoneError) return lost(cause);
  // 一次调用折出来的失败（`hostClient.ts` 的 `failureOf`：宿主答的那一帧）
  if (cause instanceof HostFailure) {
    return fromFrame(cause.category, cause.hostCode, cause.message, cause.details, cause);
  }
  // 订阅那一侧的失败没有过 `failureOf`，是原始的 tRPC 错：同三格，这里自己读
  if (isTRPCClientError(cause)) {
    const data = (cause.data ?? {}) as Record<string, unknown>;
    return fromFrame(
      data["hostCategory"],
      data["hostCode"],
      cause.message,
      data["hostDetails"],
      cause,
    );
  }
  /*
   * 剩下的都不是宿主答的：本仓自己抛的（连接已经关掉、`HostApiMismatch` 之外的那些）、一个字符串、
   * 一个连 `message` 都没有的对象。句子取原文，分类与码用 `internal` —— 落在「宿主那一侧出了事」这一
   * 格里，而它同时也是码表上真有的那一个码（`internalError` 在没有别的来路时给的就是它）。
   */
  const message = cause instanceof Error ? cause.message : String(cause);
  return new ClientError("internal", "internal", message, { cause });
}

/** 任意值是不是 `ClientError`：跨模块判实例用不到 `instanceof` 的场合（比如一个 `unknown` 又来一遍） */
export function isClientError(cause: unknown): cause is ClientError {
  return cause instanceof ClientError;
}

/** 连接断了那一档 */
function lost(cause: unknown): ClientError {
  return new ClientError(CONNECTION_LOST_CATEGORY, CONNECTION_LOST_CODE, CONNECTION_LOST, {
    cause,
  });
}

/**
 * 宿主那一帧折成 `ClientError`。分类与码**逐格照搬**：宿主说的就是客户端要分支的那两个值，谁也不必
 * 由码反推分类（那件事做不到 —— `agent-missing` 与 `model-missing` 一个码两个分类，见 `link/errors.ts`）。
 *
 * 帧上没有业务码（连不上、对端没答、连接在等的时候断了）：那不是宿主答的失败，落 {@link lost}。
 * 这里会出什么错：把没有业务码的帧当成 `internal` 交出去，客户端会去报一个不存在的 bug，而真相是
 * 「这条路此刻不通了」。
 */
function fromFrame(
  category: unknown,
  code: unknown,
  message: string,
  details: unknown,
  cause: unknown,
): ClientError {
  if (typeof category !== "string" || typeof code !== "string") return lost(cause);
  return new ClientError(
    category as HostErrorCategory,
    code as HostErrorCode | BoundaryCode,
    message,
    {
      details,
      cause,
    },
  );
}
