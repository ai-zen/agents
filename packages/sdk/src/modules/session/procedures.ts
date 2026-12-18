/** 会话域的过程与实现：建行、叫醒、接上、列、投、停、继续、两道闸、关、读历史，以及把活物身上发生的事转出去的订阅。
 *
 * 这一层只有过程表与「把它那一条交回去」：哪一段不在、哪两格一个都没给这类判据与句子都在
 * `Sessions` 的那几个方法里（`createIn` / `rename` / `pushInto` / `cancel` / `close` / `resume` /
 * `viewOf` / `listViews` / `historyOf` / `watch`），tRPC 与 ACP 两个出口调的是同一份。
 */
import type { AgentNS } from "@ai-zen/agents-core";
import { z } from "zod";

import { borrowedSchema, procedure, type HandlersOf } from "../../link/Procedures.js";
import type { App } from "../../app/App.js";
import { HostError } from "../../link/hostError.js";
import {
  sessionViewOf,
  sessionViewSchema,
  sessionWireRowOf,
  sessionWireRowSchema,
} from "./records.js";
import { resolveSession } from "./resolve.js";
import { retitle, titleOutcomeSchema } from "./title.js";
import {
  inboxEntriesOf,
  inboxEntrySchema,
  messageContentSchema,
  sessionUpdateFrameSchema,
} from "./updates.js";
import { sessionWatch, sessionWatchFrameSchema } from "./watch.js";

/**
 * 会话域的过程表。
 *
 * 入参里所有「哪一段 / 哪一条 / 哪一行」的格（`sessionId` / `workspaceId` / `messageId` / `modelId`）
 * 一律是裸的 `z.string()`：空串的结局在实现里本来就与该 id 不存在是同一句（`not-found`），边界这一道
 * 不判出别的东西。
 */
export const sessionProcedures = {
  "session.create": procedure({
    kind: "mutation",
    input: z.object({
      workspaceId: z.string(),
      agentId: z.string().optional(),
    }),
    output: z.object({ session: sessionWireRowSchema }),
  }),
  "session.rename": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string(), name: z.string() }),
    output: z.object({ session: sessionWireRowSchema }),
  }),
  "session.pin": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string(), pinned: z.boolean().optional() }),
    output: z.object({ session: sessionWireRowSchema }),
  }),
  /**
   * 换模型、换思考档位：本仓合成一条，那一格改叫 `thinkingLevel`；旧版的 `level` 也收，因为两者指
   * 的是同一件事。
   */
  "session.setModel": procedure({
    kind: "mutation",
    input: z.object({
      sessionId: z.string(),
      modelId: z.string().optional(),
      /** null 表示跟随定义上的档位 */
      thinkingLevel: z.string().nullable().optional(),
      /** 旧版那一格的名字（`updateThinkingLevel` 的 `level`）：与 `thinkingLevel` 同一个意思 */
      level: z.string().nullable().optional(),
    }),
    output: z.object({ session: sessionWireRowSchema }),
  }),
  "session.retitle": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string() }),
    output: titleOutcomeSchema,
  }),
  "session.rewind": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string(), messageId: z.string() }),
    output: z.object({
      /** 正文原样交回（一句话或一组段），客户端拿去回填输入框；形状与 `session.push` 的入参同一份 */
      content: messageContentSchema,
      removed: z.number(),
    }),
  }),
  "session.cost": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string() }),
    output: z.object({
      messages: z.number(),
      // 这一段的消息引用到的素材数（去重）：同一张图用了两次算一份，数不出来时是 0
      assets: z.number(),
    }),
  }),
  /**
   * 硬删一段会话。出参那三格与旧版同名同形（`{ messages, assets }`），本仓多两格
   *（`inbox` / `sessions`：排队账与会话行各自去了几条）。
   */
  "session.delete": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string() }),
    output: z.object({
      messages: z.number(),
      /** 跟着一起删掉的素材份数（引用归零才删，所以可能少于这一段引用过的份数） */
      assets: z.number(),
      inbox: z.number(),
      sessions: z.number(),
    }),
  }),
  "session.wake": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string() }),
    output: z.object({ sessionId: z.string(), alive: z.literal(true) }),
  }),
  "session.resume": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string() }),
    output: z.object({ sessionId: z.string() }),
  }),
  "session.list": procedure({
    kind: "query",
    input: z.object({ workspaceId: z.string().optional() }),
    output: z.object({ sessions: z.array(sessionViewSchema) }),
  }),
  "session.push": procedure({
    kind: "mutation",
    input: z.object({
      sessionId: z.string(),
      /**
       * 一段话，或者一组内容段（文字与素材引用混排）。
       *
       * 段的形状不在这里重抄一遍：那一条判据归内核的 `AgentNS.MessageContentSection`，
       * 这边借 `borrowedSchema` 原样放行 —— 抄一份就有了第二处「段长什么样」，`assetId` 那一类
       * 本地键第一次增删时两处就不是同一件事了。
       */
      content: messageContentSchema,
      /** 客户端重投时带同一把键：同一句话不会因此多出一条消息 */
      idempotencyKey: z.string().optional(),
      /** 急档能在两次请求之间被取走，缓档等手上这一批跑完；不给就是急档 */
      priority: z.enum(["high", "low"]).optional(),
      /**
       * 不给就是用户自己说的；给了就是这个标签，落进对方历史里那句「这条消息来自 <label> 自动推送」。
       *
       * 为什么是自由标签而不是两档枚举：因为寄来方到底是谁只有发话的那一方知道（定时任务就是
       * `--source cron`），所以两档枚举装不下。
       */
      source: z.string().optional(),
    }),
    /**
     * 回执两格与旧版同形（`{ sessionId, messageId }`）。`sessionId` 不是新事实，它就是投给的那一段。
     */
    output: z.object({ sessionId: z.string(), messageId: z.string() }),
  }),
  "session.inbox": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string() }),
    output: z.object({
      entries: z.array(inboxEntrySchema),
    }),
  }),
  "session.clearInbox": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string().min(1) }),
    output: z.object({ cleared: z.number() }),
  }),
  /** 停：回执两格都留（`ok` 与 `sessionId`） */
  "session.cancel": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string() }),
    output: z.object({ ok: z.literal(true), sessionId: z.string() }),
  }),
  /** 继续：它回的那一格 `sessionId` 在视图上有（见 `sessionViewSchema`） */
  "session.continue": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string() }),
    output: sessionViewSchema,
  }),
  /**
   * 两道闸合成一条、两格各自可不给。回执是那份视图（含 `sessionId`）。
   */
  "session.gates": procedure({
    kind: "mutation",
    input: z.object({
      sessionId: z.string(),
      /** 不传的那一道闸不动 */
      inputPaused: z.boolean().optional(),
      outputPaused: z.boolean().optional(),
    }),
    output: sessionViewSchema,
  }),
  /**
   * 关：回执是 `{ sessionId }` —— 被点名那一段的 id 原样回去，一段不存在的也回收到的那个 id。
   * 幂等语义不变（关两次结果一样、不抛）。
   */
  "session.close": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string() }),
    output: z.object({ sessionId: z.string() }),
  }),
  "session.history": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string(), after: z.string().min(1).optional() }),
    output: z.object({ messages: z.array(borrowedSchema<AgentNS.Message>()) }),
  }),
  /**
   * 打开一段会话：这一段此刻的样子、它的消息、它的排队区，一次往返答完。
   *
   * `live` 那几格已经平铺在 `sessionViewSchema` 上（`alive` / `state` / `queued` / 两道闸 /
   * `handingOff`），所以这里只剩三格。
   *
   * 为什么不叫醒：打开是一件事，叫醒是另一件事（`session.wake` / `session.resume`）。替人叫醒一段会话
   * 就是替它起一趟执行、替它占一份模型，而用户只是把列表点开看一下。没有活物也照常答 —— 那一刻库就是
   * 它的全部（见 `historyOf`）；行不在才是 `not-found`。
   *
   * 三样一次答完而不是三次：分两次取会在两次往返之间夹进新消息，而库里的正文在流式期间本来就落后于
   * 内存 —— 两处各读一半，客户端拿到的是一份混着两个时刻的状态。
   */
  "session.open": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string() }),
    output: z.object({
      session: sessionViewSchema,
      messages: z.array(borrowedSchema<AgentNS.Message>()),
      inbox: z.array(inboxEntrySchema),
    }),
  }),
  "session.update": procedure({
    kind: "subscription",
    input: z.object({ sessionId: z.string().min(1) }),
    output: sessionUpdateFrameSchema,
  }),
  /**
   * 整张表的变化：列表页那一条流。不盯某一段 —— 订阅那一刻先给一份快照，此后每一行「新来了 / 变了 /
   * 没了」各一片（三片的形状见 `session/watch.ts` 的 `sessionWatchFrameSchema`）。
   *
   * 入参是空的：它问的是整张表，而「按项目过滤」那一档归 `session.list`（那一条留着，入参有
   * `workspaceId`）。快照把「先问列表再订阅」那一段缝上了，所以这里不再收过滤条件 —— 收了就等于
   * 在流上再实现一遍 `session.list` 的入参，而一处分组规则两处实现，迟早漂成两条。
   *
   * 为什么不是把 `_session` 那一片全局化：那一片的形状是「这一段的行」，它跟着那一段的流走；
   * 两条流服务的是两种读法（订了这一段的人 / 看着整张表的人），合成一条会让前者的流量里混进
   * 整张表每一行的变化。
   */
  "session.watch": procedure({
    kind: "subscription",
    input: z.object({}),
    output: sessionWatchFrameSchema,
  }),
} as const;

export function sessionHandlers(app: App): HandlersOf<typeof sessionProcedures> {
  return {
    /**
     * 建一段会话：项目行认不认得、项目那一层设置先读一遍，都在 `Sessions.createIn` 里。
     */
    "session.create": async ({ workspaceId, agentId }) => ({
      session: await app.sessions.createIn(workspaceId, agentId === undefined ? {} : { agentId }),
    }),

    /**
     * 改名：判据与句子都在 `Sessions.rename` 里（空名字拒在写库之前，`nameSource` 跟着落成 `user`）。
     */
    "session.rename": ({ sessionId, name }) => ({ session: app.sessions.rename(sessionId, name) }),

    /**
     * 置顶：不给 `pinned` 就翻转当前那一格 —— 界面上那个开关就是这一条调用。
     * 行不在时不必先报错：`patch` 会以同一句 `not-found` 拒掉这次改写。
     * 这里会出什么错：把「没给」当成 `false`，第二次点开关不再动，用户点两下只看见一次变化。
     */
    "session.pin": ({ sessionId, pinned }) => {
      const row = app.sessions.row(sessionId);
      return {
        session: sessionWireRowOf(
          app.rows.claims("session"),
          app.sessions.patch(sessionId, { pinned: pinned ?? !(row?.pinned ?? false) }),
        ),
      };
    },

    /**
     * 换模型、换思考深度：两格都不给是错请求，那一条判据在 `Sessions.setModel` 里（与打行之前那一道
     * 门同一个口径）。这一层只把旧版那一格名字折到本仓那一格上。
     */
    "session.setModel": async ({ sessionId, modelId, thinkingLevel, level }) => ({
      session: sessionWireRowOf(
        app.rows.claims("session"),
        await app.sessions.setModel(sessionId, {
          modelId,
          // 旧版那一格叫 `level`：两个名字都是同一件事，给出来的那一份算数（`thinkingLevel` 在前，
          // 因为它是本仓那一份；两个都给且不一样时以它为准，不猜哪个更新）
          thinkingLevel: thinkingLevel === undefined ? level : thinkingLevel,
        }),
      ),
    }),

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
     * 删之前把代价说清：几条消息、几份素材。条数计的是账上那几行，素材数还包括活物身上那一份
     * （工具结果里的图不入库，见 `Sessions.referencedAssets`）—— 猜一个数比不报更坏：用户看到
     * 「3 份素材」而删的时候那三份根本不存在。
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
     * 接上：把一段已存在的会话接到这条连接上，等于显式叫醒一次；醒着就沿用同一个活物（`Sessions.resume`）。
     * 接上之后的第一条是当前状态快照，由 `session.update` 挂上来那一刻发，不在这里发。
     * 不做历史重放：历史走 `session.history` 那一条一次答完。
     */
    "session.resume": async ({ sessionId }) => ({
      sessionId: (await app.sessions.resume(sessionId)).id,
    }),

    /**
     * 列会话：一次给完，没有游标（视图那几格怎么算在 `Sessions.listViews` / `viewOf` 里）。
     */
    "session.list": async ({ workspaceId }) => ({
      sessions: await app.sessions.listViews(workspaceId),
    }),

    /**
     * 停：判据与句子在 `Sessions.cancel` 里（活物不在就是 `not-found`）；回执两格都留。
     */
    "session.cancel": async ({ sessionId }) => {
      await app.sessions.cancel(sessionId);
      return { ok: true, sessionId };
    },

    /**
     * 继续：开输出闸。压着的那几句按原顺序接着被取走，客户端不用重发任何东西。
     * 只翻开关，不替消费者取走 —— 两处同时取会一起写 `messages`；也不碰状态，那件事归外循环报。
     * 活物不在就是 `not-found`：没有活物就没有闸可开，而那一段本来就什么都没在跑。
     */
    "session.continue": async ({ sessionId }) => {
      const session = await app.sessions.running(sessionId);
      session.agent.resumeInboxOutput();
      return await app.sessions.viewOf(sessionId);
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
          `会话「${sessionId}」改不了两道闸：inputPaused 与 outputPaused 一个都没给`,
          { entity: "session", sessionId },
        );
      }
      const session = await app.sessions.running(sessionId);
      // 两道闸各自两个口：内核不提供「一次写两格」的合并口，这里按给到的格逐个翻
      // （线上仍是那两格布尔值，一行都不变）
      if (inputPaused !== undefined) {
        if (inputPaused) session.agent.pauseInboxInput();
        else session.agent.resumeInboxInput();
      }
      if (outputPaused !== undefined) {
        if (outputPaused) session.agent.pauseInboxOutput();
        else session.agent.resumeInboxOutput();
      }
      return await app.sessions.viewOf(sessionId);
    },

    /**
     * 关：判据与句子在 `Sessions.close` 里（幂等，活物不在也算成功）。
     * 回执是 `{ sessionId }`：交回去的是**请求里那一个** id，不是「真的拆掉了一个」—— 一段不存在的
     * 会话也回它，幂等的那一次与第一次形状一样。
     */
    "session.close": async ({ sessionId }) => {
      await app.sessions.close(sessionId);
      return { sessionId };
    },

    /**
     * 投递：判据（活物在不在、幂等键与 `source` 那两格成不成立）都在 `Sessions.pushInto` 里。
     * 回执两格：`messageId` 是本仓那一格，`sessionId` 是旧版回执里的那一格。
     */
    "session.push": ({ sessionId, content, idempotencyKey, priority, source }) =>
      app.sessions.pushInto(sessionId, { content, idempotencyKey, priority, source }),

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
          `读不出会话「${sessionId}」的排队区：库上没有这一行`,
          { entity: "session", sessionId },
        );
      }
      return {
        entries: inboxEntriesOf(app.store.sessionInbox.listBySession(sessionId)),
      };
    },

    /**
     * 清排队区（`/free`）：把还没被取走的那几条丢掉，交回条数。
     * 活物在就两边一起清 —— 只清库，这一趟照样把它们跑掉；只清内存，重启之后那几行又回来了。
     * 活物不在也真清：库里那几行就是用户看到的排队区，清完回条数（账 2.12）。
     * 装配没成的那一段也在「不在」这一条路上（它内存里没有队列，库里那几行就是它的全部）：
     * 一次与清空无关的装配失败不该让这一趟回一个与清空无关的错。
     * 这里会出什么错：拿 `session.close` 顶替这一件事 —— 关掉之后这一段再也投不进话，
     * 而用户要的只是丢下排着的那几句。
     */
    "session.clearInbox": async ({ sessionId }) => {
      if (app.sessions.row(sessionId) === undefined) {
        throw new HostError(
          "not-found",
          "session-missing",
          `清不了会话「${sessionId}」的排队区：库上没有这一行`,
          { entity: "session", sessionId },
        );
      }
      const live = app.sessions.get(sessionId);
      const session =
        live === undefined
          ? undefined
          : await app.sessions.liveIfAssembled(
              sessionId,
              live,
              "its queued messages cannot be dropped from the queue it holds (the stored rows are cleared anyway)",
            );
      if (session === undefined) return { cleared: app.store.sessionInbox.clear(sessionId) };
      return { cleared: session.clearInbox() };
    },

    /**
     * 读历史：有活物读活物、没活物读库（`Sessions.historyOf`，那里写着为什么要分）。
     * 它不参与流：正在发生的事从 `session.update` 那条订阅看 —— 这一条只答「此刻这一段记得什么」，
     * 一次答完。
     */
    "session.history": async ({ sessionId, after }) => ({
      messages: await app.sessions.historyOf(sessionId, after),
    }),

    /**
     * 打开一段会话：视图、消息、排队区一次答完，不叫醒（见过程表上那一段）。
     *
     * 三样都取「此刻那一份」：视图走 `sessionViewOf`（与 `session.list` 那一行逐格同形），消息走
     * `Sessions.historyOf`（与 `session.history` 同一个读口），排队区走 `inboxEntriesOf`（与
     * `session.inbox` 同一个换算）。三处各自只有一份实现，打开那一次与之后的变化于是不会长得不一样。
     */
    "session.open": async ({ sessionId }) => {
      const resolved = await resolveSession(app.sessions, sessionId);
      if (resolved === undefined) {
        throw new HostError(
          "not-found",
          "session-missing",
          `打不开会话「${sessionId}」：库上没有这一行`,
          { entity: "session", sessionId },
        );
      }
      return {
        session: sessionViewOf(app.rows.claims("session"), resolved.row, resolved.session),
        messages: await app.sessions.historyOf(sessionId),
        inbox: inboxEntriesOf(app.store.sessionInbox.listBySession(sessionId)),
      };
    },

    /**
     * 订阅一档：一段会话一条长期流（`Sessions.updatesOf`），向活物订阅，执行由活物那一趟外循环跑，
     * 几条订阅各收每一片。
     */
    "session.update": ({ sessionId }) => app.sessions.updatesOf(sessionId),

    /**
     * 整张表那一条流：快照 + 此后每一次变化（行变了、运行态变了），变化由会话域那两处叫
     * （`Sessions.announce` 与 `Sessions.noteRuntime`）。
     * 它不起任何执行，也不叫醒任何一段：看整张表的人不需要唤醒谁。
     *
     * 活物是在**发片之前**算的（`sessionWatch` 的 `viewOf`，yield 之前那一拍）：这一段在装配失败、或者
     * 刚被叫醒还没装配完，那一片就只是「没在跑」，这一条流照旧往下发 —— 一条会话那片只等它自己那一次
     * 装配。
     */
    "session.watch": async function* () {
      yield* sessionWatch(app);
    },
  };
}
