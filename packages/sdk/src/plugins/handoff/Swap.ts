/**
 * 换手那一档（`kind: "swap"`）的落库那一段：把这段记忆换掉，旧记忆成为另一段存档会话。
 *
 * 文档那一半不在这里（`Document.ts` 的 `writeDocument`，两档共用一份实现）；这一处只做「记忆」：
 * 取旧记忆 → 建存档行 → 给存档写一份头部与改挂旧记忆 → 写入新记忆（断点那一行与用户级记忆那一句）
 * → 碰一下原会话的 `updatedAt` → 发帧。**头部那几条提示词留在原会话里**（它是这一段历史的开头
 * 那几格），不进旧记忆那一次改挂。
 * 换完之后投给新记忆的那条「接着干」指令的正文与来源标签也在这里（`createResumeInstruction` /
 * `HANDOFF_RESUME_SOURCE_LABEL`）—— 它与那条断点是同一个时刻造出来的两样东西，投递那一步在
 * `Document.pushResumeInstruction`（那里才知道会话与闸）。
 * 旧版这三步一个事务，在 `reference/agents/packages/host/src/modules/session/memory.ts:63-78`
 * （`replaceMemory`），换手的编排在上面一层的 `modules/handoff/service.ts:463-520`（`commit`）。
 *
 * **为什么存档行要先插**：改挂之后那几行消息指着 `archived.id` —— 那一行不在，它们就是查不到归属的
 * 孤儿（旧版 `messages` 指向 `sessions` 的外键在同一处把这一批直接拒掉）。而新记忆最后写回，是因为
 * 原会话得先腾空：`seq` 由存储按「这一段已有的最大序号」往后给，旧行还在时写新记忆，新那一条会排在
 * 旧记忆后面（旧版注释里那句「此时原会话已经腾空」说的是同一件事）。
 *
 * **为什么改挂不能复制**：`messages.id` 是全表主键（`store/Store.ts`：「同一个 id 在全库只有一行」）。
 * 复制会撞主键；换一批新 id 更坏 —— 客户端手里的 `messageId`、那把幂等键、`session.rewind(messageId)`
 * 的入参全都失配，重投一次就多出一条同一句话的消息，而撤回会报「这一条不在历史里」。
 *
 * **库先动、内存后动**：`store.batch()` 是一个事务，它失败时整批退回、内存这时还没动，两处一致地停在
 * 交接前。反过来先改内存，落库一旦失败就留下「内存是新的、库是旧的」，而进程重启读回来的是库那一份
 * —— 用户看到的是记忆复活（旧版 `service.ts:497-505` 同一句）。
 *
 * 内存那一半用 `agent.messages.splice(...)` 就地改：那个数组是记忆的唯一真相，换掉引用会让已经拿到
 * 引用的地方（插件的钩子上下文、正在进行的那次请求）继续指着旧的那一份。**不走**
 * `Sessions.restart()`：它是「拆了再造」，会掐掉在途那一轮、动闸位、重放队列，而换手要的只是同一个
 * 执行体换一份 messages。
 */
import { access, unlink } from "node:fs/promises";

import { AgentNS, Message } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Session } from "../../session/Session.js";
import type { SessionRow } from "../../session/records.js";
import { memoryMessage } from "../../session/memory.js";
import { isPromptRow, promptCopyOf, promptHeadCountOf } from "../../session/prompt.js";
import { HostError } from "../../link/hostError.js";
import { extWithHandoff } from "./cells.js";

/** 换手这一处要的那几格：会话域（读行、读活物、写行）、存储（三张表的写）与数据根下那几份的位置 */
export type SwapDeps = Pick<App, "sessions" | "store" | "log" | "clock" | "ids" | "paths">;

/**
 * 存档那一段的会话行：一份死记忆的身份。
 *
 * 照抄原会话的 `workspaceId` / `agentId` / `modelId` / `thinkingLevel` / `lineage`（旧版
 * `service.ts:475-493`）：存档就是原会话在交接那一刻的样子，不是新的一段会话 —— 换个助手、换个模型，
 * 「上一代当时用的是什么」就答不出来了。
 *
 * 两格与 `name` 相关：`name` 沿用原名（名字里不烘展示文本），`nameSource` 落成 `"handoff"` ——
 * 「这是存档」由这一格说，前缀是按当时界面语言渲染的，语言一换库里那些旧名字就跟不上，而列表里两行
 * 同名时也说不清哪一行是存档。
 *
 * **`autoHandoff` 置 false（不照抄）**：存档是一份死记忆，客户端一唤醒它、用量又超线，它立刻再交一次
 * —— 一次会话膨胀成一串。两条阈值线照抄：那是「这一段当时按什么线在判」，与原会话同一个策略。
 * `pinned` 不照抄：刚建出来的一段存档会话不该把用户原来置顶的顺序改掉（旧版 `:479` 也是 `false`）。
 */
export function buildArchiveRow(row: SessionRow, at: number, id: string): SessionRow {
  return {
    id,
    workspaceId: row.workspaceId,
    name: row.name,
    nameSource: "handoff",
    pinned: false,
    agentId: row.agentId,
    modelId: row.modelId,
    thinkingLevel: row.thinkingLevel,
    lineage: row.lineage,
    createdAt: at,
    updatedAt: at,
    // 三格逐袋叠：两条线照抄，开关一个字节都不照抄
    ext: extWithHandoff(row.ext, { autoHandoff: false }),
  };
}

/**
 * 新记忆：**一条断点消息**（旧版 `HandoffService.createPostMessages`，
 * `reference/agents/packages/sdk/src/runtime/HandoffService.ts:410-418`）。
 *
 * 三个取值都不是随便挑的：
 * - `role: system`：它不是谁说的话，是「上一代到此为止」这个路标；
 * - `hidden: true`：不画给用户看，但照常进上下文（`hidden` 在内核里就是这一个意思）；
 * - 正文只有那份 `.md` 的路径，不带正文：内联会让此后每一次请求都携带全文，需要细节的一方自己按
 *   路径去读（上一版正是靠正文里那条指令让接手方 `read` 它）。
 *
 * 旧版那三个分支（`prune` / `omit` / `templateCount`）在本仓塌成了这一条：旧记忆整段搬去存档
 * 会话（`prune` 与 `omit` 的差别只在于「旧那几条还看不看得见」，而存档会话里整份都在），原会话从
 * 这一条断点接着往下走；`templateCount` 那一支仍然存在，而它认的不再是一个数 —— 定义里的提示词
 * 不属于旧记忆，换完记忆要留在最前面；那几条现在就在这一段的历史里（建会话那一刻落的库），
 * `commitSwap` 按来源标签认它们（`session/prompt.ts` 的 `isPromptRow`），库里那一半用 `keep` 留下。
 */
export function breakpointMessage(handoffPath: string): AgentNS.Message {
  return new Message({
    role: AgentNS.Role.System,
    content: handoffPath,
    status: AgentNS.MessageStatus.Completed,
    hidden: true,
  });
}

/**
 * 换手成功之后那条「接着干」指令的来源标签（旧版 `HANDOFF_RESUME_SOURCE_LABEL`，
 * `reference/agents/packages/sdk/src/runtime/HandoffService.ts:56-63`）。
 *
 * **必须与 `HANDOFF_SOURCE_LABEL`（`"handoff"`，交接指令自己那一条）分开**：交接门（`Gate.ts`）
 * 按后者认「这一批带着交接指令」，并据此在这批开头关掉输出闸；而这条指令是在记忆换完之后才投的
 * ——两者共用一个标签，门会在一个记忆已经是新的、交接早已结束的回合上把闸关上。
 *
 * 名字里的 `resume` 说的是它的用途：让新记忆接着上一段没做完的活干。
 */
export const HANDOFF_RESUME_SOURCE_LABEL = "handoff-resume";

/**
 * 换手成功之后投给新记忆的那条指令：去读交接文档，然后接着做（旧版
 * `HandoffService.createResumeInstruction`，`:394-400`）。
 *
 * 为什么非有不可：换完记忆之后，断点之后那一段里只有那一条断点（`breakpointMessage`，正文只有路径，
 * `hidden`），没有任何一句话告诉接手方「这份路径是干什么的、接下来要干什么」。用户不说话，那段会话
 * 就永远闲着 —— 交接把活交出去了，却没有人叫它开工。
 *
 * 为什么读文档、而不是把文档正文塞进记忆：正文内联之后此后每一次请求都要带上全文；而这一条只说
 * 「去读它」，需要细节的一方自己按路径取。
 *
 * 三句话各有各的用处：第一句说明发生了什么（记忆换了，旧记忆是另一段存档会话），第二句是唯一的
 * 动作（先读它，别的话都不算数），第三句是交接的落点（从断点接着做，别把文档复述一遍）。
 */
export function createResumeInstruction(handoffPath: string): string {
  return [
    "The handoff is complete: this session's memory was replaced, the work of the previous session is now an archived session, and the handoff document is at the path below.",
    `Read the handoff document at ${handoffPath} with the read tool before doing anything else.`,
    "Then continue the work from where it left off. Do not restate the document; reply with a short statement of what you are picking up and what you will do next.",
  ].join("\n");
}

/** 这一趟换手要的那几格 */
export interface SwapInput {
  /** 这一段会话的活物：换记忆是就地改它身上那个数组，所以这里拿的是活物而不是 id */
  readonly session: Session;
  /** 那份交接文档的绝对路径：新记忆里那一条断点只装它 */
  readonly handoffPath: string;
  /** 存档行那两个时刻（`createdAt = updatedAt = at`）；不给就是墙上那一个 */
  readonly at?: number;
  /** 存档行的 id；不给就现造一个（自验要能预知它时给一个） */
  readonly archiveId?: string;
}

/**
 * 换完之后的两个数：存档那一段的 id、搬过去几条。
 *
 * 搬过去的条数有读者：它同时是 `_message_removed` 那一片的跨度（见 `commitSwap` 后半段）。
 * 「新记忆几条」不在这里交回：全仓没有一个读者，而它只能由 `kept + 1` 再算一遍 —— 那个式子把
 * 「一条断点」写进了另一个地方，`splice` 那一处改了它不会跟着改。
 */
export interface SwapOutcome {
  readonly archivedSessionId: string;
  /** 改挂过去的条数（= 换手前原会话在库里那几行去掉头部那几行） */
  readonly moved: number;
}

/**
 * 换手：一个事务三步，然后改内存，再发一片 `_message_removed`。
 *
 * 取消**不在**这里判：`writeDocument` 最后那一个检查点就是「文档已提交」的边界，跨过它之后这一趟
 * 不再回滚（旧版 `HandoffService.ts:702-706` 同一句）。所以本方法要么整批成功、要么整批抛错退回，
 * 没有第三种收场。
 *
 * 这里会出什么错：把三步拆进三个事务（中间那一步失败就留下「旧的已存档、新的没上岗」），或者先改内存
 * 后落库（见文件头那一段），或者忘了 `touch`（原会话在列表里永远停在交接之前那一刻）。
 */
export function commitSwap(app: SwapDeps, input: SwapInput): SwapOutcome {
  const session = input.session;
  const sessionId = session.id;
  const row = app.sessions.row(sessionId);
  if (row === undefined) {
    throw new HostError(
      "not-found",
      "session-missing",
      `会话「${sessionId}」的记忆换不了手：库上没有这一行`,
      { entity: "session", sessionId },
    );
  }

  // 旧记忆那一份要在改挂之前读：改挂之后它就不在这一段的账上了。
  // 第一条的 id 与条数是 `_message_removed` 那一片的两个数（客户端按「从这一条起往后 N 条」摘行）
  const before = app.store.sessionMessages.listBySession(sessionId);
  /**
   * 头部那几条（定义里的提示词）：它们**留在这一段里**，一个字不动。
   *
   * 换手换的是记忆，而头部是这一段自己的开场白（建会话那一刻就落库了，`session/prompt.ts`）——
   * 跟着旧记忆一起搬走的话，这一段此后就是一段没有系统提示的会话。
   *
   * 存档那一份也要有它自己的那几段：它是一段普通会话（能打开、能接着聊），没有头部就是一段没有
   * 助手的会话。写给存档的是同样那几条的又一份（新的 id、新的时刻，正文一个字不改）—— 一行只归
   * 一段会话，两边都要头部就只能各一份。
   */
  const head = before.filter((message) => isPromptRow(message));
  const kept = head.map((message) => message.id);
  const at = input.at ?? app.clock.now();
  // 存档那一段的 id 与消息 id 同一个来源（根上 `app.ids` 那一格），不另造一套 —— 两套 id
  // 规则迟早长得不一样，而库里这些串都是不透明的，谁生成的不要紧，要紧的是一个进程只有一种写法
  const archived = buildArchiveRow(row, at, input.archiveId ?? app.ids.next());
  const breakpoint = breakpointMessage(input.handoffPath);
  /**
   * 用户级记忆那一条：交接算记忆层面的新会话，接手的那一代也拿到它（`Sessions.create` 那一行是
   * 另一处，用的是同一个函数）。它跟着新记忆一起落库，排在断点之后 —— 断点是「上一代到此为止」这个
   * 路标，这一条是此后一直在的用法。两处都只有一个调用点要说清的事：**读盘在读那一刻**，所以交接
   * 之后的新一代拿到的是这一次交接时的 `memory.md`，不是上一个建会话那一刻那一份。
   */
  const memory = memoryMessage(app.paths.memoryFile, app.log);

  const moved = app.store.batch(() => {
    // ① 存档行先插：改挂之后那几行指着它。
    // 走会话域的 `register` 而不是直接 `store.sessions.put`：存档是「一个完整的行已经造好」那一档，
    // 而「入库」与「叫一声」在会话域里是同一件事（`create` 也从那里出去）—— 绕过它，这条流上就一片
    // 都没有，看整张表的客户端要等到下一次 `session.list` 才看见「多了一段存档会话」。
    app.sessions.register(archived);
    // ② 存档那一段的开头：同样那几条提示词的又一份（排在它名下那一段对话之前）
    for (const message of head) app.store.sessionMessages.upsert(archived.id, promptCopyOf(message));
    // ③ 原会话的旧记忆改挂到存档名下（`seq` / `createdAt` 一个字不动），头部那几条不走
    const moved = app.store.sessionMessages.reassign(sessionId, archived.id, { keep: kept });
    // ④ 新记忆写回：断点那一句与用户级记忆那一句（头部那几行原地不动）
    app.store.sessionMessages.upsert(sessionId, breakpoint);
    app.store.sessionMessages.upsert(sessionId, memory);
    return moved;
  });

  // 库提交之后才改内存（顺序见文件头）
  //
  // 头部那几条留在原位，从它之后才开始换（库里那一半见上面那个 `keep`）：它们不属于要被换掉的
  // 旧记忆 —— 一起换掉的话，交接之后这一段就变成一段没有助手的会话（此后每一次请求都没有 system，
  // 而库里、界面上一切正常）。旧版同一件事：`planMemory` 的两个分支都从模板之后算起
  //（`reference/agents/packages/sdk/src/runtime/HandoffService.ts:511-522`：`prune` 交回
  // `[...templateMessages, ...tail]`，`omit` 把 `preserveCount` 之后的那几条标成 `omit`）。
  const messages = session.agent.messages;
  const from = Math.min(promptHeadCountOf(messages), messages.length);
  messages.splice(from, messages.length - from, breakpoint, memory);

  try {
    // 原会话这一行只有更新时间会动（记忆不在一行里），补丁因此是空的。
    //
    // 这一趟**不发**存档那一段的 `_session` 片：它是另一段会话的行（刚 `register` 出来的那个 id），
    // 那一段还没有活物、也就没有 `session.update` 流可走 —— 那一篇只在它自己那条流上。
    // 「列表里多了一段存档」这件事走的是整张表的那一条流（`session.watch`，见 `session/watch.ts`）：
    // 存档行由上面那次 `register` 叫了一声，客户端因此在这一刻就看得见它（旧版是总线上一条
    // `session.changed { archived }`，`reference/.../modules/handoff/service.ts:510`）。
    // 原会话这一行也只动了 `updatedAt`，而那一格不进视图的语义，所以这一趟在流上没有第二片可说 ——
    // 客户端要知道的是「记忆换了」，那是下面那一片 `_message_removed` 与交接收口那一片 `_handoff`。
    app.sessions.touch(sessionId);

    // 一片 `_message_removed`：从旧记忆的第一条起、往后 `moved` 条不要了。一条都没有时不发
    // —— 没有那一条可说的头，而客户端按一个没有头的跨度摘行只会摘错。
    // "旧记忆的第一条"是头部那几行**之后**那一条（头部那几行留在这一段里，不在这个跨度之内）。
    // 数的是**库里**那几行（`moved`），不是记忆的条数：这一片的契约是「它手上那几行就是库里这几行」
    //（`updates.ts` 那一处写着）。`self` 那一档的交接回合在记忆里、却从没落过库，客户端手上有它的帧
    // —— 那几条要等 `_handoff { handingOff: false }` 之后重拉一次历史才掉（这一档的收口本来就是
    // 「记忆换了」，重拉是唯一说得清的读法）。
    const firstMoved = before.find((message) => !isPromptRow(message));
    if (firstMoved !== undefined && moved > 0) {
      session.emitUpdate({
        sessionUpdate: "_message_removed",
        messageId: firstMoved.id,
        removed: moved,
      });
    }
  } catch (cause) {
    // 记忆已经换成了，这两件事失败不改结论（时间戳与那一片都是给人看的），只记一句：
    // 从这里往上抛就成了「事务成了、这一趟算失败」，而调用方照着失败去回滚会把新记忆截掉
    app.log.warn(
      `Cannot announce the memory swap of session "${sessionId}": ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
  return { archivedSessionId: archived.id, moved };
}

/**
 * 交接前一瞬间的样子：取消要照它退回去（旧版 `runHandoff` 里 `messageCountBefore` 与
 * `existedBefore` 那两格，`HandoffService.ts:660-665`）。
 *
 * 记条数而不记那几条消息：退回就是「截回原来的长度」，而截的入口是内核的 `rewind`（按下标找到那一条，
 * 从它起往后全删），所以真正要记的只有两个数。
 * 记「那份 `.md` 原来在不在」：交接文件名带时间戳，正常不会与旧文件重名，但调用方可以把目录指到人工
 * 维护的地方 —— 那种情况下不能删别人的文件（旧版 `discardPartialFile` 的 `existedBefore`）。
 */
export interface SwapTrace {
  readonly sessionId: string;
  readonly handoffPath: string;
  /** 这一趟开始那一刻记忆里有几条 */
  readonly messagesBefore: number;
  /** 这份文档在这一趟之前就在盘上了？在的话回滚不删它 */
  readonly existedBefore: boolean;
}

/** 回滚要做的两件事 */
export interface SwapRollback {
  readonly trace: SwapTrace;
  /** 取消：这一趟留下的那份文档也删掉。失败时留着 —— 它是一份真写成了的东西 */
  readonly discardDocument: boolean;
}

/** 交接前一刻的现场（写文档之前取） */
export async function traceBeforeSwap(
  app: SwapDeps,
  sessionId: string,
  handoffPath: string,
): Promise<SwapTrace> {
  const session = await liveOf(app, sessionId);
  return {
    sessionId,
    handoffPath,
    // 没有活物就没有可截的记忆：0 条不会被当成「截到 0」（`rollbackSwap` 只在有活物时动）
    messagesBefore: session?.agent.messages.length ?? 0,
    existedBefore: await fileExists(handoffPath),
  };
}

/**
 * 退回交接前：截掉这一趟多出来的消息，取消时再删掉这份文档。
 *
 * **只在记忆还没换掉时调**（换掉了就不许回滚，改成把闸开回来 —— 那一半在 `Document.ts` 的收口里）。
 * 截的是「这一趟多出来的那几条」：`self` 那一档交接回合（指令、工具调用、工具结果、回执）还在记忆里，
 * 留着它用户看到一段与他问的话无关的长指令，此后每一轮请求都要把它带上；而换手那一档这些消息本来
 * 就没落库（`Sessions.suppressesPersist`），所以库里没有对应的行要删。
 *
 * 就地截（内核的 `rewind` 是 `splice(at)`）：不换数组引用，理由与换手那一半同。
 * 删文件那一半复刻旧版 `discardPartialFile`（`HandoffService.ts:698-703`）：**只删这一趟新建的**，
 * 盘上原本就有那一份时不碰 —— 那可能是用户自己维护的目录。
 *
 * 这里会出什么错：把「截断」写成「清空」（一段好好的历史没了），或者在 `existedBefore` 时照样删
 * （删掉的是别人的文件）。
 */
export async function rollbackSwap(app: SwapDeps, rollback: SwapRollback): Promise<void> {
  const { trace } = rollback;
  const session = await liveOf(app, trace.sessionId);
  if (session !== undefined) {
    const messages = session.agent.messages;
    if (messages.length > trace.messagesBefore) {
      const head = messages[trace.messagesBefore];
      if (head !== undefined) session.agent.rewind(head.id);
    }
  }
  if (!rollback.discardDocument || trace.existedBefore) return;
  await unlink(trace.handoffPath).catch(() => undefined);
}

/** 这一段此刻活着那个执行体；装不起来或者根本没唤醒时是 `undefined`（回滚与取现场都不许抛） */
async function liveOf(app: SwapDeps, sessionId: string): Promise<Session | undefined> {
  const live = app.sessions.get(sessionId);
  if (live === undefined) return undefined;
  return live.catch(() => undefined);
}

/** 一份文件在不在：只问「能不能 access 到」，不读它 */
async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
