/** 会话域的过程与实现：建行、投递，以及把执行中的每一片增量转出去的订阅。 */
import { z } from "zod";

import type { AgentNS } from "@ai-zen/agents-core";
import { borrowedSchema, procedure, type HandlersOf } from "../api/Procedures.js";
import type { App } from "../app/App.js";
import { sessionRowSchema } from "./records.js";

/** `delta` 是内核的形状：过线只判它是一个对象，字段由产出它的那一层保证 */
const agentDelta = borrowedSchema<AgentNS.Delta>();

export const sessionProcedures = {
  "session.create": procedure({
    kind: "mutation",
    input: z.object({ workspaceId: z.string().min(1) }),
    output: z.object({ session: sessionRowSchema }),
  }),
  "session.push": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string().min(1), text: z.string().min(1) }),
    output: z.object({ ok: z.literal(true) }),
  }),
  "message.delta": procedure({
    kind: "subscription",
    input: z.object({ sessionId: z.string().min(1) }),
    output: z.object({ sessionId: z.string(), delta: agentDelta }),
  }),
} as const;

export function sessionHandlers(app: App): HandlersOf<typeof sessionProcedures> {
  return {
    "session.create": ({ workspaceId }) => ({ session: app.sessions.create({ workspaceId }) }),

    // 投递要先把会话唤醒：执行体不在，这句话就没人接
    "session.push": async ({ sessionId, text }) => {
      const session = await app.sessions.wake(sessionId);
      session.agent.push(text);
      return { ok: true };
    },

    /**
     * 订阅一档：起这一趟执行，把它的每一片转出去；执行收工了订阅就收尾。
     * 这里会出什么错：投递与订阅是线上两条独立的过程，订阅先到时队列还是空的 —— 不等第一件就
     * 收工，随后那句话会在一个没人取件的执行体里等着，界面上表现为「发了没有反应」。
     */
    "message.delta": async function* ({ sessionId }) {
      const session = await app.sessions.wake(sessionId);
      const agent = session.agent;

      const pending: AgentNS.Delta[] = [];
      let notify: (() => void) | undefined;
      let finished = false;
      let failure: unknown;

      const wakeUp = (): void => {
        const once = notify;
        notify = undefined;
        once?.();
      };

      const off = agent.onDelta((delta) => {
        pending.push(delta);
        wakeUp();
      });

      // 失败也要叫醒等待方：否则一次抛错会让订阅一直挂着，客户端看到的是「流停了但没结束」
      void agent.runOnce().then(
        () => {
          finished = true;
          wakeUp();
        },
        (cause: unknown) => {
          failure = cause;
          finished = true;
          wakeUp();
        },
      );

      try {
        for (;;) {
          const next = pending.shift();
          if (next !== undefined) {
            yield { sessionId, delta: next };
            continue;
          }
          if (finished) break;
          await new Promise<void>((resolve) => {
            notify = resolve;
            // 挂上等待之后再查一次：检查与挂等待之间到的那一片，叫醒的人是还不存在的
            if (pending.length > 0 || finished) wakeUp();
          });
        }
      } finally {
        off();
      }

      if (failure !== undefined) throw failure;
    },
  };
}
