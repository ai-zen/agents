/** 会话行的形状：身份、会话自身的事实，以及模块认领的那一格扩展。 */
import { z } from "zod";

import { handoffCellsOf, handoffCellsSchema, type HandoffCells } from "../handoff/cells.js";
import type { Session } from "./Session.js";

/** 这个名字是从哪儿来的：占位名、自动起的、用户改的、交接存档 */
export const sessionNameSourceSchema = z.enum(["default", "auto", "user", "handoff"]);

/**
 * 一行会话：身份与会话自身的事实。时间一律是 epoch 毫秒。
 * 后半截（自动交接开关、两条阈值）不在这里：它们由交接那一模块认领，落在 `ext` 那一袋里
 * （见 `handoff/cells.ts`）—— 行上只有那一袋，认领方给键与归一，过线时由
 * {@link sessionWireRowSchema} 抬回旧版那三个顶格的名字。
 */
export const sessionRowSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  nameSource: sessionNameSourceSchema,
  pinned: z.boolean(),
  agentId: z.string(),
  /** null 表示这段会话当前指不到任何模型 */
  modelId: z.string().nullable(),
  /** null 表示跟随 AgentDefinition 的档位 */
  thinkingLevel: z.string().nullable(),
  /** 谁开的这段会话，null 表示用户建的 */
  lineage: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  /**
   * 模块的扩展格。一整袋 JSON，键由模块认领并归一；不装那个模块，它那几个键就不存在。
   * 这里会出什么错：谁都不许从这一袋里认自己没认领的键 —— 认错了，取消装那个模块时这格就没人清了。
   */
  ext: z.record(z.string(), z.unknown()),
});

/**
 * 一行会话**过线**的那一份：行上那几格，加上交接那一模块认领的三格抬到顶格。
 *
 * 抬上来的理由只有一个：旧版这三格是行上的正式字段，客户端读的就是 `row.autoHandoff` /
 * `row.handoffThreshold` / `row.guardThreshold`（`reference/agents/packages/host/src/modules/session/types.ts:35-39`，
 * 线上那一份在 `modules/api/session.ts:24-40` 的 `sessionSchema` 里逐格重抄了一遍）。内部从「固定列」
 * 换成了「模块认领的扩展格」（`ext.handoff`），线上不能跟着换：读的一方按旧版那一格取，取不到的
 * 只会是 `undefined`，而那种空值是安静的。
 *
 * 三格都是**必填**（与旧版同）：它们一定能算出来 —— 没写过就是出厂那三格（`handoff/cells.ts` 的
 * `handoffCellsOf`）。给成可选就等于允许某条路漏填，而漏填的那一条在客户端看着像「这一段没有开关」。
 */
export const sessionWireRowSchema = sessionRowSchema.extend(handoffCellsSchema.shape);

/** 行的三格从 `ext` 里抬到顶格：库里那一份不动，只换交出去的那一份。取值处仍是 `handoffCellsOf` */
export function sessionWireRowOf(row: SessionRow): SessionRow & HandoffCells {
  return { ...row, ...handoffCellsOf(row) };
}

/**
 * 线上的一条会话：行加上「此刻有没有活物」与「它在干什么」这两件运行时事实。
 * `alive`、`state`、`queued` 都由活物现算，不落库：落进库里的话，重启之后每一条都还是关着的那一个值。
 * 存活与状态是两件事，不合成一格：没有活物时 `alive` 是 false 而 `state` 不出现 —— 一段没唤醒的
 * 会话不是「闲着」，它没有在执行。
 * 这里会出什么错：另写一份字段清单，行上加一格就要改两处，漏改的那一处让新的一格静默地过不了网。
 */
export const sessionViewSchema = sessionWireRowSchema.extend({
  /**
   * 旧版那几个动作的回执是 `{ sessionId }`（`reference/agents/packages/host/src/modules/api/agent.ts:44`
   * 的 `sessionIdOutput`：`wake` / `pauseInboxOutput` / `resumeInboxOutput` / `abort` / `kill` 五条
   * 都是它）。本仓这几个动作交回的是一整份视图，视图上那一段叫 `id` —— 读的一方按旧版取
   * `sessionId` 就取不到。两格同一个值，两个名字都留着：这一格是旧版那一格的名字，不是第四件事实。
   */
  sessionId: z.string(),
  alive: z.boolean(),
  /** 活物在才有：它此刻在跑、还压着没跑的话，或者两者都没有 */
  state: z.enum(["working", "pending", "idle"]).optional(),
  /** 排队条数；没有活物时是 0（队列在活物里，活物没了队列也没了） */
  queued: z.number(),
  /** 输入闸关着没有：关着时不收新话；没有活物时这一格不出现（与 `state` 同一处置） */
  inputPaused: z.boolean().optional(),
  /** 输出闸关着没有：关着时不取新活，压着的那几句等人按继续 */
  outputPaused: z.boolean().optional(),
  /**
   * 这一段此刻在不在交接（换手那一趟开了没有）。
   *
   * 旧版这一格在 `live.handingOff`（`reference/agents/packages/host/src/modules/api/session.ts:44-52`
   * 的 `sessionView.live`）：换手那一趟会把整段记忆换掉，这期间界面上的输入与那几条正在写的回答都
   * 属于即将被换掉的那一份，所以它得能问得到。本仓的 `live` 那几格已经平铺在视图上了
   * （`alive` / `state` / `queued` / 两道闸），这一格同样平铺。
   *
   * 没有活物时是 `false` 而不是不出现：`Sessions.isHandingOff` 不靠活物答（它读的是会话域那一格），
   * 而一段正在交接的会话被关掉之后，那一趟是真的没了。
   */
  handingOff: z.boolean(),
});

/**
 * 一行的整份视图：行上那几格，加上由活物现算的那几格（{@link sessionViewSchema}）。
 *
 * **这一份形状只有这一处**：`session.list` / `session.open` / `session.gates` / `session.continue` 的出参、
 * `session.update` 流上 `_session` 那一片，五个出口都走这个函数 —— 谁另拼一份，行上加一格就有
 * 一处静默地过不了网，而那一片与 `session.list` 那一行也就成了两件同名不同形的东西。
 *
 * 活物给不给是两件事：不给（这一段没唤醒，或者刚被关掉）时 `alive` 是 false、`queued` 是 0，
 * `state` / `inputPaused` / `outputPaused` 三格都不出现 —— 没有活物时那三格不是「零」，
 * 是没有可答的（见 `sessionViewSchema` 那一段话）。
 *
 * 为什么活物是**参数**而不是在这里按 id 去查：这一处的两个调用方手里都已经握着它了 ——
 * 过程那一侧是 `await` 过活物表，流那一侧就是活物自己。在这一处再查一次，一条流每改一次行就要
 * 多一次「活物表里有没有它」的读，而那一次读的答案与调用方手上那一份永远相同。
 */
export function sessionViewOf(row: SessionRow, session?: Session): SessionView {
  // 交接那三格从 `ext` 里抬到顶格（旧版的名字）：整份视图由这一处拼，别处不另拼一遍
  const wire = sessionWireRowOf(row);
  // `sessionId` 是旧版那一格的名字（见 `sessionViewSchema`），与这一行的 `id` 是同一个值。
  // 没有活物时 `handingOff` 是 false：交接态问的是会话域那一格，而不是活物身上那一格（见 `sessionViewSchema`）
  if (session === undefined) {
    return { ...wire, sessionId: row.id, alive: false, queued: 0, handingOff: false };
  }
  return {
    ...wire,
    sessionId: row.id,
    alive: true,
    state: session.agent.state,
    // 线上那一格仍叫 `queued`，读的是内核的排队条数（现读，不数第二份）
    queued: session.agent.inboxSize,
    inputPaused: session.agent.isInboxInputPaused,
    outputPaused: session.agent.isInboxOutputPaused,
    handingOff: session.isHandingOff(),
  };
}

export type SessionNameSource = z.infer<typeof sessionNameSourceSchema>;
export type SessionRow = z.infer<typeof sessionRowSchema>;
export type SessionWireRow = z.infer<typeof sessionWireRowSchema>;
export type SessionView = z.infer<typeof sessionViewSchema>;
