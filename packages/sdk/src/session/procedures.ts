/** 会话域的过程与实现：建行、叫醒、接上、列、投、停、继续、两道闸、关、读历史，以及把活物身上发生的事转出去的订阅。 */
import type { AgentNS } from "@ai-zen/agents-core";
import { z } from "zod";

import { borrowedSchema, procedure, type HandlersOf } from "../api/Procedures.js";
import type { App } from "../app/App.js";
import { HostError } from "../shared/hostError.js";
import { sessionRowSchema, sessionViewSchema, type SessionView } from "./records.js";
import type { Session } from "./Session.js";
import { retitle, titleOutcomeSchema } from "./title.js";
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
 * 一段会话的视图：行，加上活物身上那几格（死活、在干什么、排着几条、两道闸）。
 * 活物不在时后面那几格都不出现 —— 没唤醒的会话不是「闲着」，它没有在执行；`queued` 那一格
 * 是个例外，它答的是条数，没有活物时就是 0。
 * 这里会出什么错：几处各拼一遍这几个格，`session.list` 与 `session.gates` 交回的同一段会话
 * 迟早会不一样。
 */
async function viewOf(app: App, sessionId: string): Promise<SessionView> {
  const row = app.sessions.row(sessionId);
  if (row === undefined) {
    throw new HostError(
      "not-found",
      "session-missing",
      `Cannot reach session "${sessionId}": no such session row`,
      { entity: "session", sessionId },
    );
  }
  // 活物在 `live` 表里是一个已经解开的 promise：等它一下，拿到的就是那一刻的那个对象
  const live = app.sessions.get(sessionId);
  const session = live === undefined ? undefined : await live;
  if (session === undefined) return { ...row, alive: false, queued: 0 };
  return {
    ...row,
    alive: true,
    state: session.agent.state,
    queued: session.agent.queued,
    inputPaused: session.agent.inputPaused,
    outputPaused: session.agent.outputPaused,
  };
}

export const sessionProcedures = {
  "session.create": procedure({
    kind: "mutation",
    input: z.object({ workspaceId: z.string().min(1), agentId: z.string().min(1).optional() }),
    output: z.object({ session: sessionRowSchema }),
  }),
  "session.rename": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string().min(1), name: z.string() }),
    output: z.object({ session: sessionRowSchema }),
  }),
  "session.pin": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string().min(1), pinned: z.boolean().optional() }),
    output: z.object({ session: sessionRowSchema }),
  }),
  "session.setModel": procedure({
    kind: "mutation",
    input: z.object({
      sessionId: z.string().min(1),
      modelId: z.string().min(1).optional(),
      /** null 表示跟随定义上的档位 */
      thinkingLevel: z.string().min(1).nullable().optional(),
    }),
    output: z.object({ session: sessionRowSchema }),
  }),
  "session.retitle": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string().min(1) }),
    output: titleOutcomeSchema,
  }),
  "session.rewind": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string().min(1), messageId: z.string().min(1) }),
    output: z.object({
      // 正文块原样交回（图也在内），客户端拿去回填输入框；图片块的线上形状归素材域，这里只借用一行
      content: z.array(borrowedSchema<AgentNS.ContentBlock>()),
      removed: z.number(),
    }),
  }),
  "session.cost": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string().min(1) }),
    output: z.object({
      messages: z.number(),
      // 素材域还没搬：这一格恒 0，是「数不出来」，不是「没有」
      assets: z.number(),
    }),
  }),
  "session.delete": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string().min(1) }),
    output: z.object({ messages: z.number(), inbox: z.number(), sessions: z.number() }),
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
      /** 急档能在两次请求之间被取走，缓档等手上这一批跑完；不给就是急档 */
      priority: z.enum(["high", "low"]).optional(),
      /** 不给就是用户自己说的；别人寄来的那两类才在正文顶上留一行注释 */
      source: z.enum(["session", "background"]).optional(),
    }),
    output: z.object({ messageId: z.string() }),
  }),
  "session.inbox": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string().min(1) }),
    output: z.object({
      entries: z.array(
        z.object({
          messageId: z.string(),
          priority: z.enum(["high", "low"]),
          source: z.enum(["user", "session", "background"]).optional(),
          createdAt: z.number(),
        }),
      ),
    }),
  }),
  "session.clearInbox": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string().min(1) }),
    output: z.object({ cleared: z.number() }),
  }),
  "session.cancel": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string().min(1) }),
    output: z.object({ ok: z.literal(true) }),
  }),
  "session.continue": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string().min(1) }),
    output: sessionViewSchema,
  }),
  "session.gates": procedure({
    kind: "mutation",
    input: z.object({
      sessionId: z.string().min(1),
      /** 不传的那一道闸不动 */
      inputPaused: z.boolean().optional(),
      outputPaused: z.boolean().optional(),
    }),
    output: sessionViewSchema,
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
     * 模型由 `Sessions.create` 解析：解析不出（会话没覆盖、指名的那条定义没有模型、配置也没有全局默认）
     * 就在那里抛错，库里一行都不留 —— 这一段调用方收到的是一次失败，而不是一段点不开的会话。
     * 这里会出什么错：不判项目那一格，列表按 workspaceId 分组时这一行永远查不出来；
     * 先建行再解析模型，失败之后那半行留在库里重试就成了两段。
     */
    "session.create": ({ workspaceId, agentId }) => {
      if (app.workspaces.row(workspaceId) === undefined) {
        throw new HostError(
          "not-found",
          "workspace-missing",
          `Cannot create a session in workspace "${workspaceId}": no such workspace row`,
          { entity: "workspace", workspaceId },
        );
      }
      return {
        session: app.sessions.create(
          agentId === undefined ? { workspaceId } : { workspaceId, agentId },
        ),
      };
    },

    /**
     * 改名：`nameSource` 跟着落成 `user`，此后自动起名不再碰这一段（那是 1.6 那一行）。
     * 空名字拒在写库之前：一段没有名字的会话在列表里就是一行看不见的东西。空白串同样算空。
     * 这里会出什么错：只改 `name` 不改 `nameSource`，下一次自动起名又把用户起的名字盖回去。
     */
    "session.rename": ({ sessionId, name }) => {
      const trimmed = name.trim();
      if (trimmed === "") {
        throw new HostError(
          "invalid-params",
          "input-invalid",
          `Cannot rename session "${sessionId}": the name is empty`,
          { entity: "session", sessionId, field: "name", value: name },
        );
      }
      return { session: app.sessions.patch(sessionId, { name: trimmed, nameSource: "user" }) };
    },

    /**
     * 置顶：不给 `pinned` 就翻转当前那一格 —— 界面上那个开关就是这一条调用。
     * 行不在时不必先报错：`patch` 会以同一句 `not-found` 拒掉这次改写。
     * 这里会出什么错：把「没给」当成 `false`，第二次点开关不再动，用户点两下只看见一次变化。
     */
    "session.pin": ({ sessionId, pinned }) => {
      const row = app.sessions.row(sessionId);
      return {
        session: app.sessions.patch(sessionId, { pinned: pinned ?? !(row?.pinned ?? false) }),
      };
    },

    /**
     * 换模型、换思考深度：两格都不给是一次无意义的调用，拒在改行之前。
     * 换的只是下一轮请求要用的那一台，执行体不重建：队列、历史、闸位一个字不动 —— 见
     * `Sessions.setModel`。活物不在就只改行，不叫醒。
     */
    "session.setModel": async ({ sessionId, modelId, thinkingLevel }) => {
      if (modelId === undefined && thinkingLevel === undefined) {
        throw new HostError(
          "invalid-params",
          "input-invalid",
          `Cannot change the model of session "${sessionId}": neither modelId nor thinkingLevel was given`,
          { entity: "session", sessionId },
        );
      }
      return {
        session: await app.sessions.setModel(
          sessionId,
          modelId === undefined ? { thinkingLevel } : { modelId, thinkingLevel },
        ),
      };
    },

    /**
     * 点名重起一次：用户说「重新读一遍再起一个」时走这一条（1.8）。模型没给出能用的名字时
     * 名字原样留着，回执里 `name` 是 null 并带上原因 —— 客户端据此说那句话，而不是报一次失败。
     * 这里会出什么错：把「没起成」当成一次失败，客户端只能报「出错了」，而那段会话其实好好的。
     */
    "session.retitle": async ({ sessionId }) => retitle(app, sessionId),

    /**
     * 撤回到某一条自己说过的话之前：那一条与它之后的全部消息硬删，界面上不留空壳。
     * 交回的 `content` 是那一条的正文块，客户端拿去回填输入框，改完重发 —— 所以撤回之后这一段
     * 照样能投递、照样能跑。
     * 判据的先后见 `Sessions.rewind`：会话不在或没唤醒、队列压着、跑着、不在历史里、不是用户说的。
     */
    "session.rewind": async ({ sessionId, messageId }) => app.sessions.rewind(sessionId, messageId),

    /**
     * 删之前把代价说清：几条消息、几份素材。素材域还没搬，`assets` 恒 0 —— 报一个猜出来的数
     * 比不报更坏：用户看到「3 份素材」而删的时候那三份根本不存在。
     */
    "session.cost": ({ sessionId }) => app.sessions.cost(sessionId),

    /**
     * 硬删一段会话：先杀活物，再划排队与消息那两本账，最后删行。
     * 会话不存在也算成功（三个计数都是 0）：与删除的幂等口径一致，重试一次不会变成一次失败。
     * 磁盘上的目录、素材字节都不在这一条里：段落没了，素材引用归零之后由素材域自己扫。
     */
    "session.delete": async ({ sessionId }) => app.sessions.delete(sessionId),

    /**
     * 叫醒：已经醒着的原样交回，两次唤醒只有先到的那一次真的造执行体。
     * 两种失败各有自己的码：行认不出来是 `not-found`，行上那个模型这时用不了是 `invalid-params`。
     */
    "session.wake": async ({ sessionId }) => {
      const session = await app.sessions.wake(sessionId);
      return { sessionId: session.id, alive: true };
    },

    /**
     * 接上：把一段已存在的会话接到这条连接上，等于显式叫醒一次；醒着就沿用同一个活物。
     * 接上之后的第一条是当前状态快照，由 `session.update` 挂上来那一刻发，不在这里发。
     * 不做历史重放：历史走 `session.history` 那一条一次答完。
     * 行不在就是 `not-found`：没有哪一份历史可以接上来。
     */
    "session.resume": async ({ sessionId }) => {
      const session = await app.sessions.wake(sessionId);
      return { sessionId: session.id };
    },

    /**
     * 列会话：一次给完，没有游标。`alive` 是活物表现在有没有它；`state` 与 `queued` 是它此刻
     * 在干什么，三格都现取，不落库。活物不在时 `state` 不出现、`queued` 是 0 —— 没唤醒的会话
     * 不是「闲着」，它没有在执行。
     * 不给 `workspaceId` 就是全仓；次序由行那一层定（置顶优先、最后一次动过的在前）。
     * 这里会出什么错：活物那一格按「行在不在」算，关掉的会话看起来永远在跑；或者没活物时把
     * `state` 填成 `idle`，列表上分不出「等着下一句」与「还没开始」。
     */
    "session.list": async ({ workspaceId }) => {
      const sessions: SessionView[] = [];
      for (const row of app.sessions.list(workspaceId)) {
        sessions.push(await viewOf(app, row.id));
      }
      return { sessions };
    },

    /**
     * 停：中止进行中的那一轮。已经吐出去的那几片照旧，收尾那一片的 `stopReason` 是 `cancelled`，
     * 不是 `error`：这一轮是调用方叫停的，不是它自己出了错。门没有关，之后照样投得进话。
     * 活物不在就是 `not-found`；队列里还压着的那几句不因此停下，取消停的是正在跑的那一轮。
     * 这里会出什么错：当成失败报出去，客户端把一次主动的停止画成一次事故。
     */
    "session.cancel": async ({ sessionId }) => {
      const session = await runningSession(app, sessionId);
      // 中断 = 掐在途 + 关输出闸（账 2.4）：掐掉这一轮之后不自动往下取，压着的几句等人按继续
      session.agent.abort();
      return { ok: true };
    },

    /**
     * 继续：开输出闸。压着的那几句按原顺序接着被取走，客户端不用重发任何东西。
     * 只翻开关，不替消费者取走 —— 两处同时取会一起写 `messages`；也不碰状态，那件事归外循环报。
     * 活物不在就是 `not-found`：没有活物就没有闸可开，而那一段本来就什么都没在跑。
     */
    "session.continue": async ({ sessionId }) => {
      const session = await runningSession(app, sessionId);
      session.agent.setGates({ outputPaused: false });
      return await viewOf(app, sessionId);
    },

    /**
     * 两道闸：输入闸关着时不收新话，输出闸关着时不取新活。
     * 两格都不给是错请求（与 `session.setModel` 同一个口径）：一次什么都没改的改动不该静默成功。
     */
    "session.gates": async ({ sessionId, inputPaused, outputPaused }) => {
      if (inputPaused === undefined && outputPaused === undefined) {
        throw new HostError(
          "invalid-params",
          "input-invalid",
          `Cannot change the gates of session "${sessionId}": neither inputPaused nor outputPaused was given`,
          { entity: "session", sessionId },
        );
      }
      const session = await runningSession(app, sessionId);
      session.agent.setGates({
        ...(inputPaused === undefined ? {} : { inputPaused }),
        ...(outputPaused === undefined ? {} : { outputPaused }),
      });
      return await viewOf(app, sessionId);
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
    "session.push": async ({ sessionId, text, idempotencyKey, priority, source }) => {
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
      return session.push({
        text,
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
        ...(priority === undefined ? {} : { priority }),
        ...(source === undefined ? {} : { source: sourceOf(source) }),
      });
    },

    /**
     * 排队区看得见：读的是库里那几行，不是活物内存里的那一份。
     * 库里那几行就是用户看到的排队区 —— 会话死了（没有活物）也照样读得到，这正是「重启之后还压在
     * 那儿的几句」要显示给用户的那一条路。
     * 次序是入队次序：那几句会按这个次序被取走。
     */
    "session.inbox": ({ sessionId }) => {
      if (app.sessions.row(sessionId) === undefined) {
        throw new HostError(
          "not-found",
          "session-missing",
          `Cannot read the inbox of session "${sessionId}": no such session row`,
          { entity: "session", sessionId },
        );
      }
      return {
        entries: app.store.inbox.listBySession(sessionId).map((entry) => ({
          messageId: entry.id,
          priority: entry.priority,
          source: kindOf(entry.source),
          createdAt: entry.createdAt,
        })),
      };
    },

    /**
     * 清排队区（`/free`）：把还没被取走的那几条丢掉，交回条数。
     * 活物在就两边一起清 —— 只清库，这一趟照样把它们跑掉；只清内存，重启之后那几行又回来了。
     * 活物不在也真清：库里那几行就是用户看到的排队区，清完回条数（账 2.12）。
     * 这里会出什么错：拿 `session.close` 顶替这一件事 —— 关掉之后这一段再也投不进话，
     * 而用户要的只是丢下排着的那几句。
     */
    "session.clearInbox": async ({ sessionId }) => {
      if (app.sessions.row(sessionId) === undefined) {
        throw new HostError(
          "not-found",
          "session-missing",
          `Cannot clear the inbox of session "${sessionId}": no such session row`,
          { entity: "session", sessionId },
        );
      }
      const live = app.sessions.get(sessionId);
      if (live === undefined) return { cleared: app.store.inbox.clear(sessionId) };
      return { cleared: (await live).clearInbox() };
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

/**
 * 线上那一个来源标签换回内核的投递来源。
 * 只带一个类目、不带具体名字：客户端知道「这是另一段会话寄来的」就够了，具体是哪一段要等委派
 * 那一线把名字带上来。
 */
function sourceOf(kind: "session" | "background"): AgentNS.InboxSource {
  return kind === "session"
    ? { kind: "session", label: "别的会话" }
    : { kind: "background", label: "后台任务" };
}

/** 反过来：内核那三档来源压成线上那一个标签；用户自己说的那一档没有标签，落成 `user` */
function kindOf(source: AgentNS.InboxSource | undefined): "user" | "session" | "background" {
  return source === undefined ? "user" : source.kind;
}
