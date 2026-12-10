/** 会话域的过程与实现：建行、投递，以及把执行中的每一个变体转出去的订阅。 */
import { z } from "zod";

import { procedure, type HandlersOf } from "../api/Procedures.js";
import type { App } from "../app/App.js";
import { sessionRowSchema } from "./records.js";
import { sessionUpdateFrameSchema, sessionUpdates } from "./updates.js";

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
  "session.update": procedure({
    kind: "subscription",
    input: z.object({ sessionId: z.string().min(1) }),
    output: sessionUpdateFrameSchema,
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
     * 订阅一档：一条流装下这一段会话上先后发生的每一种更新；执行体收工了订阅就收尾。
     * 这里会出什么错：投递与订阅是线上两条独立的过程，订阅先到时队列还是空的 —— 这一档自己不判
     * 「有没有话说」，起执行与等第一件都在执行体那一侧，谁先到都不影响。
     */
    "session.update": async function* ({ sessionId }) {
      const session = await app.sessions.wake(sessionId);
      yield* sessionUpdates(session.agent, sessionId);
    },
  };
}
