/** 内核的钩子：有哪十档、哪四档能被拒、拒绝之后发生什么，都在这一份里。 */
import type { Agent } from "./Agent.js";
import type { AgentNS } from "./AgentNS.js";
import type { ChatRequest } from "./Model.js";

/**
 * 一档钩子交回什么：一句字符串是判决，没有返回值是放行。
 * 可以交 Promise，下一个钩子等它收完再问。
 * 这里会出什么错：把字符串当成「随便回点什么」——只有能拒的那四档读它，其余几档交回的字符串
 * 没有读者，于是同一个写法在两档上的效果完全不同。
 */
export type HookResult = string | void | Promise<string | void>;

/** 只有执行体本身的那几档：开跑、闲下来、外循环的两头 */
export interface LifecycleHookContext {
  readonly agent: Agent;
}

/**
 * 一次请求的两头。`request` 是这一次要发出去的那一份，不是执行体的历史：钩子可以就地改它，
 * 改过的只影响这一次请求。
 * 这里会出什么错：拿 `agent.messages` 当同一份东西去改，改的是历史本身，之后每一轮都跟着变。
 */
export interface InnerLoopHookContext {
  readonly agent: Agent;
  readonly request: ChatRequest & { messages: AgentNS.Message[] };
}

/** 一次调用的前后：`call` 就是模型要的那一次调用，名字与参数原样在它上面 */
export interface ToolHookContext {
  readonly agent: Agent;
  readonly call: AgentNS.ToolCall;
}

/** 委派的边界：`call` 是触发这次委派的那次调用，`subAgent` 是被委派出去的那一个 */
export interface SubAgentHookContext {
  readonly agent: Agent;
  readonly call: AgentNS.ToolCall;
  readonly subAgent: Agent;
}

/** 派发口上的现场：每一档各有一份，按档位取 */
export type HookContext =
  LifecycleHookContext | InnerLoopHookContext | ToolHookContext | SubAgentHookContext;

/**
 * 执行体身上的十档钩子，挂上去用 `Agent.use`，按挂上的顺序跑。
 * 名字带不带 `on` 是旧版留下的：阶段名从这些名字派生（去掉 `on` 再小写首字母），改名就是改线上
 * 那一张阶段表。
 */
export interface AgentHooks {
  /** 这一段执行第一次开跑之前，一次 */
  onStart?(ctx: LifecycleHookContext): HookResult;
  /** 一次取件之后：这一句已经从队列里出来了 */
  outerLoopStart?(ctx: LifecycleHookContext): HookResult;
  outerLoopEnd?(ctx: LifecycleHookContext): HookResult;
  /** 一次请求之前：这一趟带着工具跑完之后，回到这里再问一次 */
  onInnerLoopStart?(ctx: InnerLoopHookContext): HookResult;
  onInnerLoopEnd?(ctx: InnerLoopHookContext): HookResult;
  /** 一次调用真的开跑之前 */
  onToolStart?(ctx: ToolHookContext): HookResult;
  /** 这一批调用都写回历史之后。只对真的跑过的那几把发 */
  onToolEnd?(ctx: ToolHookContext): HookResult;
  /** 模型点名了一个手上没有的工具 */
  onUnknownTool?(ctx: ToolHookContext): HookResult;
  /** 手上没活、队列也空的那一拍，一次 */
  onIdle?(ctx: LifecycleHookContext): HookResult;
  /** 今天没有派发点：委派那一线还没搬进来 */
  onSubAgentStart?(ctx: SubAgentHookContext): HookResult;
}

/** 钩子名：`AgentHooks` 的键 */
export type HookName = keyof AgentHooks;

/**
 * 注册表那一侧的阶段名：钩子名去掉 `on`，首字母小写；`outerLoopStart` 这类本来就没有 `on` 的照原样。
 * 这里会出什么错：另立一张阶段表，钩子加了一档而表里没有，`app.pipeline("…")` 那一处就悄悄什么都
 * 不会发生。
 */
export type StageName = {
  [K in HookName]: K extends `on${infer Rest}` ? Uncapitalize<Rest> : K;
}[HookName];

/**
 * 能拒的那四档：钩子交回一句字符串就是「这一次请求 / 这一次调用根本不发生」，不是抛错也不是失败。
 * 别的档位交回的字符串没有读者 —— 那里的拒绝无处落地，`onStart` 尤其：钩子跑到那一拍，这一批已经
 * 从队列里取出来了，拒了这批就没人执行。
 */
export const DENIABLE_HOOKS: ReadonlySet<HookName> = new Set<HookName>([
  "onInnerLoopStart",
  "onToolStart",
  "onUnknownTool",
  "onSubAgentStart",
]);

/** 一次拒绝：哪一档拒的、那句理由 */
export interface HookDenial {
  readonly hook: HookName;
  readonly reason: string;
}
