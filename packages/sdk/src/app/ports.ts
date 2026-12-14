/**
 * 根上的那几格可替换后端（`TRD.md §3.2`）：时钟、id 来源、日志、出网、监听。
 *
 * 它们都是「外部世界」，不是业务：调用方需要的那几格只能靠一样具体的东西回答，而换一样具体的东西
 * （用例里的假钟、别的 ws 实现、要经过代理的出网）不该动业务代码一个字。所以每一格在这里只有一个
 * 形状，实现由装配方交（`packages/host` 交产品那一份，用例交自己那一份）。
 *
 * 默认实现在这一份里：`packages/host` 那几行把它们显式交一遍（`TRD.md §12`：产品决定由宿主交），
 * 而 `AppDeps` 那几格写成可选 —— 不装产品的装配方（用例、自验脚本）于是不必逐格重复同一份。
 */
import { generateMessageId } from "@ai-zen/agents-core";

/**
 * 时钟：根上唯一读「现在几点」的地方。
 *
 * 换成一格是因为时刻进了行（`createdAt` / `updatedAt`）与缓存判据，用例要给定时刻才能断言先后；
 * 也是因为「现在几点」由外部世界回答，不由业务算法回答。
 */
export interface Clock {
  now(): number;
}

/** 默认时钟：系统钟。装配方不交时用它（`packages/host` 显式交的就是这一份） */
export const systemClock: Clock = { now: () => Date.now() };

/**
 * id 的来源：一行、一条消息、一份表、一条通知的 id 都问它。
 *
 * 与 `clock` 同一个道理：id 长什么样是外部世界的事（宿主要与库里的行对齐、用例要可预测），业务代码
 * 只要求“同一段里不重”。内核自己造的那些消息 id 仍走它自己那一串（`AgentContext.newMessageId`）。
 */
export interface Ids {
  next(): string;
}

/** 默认 id：与内核造消息 id 那一串同形（`msg_` + 时间 + 随机）—— 换一个来源是装配方的选择 */
export const coreIds: Ids = { next: generateMessageId };

/**
 * 日志：一条一行，两档。
 *
 * 一条就是一个完整的事件，带不带换行由 sink 补（调用方交的是那一行本身）；分两档是因为读日志的人
 * 先看 `error`：它是「这一件事没成」，`warn` 是「跳过了一格、一个人坏了、这一趟还是走完了」。
 *
 * 行里写的是英文（`TRD.md A.3`：宿主的错误与日志给开发者与日志聚合看）。写到哪里是产品决定 ——
 * 默认实现是 stderr，也就是搬进根之前那几十处逐句写 stderr 的行为。
 *
 * 这里会出什么错：把用户那句话、消息正文或者凭据写进来。日志里只记「哪件事、哪一格」，内容在它自
 * 己那一处（`TRD.md A.5` 末句）。
 */
export interface Log {
  warn(line: string): void;
  error(line: string): void;
}

/**
 * 出网：整份网络出口只有这一格。
 *
 * 素材上传、模型那一侧的两趟（流式与非流式）、生成图片、`download_file` 都问它。换一个
 * 「所有请求都经过代理」或者「用例里不连网」的出网，改的是装配方交进来的这一份，出网那几处一行不动。
 *
 * 形状就是进程里那个 `fetch`（`(url, init) => Response`）：拿它去替的是「怎么发请求」这件事，
 * 而不是另造一层带自己形状的客户端。
 */
export type Fetch = typeof globalThis.fetch;

/** 默认出网：进程里那个 `fetch`。装配方不交时用它（`packages/host` 显式交的就是这一份） */
export const globalFetch: Fetch = globalThis.fetch;

/**
 * 默认日志：一条一行写到 stderr。两档共用一个去处 —— 默认实现不区分，分档是给换一个 sink 的人用的。
 *
 * 全仓只有这一处调 `process.stderr.write`：搬进根之前那几十处逐句写的，现在都落到这里。
 */
const stderrLine = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

export const stderrLog: Log = { warn: stderrLine, error: stderrLine };
