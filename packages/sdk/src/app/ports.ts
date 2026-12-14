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
