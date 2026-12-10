/** 会话域的过程与实现：建行、叫醒、接上、列、投、停、关、读历史，以及把活物身上发生的事转出去的订阅。 */
import { AgentError } from "@ai-zen/agents-core";
import { z } from "zod";

import { procedure, type HandlersOf } from "../api/Procedures.js";
import type { App } from "../app/App.js";
import { HostError } from "../shared/hostError.js";
import { sessionRowSchema, sessionViewSchema } from "./records.js";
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

/**
 * 叫醒，宿主没有模型时折成 `unsupported`：那是这一台宿主没有那一面，不是会话不在了。
 * 这里会出什么错：把它落进 `not-found`，客户端会照「这一段不在了」去重开会话，而重开也还是会失败。
 */
async function wokeSession(app: App, sessionId: string): Promise<Session> {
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
  "session.wake": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string().min(1) }),
    output: z.object({ sessionId: z.string(), alive: z.literal(true) }),
  }),
  "session.resume": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string().min(1) }),
    output: z.object({ sessionId: z.string() }),
  }),
  "session.list": procedure({
    kind: "query",
    input: z.object({ workspaceId: z.string().min(1).optional() }),
    output: z.object({ sessions: z.array(sessionViewSchema) }),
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
  "session.cancel": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string().min(1) }),
    output: z.object({ ok: z.literal(true) }),
  }),
  "session.close": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string().min(1) }),
    output: z.object({}),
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
      const session = await wokeSession(app, sessionId);
      return { sessionId: session.id, alive: true };
    },

    /**
     * 接上：把一段已存在的会话接到这条连接上，等于显式叫醒一次；醒着就沿用同一个活物。
     * 接上之后的第一条是当前状态快照，由 `session.update` 挂上来那一刻发，不在这里发。
     * 不做历史重放：历史走 `session.history` 那一条一次答完。
     * 行不在就是 `not-found`：没有哪一份历史可以接上来。
     */
    "session.resume": async ({ sessionId }) => {
      const session = await wokeSession(app, sessionId);
      return { sessionId: session.id };
    },

    /**
     * 列会话：一次给完，没有游标。`alive` 是活物表现在有没有它，现取，不落库。
     * 不给 `workspaceId` 就是全仓；次序由行那一层定（置顶优先、最后一次动过的在前）。
     * 这里会出什么错：活物那一格按「行在不在」算，关掉的会话看起来永远在跑。
     */
    "session.list": ({ workspaceId }) => ({
      sessions: app.sessions
        .list(workspaceId)
        .map((row) => ({ ...row, alive: app.sessions.get(row.id) !== undefined })),
    }),

    /**
     * 停：中止进行中的那一轮。已经吐出去的那几片照旧，收尾那一片的 `stopReason` 是 `cancelled`，
     * 不是 `error`：这一轮是调用方叫停的，不是它自己出了错。门没有关，之后照样投得进话。
     * 活物不在就是 `not-found`；队列里还压着的那几句不因此停下，取消停的是正在跑的那一轮。
     * 这里会出什么错：当成失败报出去，客户端把一次主动的停止画成一次事故。
     */
    "session.cancel": async ({ sessionId }) => {
      const session = await runningSession(app, sessionId);
      session.agent.abort();
      return { ok: true };
    },

    /**
     * 关：幂等，活物不在也算成功 —— 那本来就是「已经没有谁在跑它」。
     * 在就拆掉：进行中的那一轮中止、外循环收工、活物表里这一条删掉；行与历史留着，
     * 所以 `session.history` 照样读得到，而 `session.push` 从这一刻起是 `not-found`（投递不复活会话）。
     * 这里会出什么错：为了幂等先去查行、把行不在当成失败，客户端收工那一趟会收到一次它不该看到的
     * 错误；或者顺手把行删了，那一段的历史跟着再也读不到。
     */
    "session.close": async ({ sessionId }) => {
      const live = app.sessions.get(sessionId);
      if (live !== undefined) {
        const session = await live;
        session.kill();
      }
      return {};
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
