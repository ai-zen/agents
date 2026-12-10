/** 会话域的过程与实现：建行、投递，以及把执行中的每一个变体转出去的订阅。 */
import { AgentError } from "@ai-zen/agents-core";
import { z } from "zod";

import { procedure, type HandlersOf } from "../api/Procedures.js";
import type { App } from "../app/App.js";
import { HostError } from "../shared/hostError.js";
import { sessionRowSchema } from "./records.js";
import type { Session } from "./Session.js";
import { sessionUpdateFrameSchema, sessionUpdates } from "./updates.js";

/**
 * 唤醒这一段会话，两种失败各有自己的码：行认不出来是 `not-found`，宿主没有模型是 `unsupported`。
 * 这里会出什么错：不先判行就唤醒，执行体会为一行不存在的会话造出来 —— 投递成功、订阅空转，
 * 客户端因此以为这段会话还在。
 */
async function wakeSession(app: App, sessionId: string): Promise<Session> {
  if (app.sessions.row(sessionId) === undefined) {
    throw new HostError(
      "not-found",
      "session-missing",
      `Cannot open session "${sessionId}": no such session row`,
      { entity: "session", sessionId },
    );
  }
  try {
    return await app.sessions.wake(sessionId);
  } catch (cause) {
    if (cause instanceof AgentError && cause.code === "model-missing") {
      throw new HostError("unsupported", "model-missing", cause.message, {
        entity: "model",
        sessionId,
      });
    }
    throw cause;
  }
}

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
    /**
     * 建行之前先认项目行：认不出来就建出来的会话挂在一个指不到的项目上。
     * 这里会出什么错：不判这一格，列表按 workspaceId 分组时这一行永远查不出来。
     */
    "session.create": ({ workspaceId }) => {
      if (app.workspaces.row(workspaceId) === undefined) {
        throw new HostError(
          "not-found",
          "workspace-missing",
          `Cannot create a session in workspace "${workspaceId}": no such workspace row`,
          { entity: "workspace", workspaceId },
        );
      }
      return { session: app.sessions.create({ workspaceId }) };
    },

    // 投递要先把会话唤醒：执行体不在，这句话就没人接
    "session.push": async ({ sessionId, text }) => {
      const session = await wakeSession(app, sessionId);
      session.agent.push(text);
      return { ok: true };
    },

    /**
     * 订阅一档：一条流装下这一段会话上先后发生的每一种更新；执行体收工了订阅就收尾。
     * 这里会出什么错：投递与订阅是线上两条独立的过程，订阅先到时队列还是空的 —— 这一档自己不判
     * 「有没有话说」，起执行与等第一件都在执行体那一侧，谁先到都不影响。
     */
    "session.update": async function* ({ sessionId }) {
      const session = await wakeSession(app, sessionId);
      yield* sessionUpdates(session.agent, sessionId);
    },
  };
}
