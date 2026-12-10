/**
 * 硬线防护：用量越过 guard 线的那一次请求根本不发出去。
 *
 * 这是 `agent.use` 的第一个真实消费者。语义只有一条：请求前读「上一次回答带上去多少输入」，
 * 到线就不发 —— 不兜底、不降级、不让厂商回一个错，也不先警告再放行（账 3.9）。拒的就是一次请求，
 * 循环本身还活着：这一轮收尾，下一句照常投进来、照常判。
 * 这里会出什么错：把拒绝写成抛错。钩子里抛出的异常会穿出循环，那一段执行从此投递进去也不动，
 * 而界面上看起来它还活着。
 */
import type { AgentPlugin, InnerLoopContext } from "@ai-zen/agents-core";

import type { App } from "../app/App.js";
import { DEFAULT_THRESHOLDS } from "../definition/Definitions.js";
import { lastPromptTokens } from "../session/usage.js";

/** 撞线那条通知的码：客户端按它做条件判断，文案改几次这一格不动 */
export const GUARD_BLOCKED_NOTICE_CODE = "guard_blocked";

export type GuardDeps = Pick<App, "definitions" | "notices">;

/** 这一组钩子挂在哪一段会话上：通知挂在那一段名下，阈值从它那条定义上读 */
export interface GuardTarget {
  readonly sessionId: string;
  readonly agentId: string;
}

/**
 * 一段会话该挂的那一组钩子。
 *
 * 阈值每次判定现读：改完定义（或重新读一遍目录）之后下一轮就按新值算，不重建执行体（账 3.14）。
 * 这里会出什么错：在挂上去的那一刻把阈值算成一个数存下来，用户调到线下的那一次仍然被拒，
 * 而界面上那条线明明已经改过了。
 */
export function guardHooks(app: GuardDeps, target: GuardTarget): AgentPlugin {
  /** 上一次说出去的那一对数：数与线都没变就是同一次撞线，不再说第二条（账 3.7） */
  let reported: { readonly used: number; readonly guard: number } | undefined;

  return {
    onInnerLoopStart: ({ agent }: InnerLoopContext) => {
      // 阈值现读：定义改了（或目录重读了一遍）下一轮就按新值，执行体不重建
      const line =
        app.definitions.get(target.agentId)?.tokenThresholds.guard ?? DEFAULT_THRESHOLDS.guard;
      // 一条用量都没回来过（第一条请求之前）：没有可依的数，也就不判
      const used = lastPromptTokens(agent.messages);
      if (used === undefined) return undefined;

      // 在线下：放行，并把上一次那条忘掉 —— 护栏放行过一次之后重新算
      if (used < line) {
        reported = undefined;
        return undefined;
      }

      const sentence = blockedSentence(used, line);
      // 连着撞同一对数字只留一条：提示栏位有限，逐次刷屏会把别的通知盖掉
      if (reported?.used !== used || reported.guard !== line) {
        reported = { used, guard: line };
        app.notices.push({
          level: "warning",
          code: GUARD_BLOCKED_NOTICE_CODE,
          sessionId: target.sessionId,
          // 永久留到用户自己清：不改阈值、不换模型，下一句话还是被拒，这条得有机会读到
          durationMs: null,
          message: sentence,
        });
      }
      return sentence;
    },
  };
}

/**
 * 撞线那一句话：两个数（这一次要带上去的输入、那条线在哪）与三条出路。
 * 只给一个数字的句子用户没法判断该动哪一样；不说出路的句子等于只告诉他「不行」。
 */
function blockedSentence(used: number, guard: number): string {
  return `这一次请求没有发出去：输入用了 ${used} tokens，超过了防护阈值 ${guard}。换模型、把这一段交接出去或者清掉历史之后可以接着试。`;
}
