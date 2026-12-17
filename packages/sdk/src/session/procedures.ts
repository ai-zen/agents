/** 会话域的过程与实现：建行、叫醒、接上、列、投、停、继续、两道闸、关、读历史，以及把活物身上发生的事转出去的订阅。 */
import type { AgentNS } from "@ai-zen/agents-core";
import { z } from "zod";

import { borrowedSchema, procedure, type HandlersOf } from "../link/Procedures.js";
import type { App } from "../app/App.js";
import { HostError } from "../link/hostError.js";
import type { MessageRow } from "../store/Store.js";
import {
  sessionViewOf,
  sessionViewSchema,
  sessionWireRowOf,
  sessionWireRowSchema,
  type SessionView,
} from "./records.js";
import type { Session } from "./Session.js";
import { resolveSession } from "./resolve.js";
import { retitle, titleOutcomeSchema } from "./title.js";
import {
  inboxEntriesOf,
  inboxEntrySchema,
  messageContentSchema,
  sessionUpdateFrameSchema,
  sessionUpdates,
} from "./updates.js";
import { sessionWatch, sessionWatchFrameSchema } from "./watch.js";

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
      `认不出会话「${sessionId}」：这一段没有在跑，先叫醒它`,
      { entity: "session", sessionId },
    );
  }
  return live;
}

/**
 * 这一段的历史：有活物读内存那一份，没活物读库。
 *
 * 为什么要分：库里的只有已定稿的 assistant 行 —— 工具消息从不落库（`Session.attach()` 那一处只写
 * assistant），正在写的那一轮也不在库里，而模型已经说出来的半句、工具刚回来的那一行都是用户在前台
 * 看得见的东西。内存是权威份，库退回账的位置；旧宿主同一条读口就是这么分的
 *（`reference/agents/packages/host/src/modules/api/session.ts:102-136` 的 `open`）。
 *
 * 两条路都支持 `after`：内存那一路按「`after` 那条在内存里的位置之后」切，库那一路交给
 * `listBySession`（认不出 `after` 就退回整段）。
 *
 * 内存那一路**不过滤任何一条**（定义里的提示词、`hidden` 的 cwd 消息、工具结果都在）：旧版交回的正是
 * `[...agent.messages]`，而哪些该画、哪些该折起来是客户端的读法（`if (message.hidden) return []`）。
 * 这里替它筛就是替它做主，而它接下来算的那些行号、那几条的顺序全会跟着错。
 */
function historyOf(
  app: App,
  sessionId: string,
  session: Session | undefined,
  after?: string,
): AgentNS.Message[] {
  if (session === undefined) {
    const options = after === undefined ? undefined : { after };
    return app.store.sessionMessages.listBySession(sessionId, options).map(wireMessageOf);
  }
  const messages = session.agent.messages;
  if (after === undefined) return [...messages];
  const at = messages.findIndex((message) => message.id === after);
  // `after` 认不出来（被撤回了、根本不是这一段的）就是整段：与库那一路同一个口径
  return at < 0 ? [...messages] : messages.slice(at + 1);
}

/**
 * 库里那一行去掉 SDK 自己那一格（`MessageRow.key`）。
 *
 * 那一格是账：`key` 说的是「投递那一刻带着这把键」。它不是消息的一部分（消息的形状归内核
 * `AgentNS.Message`），语义只在本仓的存储层里成立。出网时带上，客户端就会多出一个它从没给过的
 * 字段；而客户端拿去转发给下一个阅读者的那一份，也会带着它认不得的那样东西。
 *
 * 只有这一处摘：出网那份历史只有这一个出口（有活物走内存那一份，内核那条消息上本来就没有这一格）。
 */
function wireMessageOf(row: MessageRow): AgentNS.Message {
  const { key, ...message } = row;
  return message;
}

/**
 * 一段会话的视图：行，加上活物身上那几格（死活、在干什么、排着几条、两道闸、在不在交接）。
 * 那一份形状在 `records.ts` 的 `sessionViewOf` 里，「读行 → 拿活物」在 `resolve.ts` 的
 * `resolveSession` 一处（`session.watch` 那条流走的是同一个口）；这一处只多做一件事：把「读不到行」
 * 翻成 `not-found`。流那一侧同一件事的答案是一片 `removed` —— 读不到怎么办由两个调用方各自决定，
 * 读法本身只有一份。
 * 活物不在时 `state` / `queued` / 两道闸那几格都按「没有可答的」处置 —— 没唤醒的会话不是「闲着」，
 * 它没有在执行（具体哪几格出现归 `sessionViewOf` 一处定）。
 * 装配没成的那一段与「不在」同一形状（`resolveSession` 里 `liveIfAssembled` 接住那一下）：它确实
 * 没有一个在跑的 agent，`alive: false` 就是这一刻的事实。不接住的话，一段装不起来的会话会让
 * `session.list` 整张表跟着失败（它要走过每一行），而那一段在列表里本来只是「没在跑」。
 * 原因不在这一处说：它一次要走过整张表，报在这里就是一张表几行同一个原因 —— 那次装配的错由叫醒
 * 它的那一条（`session.wake` / `session.resume`）交回给调用方，那一条报的是同一次失败。
 * 这里会出什么错：在这里再把那几格拼一遍，`session.list`、`session.gates`、`session.continue` 与
 * `session.update` 流上 `_session` 那一片迟早各是各的形状。
 */
async function viewOf(app: App, sessionId: string): Promise<SessionView> {
  // 读行与等活物在 `resolve.ts` 一处（`session.watch` 那条流走同一个口），这一处只判读不到行怎么办
  const resolved = await resolveSession(app, sessionId);
  if (resolved === undefined) {
    throw new HostError(
      "not-found",
      "session-missing",
      `认不出会话「${sessionId}」：库上没有这一行`,
      { entity: "session", sessionId },
    );
  }
  return sessionViewOf(app.rows.claims("session"), resolved.row, resolved.session);
}

/**
 * 会话域的过程表。
 *
 * 入参里所有「哪一段 / 哪一条 / 哪一行」的格（`sessionId` / `workspaceId` / `messageId` / `modelId`）
 * 一律是裸的 `z.string()`：旧版那一整张表就是这么写的（`reference/agents/packages/host/src/modules/api/session.ts:64`
 * 的 `sessionIdInput`、`agent.ts:43` 的同名那一份、`session.ts:92` 的 `create`、`session.ts:211`
 * 的 `updateModel`），本仓后来给这些格加了 `min(1)`，于是「旧版传得进来的那一格」在边界上先被拒
 * 一次。空串的结局在实现里本来就与该 id 不存在是同一句（`not-found`），边界这一道不判出别的东西，
 * 只把旧版能传的值丢掉。`session.clearInbox` 那一格是例外：旧版就是 `z.string().min(1)`
 * （`agent.ts:51` 的 `clearInboxInput`），两版一致，一个字不动。
 */
export const sessionProcedures = {
  "session.create": procedure({
    kind: "mutation",
    /**
     * `systemPrompt` 是客户端要追加在本段历史尾部的一段 system（ACP 的 `session/new` 那一格，那一层
     * 只收 `append` 那一档）。哪一台模型收得下在 `Sessions.create` 那一处判（模型的**面**），
     * 这一层不重判一遍。
     */
    input: z.object({
      workspaceId: z.string(),
      agentId: z.string().optional(),
      systemPrompt: z.string().optional(),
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
   * 换模型、换思考档位。旧版是两条：`session.updateModel` 与 `session.updateThinkingLevel`
   * （`reference/agents/packages/host/src/modules/api/session.ts:210`、`:251`），第二注入参里那一格
   * 叫 `level`。本仓合成一条，那一格改叫 `thinkingLevel` —— 两个名字都收，同一件事。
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
   * 硬删一段会话。出参那三格与旧版的 `session.delete` 同名同形
   * （`reference/agents/packages/host/src/modules/api/session.ts:301`：`{ messages, assets }`），
   * 本仓多两格（`inbox` / `sessions`：排队账与会话行各自去了几条）。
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
    /**
     * `systemPrompt` 与建会话那一格同一个意思（协议：客户端 SHOULD 发建会话时同一个值）：历史里逐字
     * 已有 → 什么都不做；没有 → 追加在尾部（那一面把 system 提走就拒）。三条判据都在
     * `Sessions.ensureSystemPrompt` 一处。
     */
    input: z.object({ sessionId: z.string(), systemPrompt: z.string().optional() }),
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
       * 一段话，或者一组内容段（文字与素材引用混排）：与旧版那一格逐字同形（`SendInput["content"]`，
       * `reference/agents/packages/host/src/modules/api/agent.ts:30` 的
       * `z.union([z.string(), z.array(z.custom<AgentNS.MessageContentSection>())])`）。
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
       * 从前这一格是 `enum(["session","background"])`，折成两个写死的标签（「别的会话」/「后台任务」）：
       * 寄来方到底是谁只有发话的那一方知道（定时任务就是 `--source cron`），两档装不下。那一格从前
       * 线上没有调用点，所以放宽成自由标签改的是形状，不是语义。
       */
      source: z.string().optional(),
    }),
    /**
     * 回执两格与旧版同形（`reference/agents/packages/host/src/modules/api/agent.ts:83`：
     * `z.object({ sessionId: z.string(), messageId: z.string() })`）。本仓曾经只有 `messageId`，
     * 读的一方按旧版取 `sessionId` 就取不到 —— 那一格不是新事实，就是投给的那一段。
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
  /** 停：旧版叫 `runtime.agent.abort`，回执是 `{ sessionId }`（`agent.ts:126-132`）；这里两格都留 */
  "session.cancel": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string() }),
    output: z.object({ ok: z.literal(true), sessionId: z.string() }),
  }),
  /** 继续：旧版叫 `runtime.agent.resumeInboxOutput`；它回的那一格 `sessionId` 在视图上有（见 `sessionViewSchema`） */
  "session.continue": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string() }),
    output: sessionViewSchema,
  }),
  /**
   * 两道闸：旧版是两条（`runtime.agent.pauseInboxOutput` / `resumeInboxOutput`，各自只翻一道），
   * 本仓合成一条、两格各自可不给。回执仍是那份视图（含旧版回的那一格 `sessionId`）。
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
   * 关：旧版叫 `runtime.agent.kill`，回执是 `{ sessionId }`（`agent.ts:44` 的 `sessionIdOutput`、
   * `:135-142` 那一条）。那一格补回来了：被点名那一段的 id 原样回去，一段不存在的也回收到的那个 id
   * —— 幂等语义不变（关两次结果一样、不抛），只是回执不再是个空对象。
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
   * 旧版这一条就叫 `session.open`，形状是 `{ session, live, messages, inbox }`
   * （`reference/agents/packages/host/src/modules/api/session.ts:102`）。本仓的 `live` 那几格已经平铺在
   * `sessionViewSchema` 上（`alive` / `state` / `queued` / 两道闸 / `handingOff`），所以这里只剩三格。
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
     * 建行之前先认项目行：认不出来就建出来的会话挂在一个指不到的项目上。
     * 模型由 `Sessions.create` 解析：解析不出（会话没覆盖、指名的那条定义没有模型、配置也没有全局默认）
     * 就在那里抛错，库里一行都不留 —— 这一段调用方收到的是一次失败，而不是一段点不开的会话。
     * 这里会出什么错：不判项目那一格，列表按 workspaceId 分组时这一行永远查不出来；
     * 先建行再解析模型，失败之后那半行留在库里重试就成了两段。
     */
    "session.create": async ({ workspaceId, agentId, systemPrompt }) => {
      if (app.workspaces.row(workspaceId) === undefined) {
        throw new HostError(
          "not-found",
          "workspace-missing",
          `项目「${workspaceId}」里建不了会话：库上没有这一行`,
          { entity: "workspace", workspaceId },
        );
      }
      // 这个项目那一层的设置先读一遍（`TRD.md` §18）：`Sessions.create` 是同步的，它要按那一层定
      // 默认助手与 `defaultModel`，而读盘不是同步的
      await app.settings.forWorkspace(workspaceId);
      return {
        session: sessionWireRowOf(
          app.rows.claims("session"),
          app.sessions.create({
            workspaceId,
            ...(agentId === undefined ? {} : { agentId }),
            ...(systemPrompt === undefined ? {} : { systemPrompt }),
          }),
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
          `会话「${sessionId}」改不了名字：给的名字是空的`,
          { entity: "session", sessionId, field: "name", value: name },
        );
      }
      return {
        session: sessionWireRowOf(
          app.rows.claims("session"),
          app.sessions.patch(sessionId, { name: trimmed, nameSource: "user" }),
        ),
      };
    },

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
     * 换模型、换思考深度：两格都不给是一次无意义的调用，拒在改行之前。
     * 换的只是下一轮请求要用的那一台，执行体不重建：队列、历史、闸位一个字不动 —— 见
     * `Sessions.setModel`。活物不在就只改行，不叫醒。
     */
    "session.setModel": async ({ sessionId, modelId, thinkingLevel, level }) => {
      // 旧版那一格叫 `level`：两个名字都是同一件事，给出来的那一份算数（`thinkingLevel` 在前，
      // 因为它是本仓那一份；两个都给且不一样时以它为准，不猜哪个更新）
      const wanted = thinkingLevel === undefined ? level : thinkingLevel;
      if (modelId === undefined && wanted === undefined) {
        throw new HostError(
          "invalid-params",
          "input-invalid",
          `会话「${sessionId}」换不了模型：modelId 与 thinkingLevel 一个都没给`,
          { entity: "session", sessionId },
        );
      }
      return {
        session: sessionWireRowOf(
          app.rows.claims("session"),
          await app.sessions.setModel(
            sessionId,
            modelId === undefined ? { thinkingLevel: wanted } : { modelId, thinkingLevel: wanted },
          ),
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
     * 接上：把一段已存在的会话接到这条连接上，等于显式叫醒一次；醒着就沿用同一个活物。
     * 接上之后的第一条是当前状态快照，由 `session.update` 挂上来那一刻发，不在这里发。
     * 不做历史重放：历史走 `session.history` 那一条一次答完。
     * 行不在就是 `not-found`：没有哪一份历史可以接上来。
     */
    "session.resume": async ({ sessionId, systemPrompt }) => {
      const session = await app.sessions.wake(sessionId);
      // 叫醒之后才追加：要判的那几格（这一段的模型是哪一面、历史里是不是已经有这一条）都在活物上
      app.sessions.ensureSystemPrompt(session, systemPrompt);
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
      return { ok: true, sessionId: session.id };
    },

    /**
     * 继续：开输出闸。压着的那几句按原顺序接着被取走，客户端不用重发任何东西。
     * 只翻开关，不替消费者取走 —— 两处同时取会一起写 `messages`；也不碰状态，那件事归外循环报。
     * 活物不在就是 `not-found`：没有活物就没有闸可开，而那一段本来就什么都没在跑。
     */
    "session.continue": async ({ sessionId }) => {
      const session = await runningSession(app, sessionId);
      session.agent.resumeInboxOutput();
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
          `会话「${sessionId}」改不了两道闸：inputPaused 与 outputPaused 一个都没给`,
          { entity: "session", sessionId },
        );
      }
      const session = await runningSession(app, sessionId);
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
      return await viewOf(app, sessionId);
    },

    /**
     * 关：幂等，活物不在也算成功 —— 那本来就是「已经没有谁在跑它」。
     * 装不起来的那一段也在这一条路上：它此刻没有 agent，与「不在」同一件事（见下面那一处注释）；
     * 拿一次装配失败顶替回执，客户端会以为这一段没关掉。
     * 在就拆掉：进行中的那一轮中止、外循环收工、活物表里这一条删掉；行与历史留着，
     * 所以 `session.history` 照样读得到，而 `session.push` 从这一刻起是 `not-found`（投递不复活会话）。
     * 回执是 `{ sessionId }`（旧版 `agent.ts:135-142` 那一条）：交回去的是**请求里那一个** id，
     * 不是「真的拆掉了一个」—— 一段不存在的会话也回它，幂等的那一次与第一次形状一样。
     * 这里会出什么错：为了幂等先去查行、把行不在当成失败，客户端收工那一趟会收到一次它不该看到的
     * 错误；或者顺手把行删了，那一段的历史跟着再也读不到。
     */
    "session.close": async ({ sessionId }) => {
      const live = app.sessions.get(sessionId);
      // 装配没成的那一段与「不在」是同一件事：没有 agent 可拆，这一趟照样算成功（它本来就幂等）。
      // 接住那一下走 `liveIfAssembled`，装配的错另记一行 —— 拿一次装配失败顶替回执，客户端会
      // 以为这一段没关掉，于是反复重试
      const session =
        live === undefined
          ? undefined
          : await app.sessions.liveIfAssembled(
              sessionId,
              live,
              "its agent cannot be killed (there is none)",
            );
      session?.kill();
      return { sessionId };
    },

    /**
     * 投递只投递：叫醒是客户端单独的一步（先判死活、再 wake、再 push），这一条不创建会话、
     * 也不复活会话。判在入队之前：投进去再拒，用户已经看见它发出去了。
     * 幂等键先验：长度不在 1..255 的键不是一个可用的键，拿它去查一次重投表反而会让同一件事
     * 在两次调用里表现出两种结果。`source` 也在这一拍验：空串折不成一个来源，而到了内核那一侧
     * 空标签会在历史里写出一行没有名字的注释。
     * 入参那一格原样交给投递口：收格与「空正文 / 素材张数」两条判据都在 `Session.push` 那一处 ——
     * 线上与进程内的调用方走的是同一条。
     */
    "session.push": async ({ sessionId, content, idempotencyKey, priority, source }) => {
      if (
        idempotencyKey !== undefined &&
        (idempotencyKey.length === 0 || idempotencyKey.length > IDEMPOTENCY_KEY_MAX)
      ) {
        throw new HostError(
          "invalid-params",
          "input-invalid",
          `消息投不进会话「${sessionId}」：idempotencyKey 是 ${idempotencyKey.length} 个字符，只收 1 到 ${IDEMPOTENCY_KEY_MAX} 个`,
          { entity: "session", sessionId, field: "idempotencyKey" },
        );
      }
      // 空标签不是一个来源：要么不给这一格（用户自己说的），要么写一个读得出来的名字
      if (source === "") {
        throw new HostError(
          "invalid-params",
          "input-invalid",
          `消息投不进会话「${sessionId}」：source 是一个空串，这一格要么不给，要么写一个非空的标签`,
          { entity: "session", sessionId, field: "source" },
        );
      }
      const session = await runningSession(app, sessionId);
      const delivered = session.push({
        content,
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
        ...(priority === undefined ? {} : { priority }),
        // 宿主自己注入的那一档（`AsyncTasks.deliver()` 走进程内那一条，不经这里）；另一档「别的会话」
        // 是 `Sessions.post` 自己写的 `{ kind: "agent", label }`
        ...(source === undefined ? {} : { source: { kind: "system", label: source } }),
      });
      // 两格都回：`messageId` 是本仓那一格，`sessionId` 是旧版回执里的那一格（同一个值，不是新事实）
      return { sessionId: session.id, messageId: delivered.messageId };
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
      // 装不起来的那一段当「没有活物」走：接住那一下走 `liveIfAssembled`（装配的错另记一行）。
      // 不接住的话，这一趟会在删那几行之前抛出一个与「清空」无关的错，而队列一行未动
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
     * 读历史：打开一段会话看它之前说过什么时读这一条，有活物读活物、没活物读库（见 `historyOf`）。
     * 它不参与流：正在发生的事从 `session.update` 那条订阅看 —— 这一条只答「此刻这一段记得什么」，
     * 一次答完。
     * 这里会出什么错：只看库就交回去，工具结果与正在写的那一轮永远不在里面（工具消息从不落库），
     * 客户端看起来像「发出去了，没有回话」。
     */
    "session.history": async ({ sessionId, after }) => {
      const resolved = await resolveSession(app, sessionId);
      if (resolved === undefined) {
        throw new HostError(
          "not-found",
          "session-missing",
          `读不出会话「${sessionId}」的历史：库上没有这一行`,
          { entity: "session", sessionId },
        );
      }
      return { messages: historyOf(app, sessionId, resolved.session, after) };
    },

    /**
     * 打开一段会话：视图、消息、排队区一次答完，不叫醒（见过程表上那一段）。
     *
     * 三样都取「此刻那一份」：视图走 `sessionViewOf`（与 `session.list` 那一行逐格同形），消息走
     * `historyOf`（与 `session.history` 同一个读口），排队区走 `inboxEntriesOf`（与 `session.inbox`
     * 同一个换算）。三处各自只有一份实现，打开那一次与之后的变化于是不会长得不一样。
     */
    "session.open": async ({ sessionId }) => {
      const resolved = await resolveSession(app, sessionId);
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
        messages: historyOf(app, sessionId, resolved.session),
        inbox: inboxEntriesOf(app.store.sessionInbox.listBySession(sessionId)),
      };
    },

    /**
     * 订阅一档：一段会话一条长期流，向活物订阅，执行由活物那一趟外循环跑，几条订阅各收每一片。
     * 这里会出什么错：订阅自己起执行，两条订阅就是两趟外循环抢同一个队列，后挂的那条永远
     * 等不到这一段的尾。
     */
    "session.update": async function* ({ sessionId }) {
      const session = await runningSession(app, sessionId);
      yield* sessionUpdates(session, sessionId, app.rows.claims("session"), app.log);
    },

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
