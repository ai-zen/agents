/** 会话域的过程与实现：建行、叫醒、投递、读历史，以及把活物身上发生的事转出去的订阅。 */
import { AgentError } from "@ai-zen/agents-core";
import { z } from "zod";

import { procedure, type HandlersOf } from "../api/Procedures.js";
import type { App } from "../app/App.js";
import { HostError } from "../shared/hostError.js";
import { sessionRowSchema } from "./records.js";
import type { Session } from "./Session.js";
import {
  onlineBlocks,
  sessionUpdateFrameSchema,
  sessionUpdates,
  textBlockSchema,
} from "./updates.js";

/** 幂等键的长度上界：超过它的键当入参不成立拒掉，不当作一把长键收下 */
const IDEMPOTENCY_KEY_MAX = 255;

/**
 * 活物在不在：不在就是 `not-found` / `session-missing`，句子带 id，并说清下一步是叫醒它。
 * 这里会出什么错：拿不到活物就顺手造一个，投递于是成了「复活会话」的那一条路 ——
 * 重启之后所有会话都死了，第一句话却把它们全部叫回来，而这一步该由客户端显式做。
 */
function runningSession(app: App, sessionId: string): Promise<Session> {
  const live = app.sessions.get(sessionId);
  if (live === undefined) {
    throw new HostError(
      "not-found",
      "session-missing",
      `Cannot reach session "${sessionId}": it is not running, wake it first`,
      { entity: "session", sessionId },
    );
  }
  return live;
}

export const sessionProcedures = {
  "session.create": procedure({
    kind: "mutation",
    input: z.object({ workspaceId: z.string().min(1) }),
    output: z.object({ session: sessionRowSchema }),
  }),
  "session.wake": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string().min(1) }),
    output: z.object({ sessionId: z.string(), alive: z.literal(true) }),
  }),
  "session.push": procedure({
    kind: "mutation",
    input: z.object({
      sessionId: z.string().min(1),
      text: z.string().min(1),
      /** 客户端重投时带同一把键：同一句话不会因此多出一条消息 */
      idempotencyKey: z.string().optional(),
    }),
    output: z.object({ messageId: z.string() }),
  }),
  "session.history": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string().min(1), after: z.string().min(1).optional() }),
    output: z.object({
      messages: z.array(
        z.object({
          messageId: z.string(),
          role: z.enum(["system", "user", "assistant", "tool"]),
          content: z.array(textBlockSchema),
          createdAt: z.number(),
        }),
      ),
    }),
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

    /**
     * 叫醒：已经醒着的原样交回，两次唤醒只有先到的那一次真的造执行体。
     * 两种失败各有自己的码：行认不出来是 `not-found`，宿主没有模型是 `unsupported`。
     */
    "session.wake": async ({ sessionId }) => {
      try {
        const session = await app.sessions.wake(sessionId);
        return { sessionId: session.id, alive: true };
      } catch (cause) {
        if (cause instanceof AgentError && cause.code === "model-missing") {
          throw new HostError("unsupported", "model-missing", cause.message, {
            entity: "model",
            sessionId,
          });
        }
        throw cause;
      }
    },

    /**
     * 投递只投递：叫醒是客户端单独的一步（先判死活、再 wake、再 push），这一条不创建会话、
     * 也不复活会话。判在入队之前：投进去再拒，用户已经看见它发出去了。
     * 幂等键先验：长度不在 1..255 的键不是一个可用的键，拿它去查一次重投表反而会让同一件事
     * 在两次调用里表现出两种结果。
     */
    "session.push": async ({ sessionId, text, idempotencyKey }) => {
      if (
        idempotencyKey !== undefined &&
        (idempotencyKey.length === 0 || idempotencyKey.length > IDEMPOTENCY_KEY_MAX)
      ) {
        throw new HostError(
          "invalid-params",
          "input-invalid",
          `Cannot deliver to session "${sessionId}": idempotencyKey is ${idempotencyKey.length} characters long, it must be 1 to ${IDEMPOTENCY_KEY_MAX}`,
          { entity: "session", sessionId, field: "idempotencyKey" },
        );
      }
      const session = await runningSession(app, sessionId);
      return session.push({ text, idempotencyKey });
    },

    /**
     * 读历史：打开一段会话看它之前说过什么时读这一条，读的是库里那一份账。
     * 它不参与流：正在发生的事从 `session.update` 那条订阅看 —— 这一条只在「打开」那一刻答一次，
     * 一次答完。
     * 这里会出什么错：拿它当流用，正在跑的那一轮回话永远不在里面（正文要到定稿那一拍才落库），
     * 客户端看起来像「发出去了，没有回话」。
     */
    "session.history": ({ sessionId, after }) => {
      if (app.sessions.row(sessionId) === undefined) {
        throw new HostError(
          "not-found",
          "session-missing",
          `Cannot read the history of session "${sessionId}": no such session row`,
          { entity: "session", sessionId },
        );
      }
      const rows = app.store.messages.listBySession(
        sessionId,
        after === undefined ? undefined : { after },
      );
      return {
        messages: rows.map((row) => ({
          messageId: row.id,
          role: row.role,
          content: onlineBlocks(row.content),
          createdAt: row.createdAt,
        })),
      };
    },

    /**
     * 订阅一档：一段会话一条长期流，向活物订阅，执行由活物那一趟外循环跑，几条订阅各收每一片。
     * 这里会出什么错：订阅自己起执行，两条订阅就是两趟外循环抢同一个队列，后挂的那条永远
     * 等不到这一段的尾。
     */
    "session.update": async function* ({ sessionId }) {
      const session = await runningSession(app, sessionId);
      yield* sessionUpdates(session, sessionId);
    },
  };
}
