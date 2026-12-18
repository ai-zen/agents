/**
 * 防护线（硬线）：每一条请求发出去之前比一次用量，越线就不发。
 *
 * 两个调用方：一段会话（`Session` 那一路，阈值来自会话行与定义）与一次性执行体（`runtime.agent.runOnce`
 * 与子代理）。它们要的是同一件事 —— 超了就不许再发 —— 所以只有这一处实现。
 *
 * 撞线那一刻要不要另写一条通知由调用方决定（有会话行的那一路才挂通知：一次性执行体没有行可挂，
 * 旧版在同一处分的就是这两颗，`reference/agents/packages/host/src/modules/agent/materials.ts:246-259`）。
 * 拒的理由就是这里交回去的字符串：这一次请求不发、历史里一个字都不多。
 *
 * 那一句话本身只有一份（{@link blockedSentence}）：旧版两处各写一句、措辞不同（本仓的
 * `plugins/guard/Guard.ts` 与这一份此前也是两句），同一件事在两处对用户说的不是同一句话。
 */
import type { AgentHooks } from "@ai-zen/agents-core";

import type { Translator } from "../../modules/translator/index.js";
import { lastPromptTokens } from "../../modules/session/usage.js";

/**
 * 撞线那一句话：两个数（这一次要带上去的输入、那条线在哪）与三条出路。
 *
 * 三条出路都是这一版真有的动作：换一台模型（`session.setModel`）、把这一段交接出去（`session.handoff`）、
 * 清掉历史（`session.rewind`）。只给一个数字的句子用户没法判断该动哪一样；不说出路的句子等于只告诉他
 * 「不行」。
 *
 * 字面量只有这一处，落库的时候已经是成品（`notice/records.ts` 的 `message`）：通知里存的是渲染好的
 * 那一句，用户之后改了语言，旧通知还是旧语言 —— 同一条进程里不会同时存在两种语言，出口不重渲染。
 *
 * 一次不流式的辅助小请求（`session/title.ts`）不挂这一钩：它不是一段会话的请求，超线之后没有「这一段」
 * 可换、可交接、可清。
 */
export function blockedSentence(t: Translator, used: number, guard: number): string {
  return t(
    "这一次请求没有发出去：输入用了 {used} tokens，超过了防护阈值 {guard}。换模型、把这一段交接出去或者清掉历史之后可以接着试。",
    { used, guard },
  );
}

export function hardLineOf(guard: number, t: Translator): AgentHooks {
  return {
    onInnerLoopStart: ({ agent }) => {
      // 一条用量都没回来过（第一条请求之前）：没有可依的数，也就不判
      const used = lastPromptTokens(agent.messages);
      if (used === undefined || used < guard) return undefined;
      return blockedSentence(t, used, guard);
    },
  };
}
