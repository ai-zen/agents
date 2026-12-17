/**
 * 交接文档那一档（`kind: "document"`）：只产出一份 `.md`，记忆、存档会话、Agent 身份一个字节都不动。
 *
 * 换手那一档（`kind: "swap"`）写完文档之后还要把记忆换掉 —— 「写文档」那一段与这一档共用（`writeDocument`），
 * 「换记忆」那一段在 `plugins/handoff/Swap.ts`（取旧记忆 → 建存档行 → 改挂 → 写新记忆 → 发帧），两档的分岔与
 * 整趟的收口在这一处（`startDocument` / `runDocument`）。
 *
 * 两种执行者（旧版 `reference/agents/packages/sdk/src/runtime/HandoffService.ts:17-27` 那段话）：
 * - `self`：原 agent 停下手里的活，在**自己的会话里**写 —— 指令投进它自己的队列，上下文完整、可以用
 *   工具核实真实状态，产出最好；代价是多 1~2 次全量输入。
 * - `summary`：另起一次 completion，把序列化的历史摘成文档 —— 没有工具、看不到原会话的上下文，所以
 *   便宜、稳定，保真度低，只在调用方明确要求时使用。
 * 两者之间**不自动切换**：申请哪一种就跑哪一种，写不出来就报失败。换一个接着写，会把一次失败的交接
 * 显示成成功（旧版同一句）。
 *
 * 两条共同的口径：
 * - **不换执行体**：`self` 用的是这一段自己那个 agent，`summary` 用的是另起的一台一次性执行体，
 *   两者都不替换谁；
 * - **不动历史**：只写文档这一档做完之后 `agent.messages` 与库里一条都不许多、一条都不许少 ——
 *   `summary` 根本不碰历史；`self` 的交接回合（指令、工具调用、回执）跑完之后整段撤回（见
 *   `writeBySelf`：撤的是那个 id 起的全部，库里那几行跟着内核的 `message-removed` 走）。
 *
 * 文件名、指令、那一次 completion、`minHandoffBytes` 的校验全在这一处：旧版散在
 * `HandoffService.ts:333-344`（文件名）、`:346-437`（指令）、`:942-1007`（摘要那次调用）、
 * `:286` + `:987-997`（下限与「写出来了没有」）。
 */
import { mkdir, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { AgentNS } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Log } from "../../app/ports.js";
import { WriteTool } from "../builtin-tools/WriteTool.js";
import { EndpointModel } from "../../models/EndpointModel.js";
import { discoverSkills } from "../skills/discover.js";
import { skillDirs } from "../skills/SkillSource.js";
import type { Session } from "../../session/Session.js";
import type { SessionRow } from "../../session/records.js";
import { describe } from "../../app/document.js";
import { HostError } from "../../link/hostError.js";
import type { Store } from "../../store/Store.js";
import { gatesOf, type SelfHandoffOutcome, type SelfHandoffWatch } from "./Gate.js";
import {
  commitSwap,
  createResumeInstruction,
  HANDOFF_RESUME_SOURCE_LABEL,
  rollbackSwap,
  traceBeforeSwap,
  type SwapTrace,
} from "./Swap.js";

/**
 * 谁去写（旧版 `HandoffMode`，`HandoffService.ts:17-27`）。
 * `self` 是这一段自己的 agent 接着写，`summary` 是另起一次调用拿序列化历史去摘。
 */
export type HandoffMode = "self" | "summary";

/**
 * 这一趟是哪一档（旧版 `reference/agents/packages/host/src/modules/handoff/service.ts:139-147`）：
 * - `document`：只写文档，记忆、存档会话、身份全不动（**这一片只做这一档**）；
 * - `swap`：写完再把记忆换掉，下一片做。
 *
 * 名字与两档的分法照旧版那一处：`kind` 说的是「这一趟动到什么程度」，不是「谁来写」。
 */
export type HandoffKind = "document" | "swap";

/**
 * 调用方不给 `kind` 时走的那一档。
 *
 * 照旧版是 `swap`（`reference/agents/packages/host/src/modules/api/handoff.ts:18-25` 的 `handoffKind`，
 * 那是它当年唯一做过的事）：用户按「交接」要的是**换记忆**那一件事，只写文档是它的前半截，
 * 而不是另一件事。旧客户端每一处调用都显式给 `kind`（`reference/cli/src/session.ts:392-400`），
 * 别的读者照旧版不给 —— 缺省反了，它按下去只写了个文档、记忆没换，而回执与通知都说「交接完成」。
 *
 * 收在这一处的理由：起趟那一步（`startDocument`）与真跑那一步（`runDocument`）原本各写一次
 * `?? "document"`，两处各说一个缺省，一处改了一处没改，同一趟在两处就是两档。
 */
const DEFAULT_HANDOFF_KIND: HandoffKind = "swap";

/** 这一趟是哪一档：不给就是 {@link DEFAULT_HANDOFF_KIND}。两个入口都从这里问 */
function kindOf(input: { readonly kind?: HandoffKind }): HandoffKind {
  return input.kind ?? DEFAULT_HANDOFF_KIND;
}

/**
 * 交接文档的最小字节数：写出来的东西小于这个数，视为**没写出来**（旧版 `HandoffService.ts:286`，
 * 出厂 400 是产品约定的阈值，这一层不再另定一个数）。
 *
 * 只比字节数、不读内容：判断「写出来了没有」不需要读懂写了什么。模型只回一句「已写好」而一个字没写，
 * 或者写到一半被截断，都在这一项上体现。
 */
export const MIN_HANDOFF_BYTES = 400;

/**
 * 交接指令的来源标签（旧版 `HANDOFF_SOURCE_LABEL`）：`self` 那一档投进队列的那条指令是宿主注入的，
 * 不是用户说的话，所以 `source.kind` 是 `system`，标签用它。
 */
export const HANDOFF_SOURCE_LABEL = "handoff";

/**
 * 这一条入队的东西是不是交接那条指令：按来源标签认，不看正文（旧版 `isHandoffEntry` 同一手法）。
 *
 * 两处读它，读的是同一件事「这一批带着交接指令」：门（`Gate.ts` 的 `carrying`：这一批的收口算不算
 * 这一趟的）与这一趟自己关闸那一处（`runDocument` 的 `closeGateForTrip`）。所以它住在标签这一处，
 * 两边同一个判据 —— 抄一份过去的话，改标签那一天只有一处跟着改。
 *
 * 只认 `HANDOFF_SOURCE_LABEL` 那一个标签：换手之后那条「接着干」的指令带的是另一个标签
 * （`HANDOFF_RESUME_SOURCE_LABEL`），两者混成一个的话，门与闸都会在一个记忆早已是新的回合上动手。
 */
export function isHandoffEntry(entry: AgentNS.InboxEntry): boolean {
  // 不带正文的条目（只用来唤醒）没有 `source`，谈不上「带着交接指令」
  if (entry.content === undefined) return false;
  const source = entry.source;
  return source.kind === "system" && source.label === HANDOFF_SOURCE_LABEL;
}

/** 成功那一条通知的码：正文里带那份 `.md` 的绝对路径，客户端按这一格做条件判断 */
export const HANDOFF_DOCUMENT_NOTICE_CODE = "handoff_document";
/** 失败那一条通知的码（旧版同名，`modules/handoff/service.ts:295`、`:402`） */
export const HANDOFF_FAILED_NOTICE_CODE = "handoff_failed";
/** 取消那一条通知的码：这一档没有旧版对应（旧版取消静默收尾），本仓要能告诉人「按停生效了」 */
export const HANDOFF_CANCELLED_NOTICE_CODE = "handoff_cancelled";

/**
 * 写文件那把手只有一个名字：类上那一格（`builtin/WriteTool.ts:17` 的 `readonly name = "write"`）。
 * 这一格是 `self` 那一档「这一段能不能自己写文档」的唯一判据，所以不在这里另写一份字面量。
 */
const WRITE_TOOL = new WriteTool();

/**
 * 内核里「钩子拒」的哪一格算这一趟的失败原因（`DeniedEvent.hook`，`packages/core/src/Agent.ts:327-337`）。
 *
 * 四道能拒的钩子里只有 `onInnerLoopStart` 是**请求级**的：它拒的是这一拍的那一次请求（根本不发出去）。
 * 硬线（`plugins/guard/Guard.ts` 的 `onInnerLoopStart`）就挂在那一格上，它拒了，模型这一回合一个字都写不了。
 *
 * 另外三格（`onToolStart` / `onUnknownTool` / `onSubAgentStart`）拒的是一次工具调用，那是软拒：交接门
 * （`Gate.ts`）的软拒就在 `onToolStart` 上 —— 模型读到引导、自己转回正题，然后照样把文档写出来。那是
 * 这一趟的**正常流程**，收进失败原因的话，一次写对了文档的交接也会带着一句「被拒过」。
 */
const HARD_LINE_HOOK = "onInnerLoopStart";

/** 交接模板那个技能的身份：目录名 `handoff`（旧版同一个约定） */
const HANDOFF_SKILL_ID = "handoff";

/**
 * 内置的交接模板（旧版 `packages/sdk/src/config/factory-skills.ts:9-26` 的 `FALLBACK_HANDOFF_TEMPLATE`）。
 *
 * 它是**兜底的那一份**，不是主路：主路去读 `handoff` 那个技能的 `SKILL.md`（{@link handoffTemplateOf}），
 * 读不到才用它（账 4.15）。两种情况都是正常结果 —— 一个没装那个技能的项目照样能交接。
 */
export const FALLBACK_HANDOFF_TEMPLATE = [
  "# Handoff Document",
  "",
  "Stop work immediately: implement no further features, do not continue unfinished tasks, and do not ask the user questions.",
  "Your only task is: verify the actual current state → write the handoff document to the path given by the handoff parameters.",
  "",
  "## 💬 Conversation Breakpoint",
  "## 🎯 Task Goal",
  "## 📊 Current State",
  "## ✅ Completed",
  "## 📋 Not Completed",
  "## 🧠 Key Decisions",
  "## ⚠️ Constraints and Preferences",
  "## 📁 File Index",
  "## 🔔 First Step for the Next Agent",
  "",
  'For anything you cannot verify, write "⚠️ Unverified"; speculation is forbidden.',
].join("\n");

/**
 * 本次交接用哪一份正文：项目里 `handoff` 那个技能的 `SKILL.md`，读不到就是内置那一份（账 4.15）。
 *
 * 技能按那四层目录找（`skills/SkillSource.ts` 的 `skillDirs`，近层优先），目录取这一段所属项目的
 * `cwd` —— 与交接文档落在同一处（{@link handoffDir}）。项目行认不出来时不抛：模板上面还有内置那一份，
 * 而「项目没了」这件事由 `handoffDir` 在更早一步报出来（那里才是真正写不下去的地方）。
 *
 * 为什么不缓存：交接是人为触发的低频动作，一次读四个目录换「改了技能立刻生效」，这笔账划算；
 * 缓存一份的话，用户改完技能要先重启宿主才看得到，而界面上没有任何地方会说这件事。
 */
async function handoffTemplateOf(app: DocumentDeps, sessionId: string): Promise<string> {
  const row: SessionRow | undefined = app.sessions.row(sessionId);
  const cwd = row === undefined ? undefined : app.store.workspaces.get(row.workspaceId)?.cwd;
  if (cwd === undefined) return FALLBACK_HANDOFF_TEMPLATE;
  const skills = await discoverSkills(skillDirs(cwd, app.paths), app.log);
  return skills.find((one) => one.id === HANDOFF_SKILL_ID)?.content ?? FALLBACK_HANDOFF_TEMPLATE;
}

/**
 * 交接文件名：`<YYYYMMDD-HHmmss>.md`，本地时间，便于人工归档（旧版 `HandoffService.ts:333-344`）。
 *
 * 时间戳只到秒：同一秒内起两趟会撞名，这里不做去重 —— 同一段会话上并发交接本来就不该发生（交接态
 * 那一格挡着），加随机后缀只会让文件名更难辨认。
 *
 * **时钟是参数**：调用方（`writeDocument`）可以给一个 `now`，自验靠它把路径抠出来；不给就是墙上那一个。
 */
export function createHandoffFileName(date: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp =
    `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}` +
    `-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
  return `${stamp}.md`;
}

/**
 * 拼本次交接的指令：`[Skill 正文] + [本次交接参数]`（旧版 `HandoffService.ts:346-437`）。
 *
 * Skill 正文里不使用占位符（本体系没有模板变量引擎），参数由代码拼在正文后面：Skill 只讲「怎么写」，
 * 代码只讲「写到哪里、有哪些能力」。`toolsAvailable` 决定最后那两段话是哪一段 —— 有工具的那一档要求
 * 模型用 write 写盘、再读回来核一遍；没有工具的那一档要求它直接给正文，落盘由调用方做。
 */
export function createHandoffInstruction(params: {
  readonly skillContent: string;
  readonly handoffPath: string;
  /** 执行者是否具备工具能力（`summary` 那一档是 false） */
  readonly toolsAvailable: boolean;
}): string {
  const { skillContent, handoffPath, toolsAvailable } = params;
  const tail = toolsAvailable
    ? [
        "Start writing now: use the write tool to put the complete document at the path given above (use the path exactly as given, do not rename it and do not move it to another directory).",
        "After writing, read it back once with the read tool to confirm it is complete, then reply with a single confirmation of no more than 40 words, **do not restate the document content**.",
      ]
    : [
        "Output the complete document body directly: no explanations, do not wrap it in a code block, the caller will persist it to disk itself.",
      ];

  return [
    "You are now to write a task handoff document for this session. The following handoff rules are mandatory.",
    "",
    "---",
    "",
    skillContent.trim(),
    "",
    "---",
    "",
    "## Handoff parameters",
    `- Handoff document absolute path: ${handoffPath}`,
    `- Tools available: ${
      toolsAvailable
        ? "yes (read / exec, etc., use them to verify the actual state)"
        : "no (you cannot inspect the disk, so for any state information always write '⚠️ Unverified', never speculate)"
    }`,
    "",
    ...tail,
  ].join("\n");
}

/**
 * 把消息序列化为 `[role]: content` 文本（旧版 `HandoffService.ts:428-437`，只有 `summary` 那一档用）。
 *
 * 段数组按 JSON 原样写进去：这一趟要看的是「说过什么」，不是「怎么出网」，所以不走 `onlineBlocks`
 * 那一份给客户端看的换算 —— 多一种正文形状，模型那一侧就多一个要理解的格式。
 */
export function serializeMessages(messages: readonly AgentNS.Message[]): string {
  return messages
    .map((message) => {
      const role = message.role ?? "unknown";
      const content =
        typeof message.content === "string" ? message.content : JSON.stringify(message.content);
      return `[${role}]: ${content}`;
    })
    .join("\n\n");
}

/**
 * 交接文档落在哪个目录：这一段所属项目的 `cwd` 下 `.ai-zen/handoffs`（旧版
 * `modules/handoff/service.ts:690-700`）。
 *
 * 按项目现算、不按进程目录：一台宿主同时开着几个项目时，交接文档要跟代码在同一处。
 * 项目行认不出来就报 `not-found`：猜一个目录写出去，人下次在项目里再也找不到它。
 */
export function handoffDir(store: Store, row: SessionRow): string {
  const workspace = store.workspaces.get(row.workspaceId);
  if (workspace === undefined) {
    throw new HostError(
      "not-found",
      "workspace-missing",
      `写不了会话「${row.id}」的交接文档：它的行指到项目「${row.workspaceId}」，那个项目已经不在了`,
      { entity: "workspace", workspaceId: row.workspaceId, sessionId: row.id },
    );
  }
  return join(workspace.cwd, ".ai-zen", "handoffs");
}

/**
 * 「没写出可用的文档」这一种失败。
 *
 * 单独一个类型只为一件事：失败的措辞要分得开 —— 这一种是「模型没交出文档」，别的是「这一步压根没
 * 跑成」（没有写工具、没在跑的会话、模型解析不出来……）。两者对用户下一步不同，混成一句「交接失败」
 * 就查不出该动哪里。
 */
export class HandoffNotWrittenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HandoffNotWrittenError";
  }
}

/**
 * 「这一段已经不在了」这一种失败：交接回合里这段会话被关闭或硬杀了。
 *
 * 单独一个类型只为一件事（与 {@link HandoffNotWrittenError} 同一个理由）：措辞要分得开 ——
 * 这一种是「没有地方可写了」，要人去重开一段会话；「没写出可用的文档」是模型没写成，那一段照旧可用。
 * 两句混成一句，用户就查不出该动哪里。旧版把这一种报成 `AgentError("closed")`（原样向上抛）。
 */
export class HandoffGoneError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HandoffGoneError";
  }
}

/** 取消：调用方按了停，或者这一趟自己发现信号已经触发（旧版 `HandoffAbortedError`） */
export class HandoffCancelledError extends Error {
  constructor() {
    super("Handoff cancelled");
    this.name = "HandoffCancelledError";
  }
}

/** 这一趟要的那几格：会话域（读行、拿活物、进/出交接态）与存储（项目目录）、通知 */
export type DocumentDeps = Pick<App, "sessions" | "store" | "notices" | "paths" | "log" | "clock" | "ids" | "translator">;

/** 写一份交接文档要的现场 */
export interface DocumentRequest {
  readonly sessionId: string;
  /** 谁去写；不给是 `self`（旧版 `defaultMode`） */
  readonly mode: HandoffMode;
  /**
   * 这一趟是哪一档。写给文档两档一模一样，差别全在写完之后的收口（`runDocument`）。
   * `writeDocument` 不读这一格（它读的是 `keepTurn`）：写文档那一段对两档是同一件事。
   */
  readonly kind?: HandoffKind;
  /** 这一趟的取消口：由 `Sessions.beginHandoff` 发，`handoff.cancel` 中止它 */
  readonly signal?: AbortSignal;
  /** 文件名那一格的时钟（自验要能把路径抠出来）；不给就是墙上那一个 */
  readonly now?: () => Date;
  /** 文档下限；不给是 {@link MIN_HANDOFF_BYTES} */
  readonly minHandoffBytes?: number;
  /**
   * 已经算好的落盘路径。换手那一档要先拿到它（取消时要删的就是这一份），而路径不能算两遍 ——
   * 钟走了一秒，两次算出来的文件名就不是同一个。不给就按 `now` 现算。
   */
  readonly handoffPath?: string;
  /**
   * `self` 那一档这一回合**先留在记忆里**，不撤（只给换手那一档）。
   *
   * 那一档紧接着会把整段记忆换掉（`Swap.commitSwap` 就往里 `splice` 一条断点），交接回合连同旧记忆
   * 一起走；先撤一遍是白撤（`rewind` 会逐条删库，而那几条本来就没落库），
   * 更要紧的是：映在屏幕上那一段指令与回执会先消失再被换掉，看起来像是交接过两次。
   * 不给（或者取消、失败）就照只写文档那一档一样撤回去 —— 记忆没换成就得退回交接前。
   */
  readonly keepTurn?: boolean;
}

/** 一份写成的交接文档 */
export interface DocumentOutcome {
  /** 那份 `.md` 的绝对路径（通知里说的就是它） */
  readonly handoffPath: string;
  readonly mode: HandoffMode;
  /** 落盘之后复核到的字节数 */
  readonly bytes: number;
}

/**
 * 这一趟的落盘计划：那份 `.md` 落在哪个绝对路径、下限几个字节。
 *
 * 单拎出来只为一件事：换手那一档要在写之前就拿到路径（取消时删的就是这一份），而路径不能算两遍 ——
 * 钟走了一秒，两次算出来的文件名就不是同一个，回滚会去删一个不存在的文件，而真写下的那一份留在盘上。
 * 给了 `request.handoffPath` 就照它（调用方已经算过了），否则按 `now` 现算。
 */
export function handoffPlan(
  app: DocumentDeps,
  request: DocumentRequest,
): { handoffPath: string; minBytes: number } {
  const row = app.sessions.row(request.sessionId);
  if (row === undefined) {
    throw new HostError(
      "not-found",
      "session-missing",
      `写不了会话「${request.sessionId}」的交接文档：库上没有这一行`,
      { entity: "session", sessionId: request.sessionId },
    );
  }
  const dir = handoffDir(app.store, row);
  // 时钟那一道接缝：不给就是墙上那一个（旧版 `createHandoffFileName(new Date())` 同一个值）
  const now = request.now ?? (() => new Date());
  return {
    handoffPath: request.handoffPath ?? join(dir, createHandoffFileName(now())),
    minBytes: request.minHandoffBytes ?? MIN_HANDOFF_BYTES,
  };
}

/**
 * 写一份交接文档：判据在调用方那一侧（`startDocument`），这里只管「产出」这一步。
 * 记忆一个字节都不动（见文件头那两条口径）—— 这一条由 `writeBySelf` 的撤回与 `summary` 的
 * 「另起一台」共同保证，这里不额外判一次。
 */
export async function writeDocument(
  app: DocumentDeps,
  request: DocumentRequest,
): Promise<DocumentOutcome> {
  const { handoffPath, minBytes } = handoffPlan(app, request);

  if (request.mode === "self") {
    await writeBySelf(app, request, handoffPath, minBytes);
  } else {
    const document = await summarize(app, request, handoffPath);
    throwIfCancelled(request.signal);
    await persist(handoffPath, document, minBytes);
  }

  const bytes = await writtenBytes(handoffPath, minBytes);
  // 最后一个取消检查点：跨过这一步即视为「文档已提交」，此后的取消不再回滚这一趟
  //（旧版 `HandoffService.ts:702-706` 同一句：过了它，`onHandoff` 那一侧的换记忆不再响应取消）
  throwIfCancelled(request.signal);
  return { handoffPath, mode: request.mode, bytes };
}

/**
 * `summary` 那一档：把序列化的历史发成一次不流式、不带工具的请求，摘成文档（旧版 `:942-1007` 的
 * `generateSummary`）。
 *
 * 那一次调用只问一句、答一句，会话的队列、历史、闸位一概不碰（与自动起名同一手法，
 * `session/title.ts` 的 `draft`）：这正是「不动历史」在这一档上成立的全部原因。
 * 模型用这一段自己那一台：摘要读的是同一份历史，换一台模型只会让「说得对不对」变成另一个问题。
 * 取消走 `complete` 的那一格 `signal`（中止在途请求），不在外面自己另造一个取消。
 *
 * 为什么不拿一台 `lifetime: "one-shot"` 的执行体发这一句：`Agent.runOnce` 是整趟执行体它带着
 * 队列、轮次、工具集与钩子，跑起来要建一整份「这一轮算不算数」的账（消息落不落库、被中止那一轮
 * 怎么收场），而这一趟一个字都不落库；同一句在 `Agent.runOnce` 与 `model.complete` 上差的就是
 * 这一份账。`title.ts:118-138` 那一处已经是这个形状，两处同一件事就该走同一条路。
 *
 * 这里会出什么错：模型的实现没有这一趟（注入的 `Model` 只有流式那一路）时，拿不到任何正文 ——
 * 按 `title.ts` 同一处报 `model-not-completable`，不退回 `runOnce`：那是另一件事，换一条路接着
 * 跑会把「哪一台模型没有非流式请求」盖成一句「这一次没写出文档」。
 */
async function summarize(
  app: DocumentDeps,
  request: DocumentRequest,
  handoffPath: string,
): Promise<string> {
  const session = await liveSession(app, request.sessionId);
  const instruction = createHandoffInstruction({
    // 技能里那一份模板优先，读不到才是内置那份（账 4.15）
    skillContent: await handoffTemplateOf(app, request.sessionId),
    handoffPath,
    // 这一档没有工具：指令最后那一段因此是「直接把正文给我」
    toolsAvailable: false,
  });
  const history = serializeMessages(session.agent.messages);
  // 这一段自己那一台模型，以及它此刻那一份参数（思考档也在里面）：摘要是这一段的事，不另挑一台
  const model = session.agent.model;
  if (!(model instanceof EndpointModel)) {
    throw new HostError(
      "internal",
      "model-not-completable",
      `写不出会话「${request.sessionId}」的交接摘要：它跑的这台模型（${model.id}）发不了非流式请求`,
      { entity: "session", sessionId: request.sessionId },
    );
  }
  // 消息按内核那一份形状造（`id` / `createdAt` / `role` 是 `AgentNS.Message` 必填的三格）：这一趟
  // 不进任何一段历史，这个 id 只在这一条请求里存在
  const document = await model.complete(
    {
      params: session.agent.params,
      messages: [
        {
          id: app.ids.next(),
          createdAt: app.clock.now(),
          role: AgentNS.Role.User,
          content: `${instruction}\n\n---\n\n## Session history\n\n${history}`,
        },
      ],
      tools: [],
    },
    request.signal,
  );
  throwIfCancelled(request.signal);
  if (document.trim() === "") {
    throw new HandoffNotWrittenError(
      `没写出可用的文档：那一次调用一条正文都没有回来（${handoffPath} 上什么都没有写）`,
    );
  }
  return document;
}

/**
 * `self` 那一档：在原会话里投一条指令，让它自己用 write 把文档写下去（旧版 `runSelfHandoff`，
 * `:840-900` 附近）。
 *
 * 成败以**门报的结局**为主判据（`SelfHandoffOutcome`，`plugins/handoff/Gate.ts`）：四格里 `written` 才可能
 * 算写成，盘上那一判（`writtenBytes`，`MIN_HANDOFF_BYTES`）是复核 —— 两者不一致时**以盘为准**，
 * 并记一句 stderr（盘上有没有那份文档是外部事实，门的四格是这一回合的经过）。不看状态、不等定时器：
 * 模型可能只回一句「已写好」而一个字没写，那种情况它连工具都没调，这一批结束就是结论（`missing`，
 * 旧版同一句）。
 *
 * **这一回合只许写这份文档**：投递之前把门 `arm` 上（只放行写 `handoffPath` 的那一次 `write`，其余
 * 改工作区的工具软拒），这一趟结束（成了、没成、取消、会话没了）在 `finally` 里 `disarm`。门是这一段
 * 会话上那一份（`app.handoff` 按会话记的那一张表：{@link gatesOf}，「一段一份、开关进出」，
 * 见 `Gate.ts` 文件头最后一段）。
 * **`cwd` 取 `agent.cwd`**：它就是 `ToolCallContext.cwd` 携带的那一格（`Session` 造执行体时给的是
 * `workspaceCwd()`），门因此与 `write` 工具按同一个基准归一；用 `process.cwd()` 会踩 `Gate.ts` 文件头
 * 第 ① 条那个坑。
 *
 * **这一档要自己把历史还原**：只写文档这一档做完之后历史一条都不许多（文件头第二条口径）。做法是
 * 内核的 `rewind(那个 messageId)` —— 交接回合从那条 user 消息起的全部从记忆里删掉，库里那几行跟着
 * `message-removed` 那一处订阅一起删（`session/Session.ts` 的 `attach()`）。自己 `splice` 一遍内存
 * 不算数：库里那几行会留下，重启之后它们又回来了。
 * 换手那一档是唯一的例外（`request.keepTurn`）：那一回合留着，因为它与旧记忆一起被换掉 ——
 * 换成了就不撤，没换成（取消、失败）照撤，两条路由 `Swap.rollbackSwap` 与这里的 `finally` 各管一段。
 *
 * 这里会出什么错：投一条 `high` 档的指令（它会在内循环的工具轮边界被取走，插进正在跑的那一轮里）；
 * 或者交接回合不撤（用户看到一段与他问的话无关的长指令，而且它此后每一轮请求都要带上）。
 */
async function writeBySelf(
  app: DocumentDeps,
  request: DocumentRequest,
  handoffPath: string,
  minBytes: number,
): Promise<void> {
  const session = await liveSession(app, request.sessionId);
  const agent = session.agent;
  // 没有写文件那把手就没有这条路：不退化成 `summary`（换一个执行者接着写，会把一次失败的交接
  // 显示成成功，旧版 `:955-970` 同一句）
  if (!agent.tools.some((tool) => tool.name === WRITE_TOOL.name)) {
    throw new HostError(
      "unsupported",
      "handoff-no-write-tool",
      `这一段写不了交接文档：它手上没有 ${WRITE_TOOL.name} 这把工具，文档没有落到盘上的路子。没有换一个执行者接着写 —— 要的是那份单独的摘要，就明确地要它。`,
      { entity: "session", sessionId: request.sessionId, reason: "no-write-tool" },
    );
  }
  // 取走那一道闸关着时投进去只会排在队里，等放行之后自己跑起来 —— 这一趟就永远等不到结论
  if (agent.isInboxOutputPaused) {
    throw new HostError(
      "busy",
      "handoff-output-paused",
      `这一段写不了交接文档：取走那一道闸关着，它此刻不接新活，投进去的指令只会排在队里。没有换一个执行者接着写。`,
      { entity: "session", sessionId: request.sessionId, reason: "output-paused" },
    );
  }
  throwIfCancelled(request.signal);

  const instruction = createHandoffInstruction({
    // 技能里那一份模板优先，读不到才是内置那份（账 4.15）
    skillContent: await handoffTemplateOf(app, request.sessionId),
    handoffPath,
    toolsAvailable: true,
  });

  /**
   * 门：这一趟只放行「写这份文档」的那一次工具调用，别的写操作一律软拒（`Gate.ts` 的三条判决）。
   * 臂在这一处、在两件事之间：投递之前（这一回合的第一拍起就有约束），盘上那一判之前。
   * `arm` / `disarm` 走模块服务那一格（`app.handoff`，{@link gatesOf}）：门与中间件那一侧说的
   * 必须是同一份，两处各造一份就是两道门各判各的。
   */
  const gates = gatesOf(app);
  const watch = gates.arm(request.sessionId, handoffPath, agent.cwd);
  /**
   * 这一回合里内核报过的硬线拒（`denied`，只有 {@link HARD_LINE_HOOK} 那一格收）。
   *
   * 为什么非订不可：硬线拒的那一次请求根本不发出去，内核报的是 `denied` 而不是 `failed` —— 只订
   * `failed` 的话，失败原因是空的，最后那句话就成了「模型没有调用 write」：一句骗人的话，真因是
   * 「这一次请求被阈值拦住了」。旧版同一个坑（`HandoffService.runSelfHandoff` 只订 `failed`）。
   *
   * 只在交接这一回合里订（与投递同生共死，`finally` 里摘掉）：摘晚了，此后每一次撞线都会被收进
   * 一次早已结束的交接的理由里。
   */
  const blocked: string[] = [];
  const stopWatchingDenials = agent.on("denied", ({ hook, reason }) => {
    if (hook !== HARD_LINE_HOOK) return;
    blocked.push(reason);
  });
  // 这一回合留在记忆里没有（换手那一档成了才有这一格）：见下面 finally
  let kept = false;
  /** 投进去的那条指令（`push` 抛了就一直是 `undefined`）：撤回合时要按它的 id 起撤 */
  let pushed: { messageId: string } | undefined;

  try {
    // 缓档：这一批跑完了才会被取走，不会插进正在跑的那一轮里（与旧版那条 `priority: "low"` 同一个理由）
    pushed = session.push({
      content: instruction,
      priority: "low",
      source: { kind: "system", label: HANDOFF_SOURCE_LABEL },
    });

    // 四格里先落定的那一格（取消信号一响就按「被中断」算，不等这一批收尾）
    const outcome = await waitOutcome(watch, request.signal);
    // 取消：这一回合不算数 —— 落到 finally 里撤掉，然后走已有的取消路径（通知说「已取消」）。
    // 换手那一档也一样（记忆没换成就得退回交接前，截断在 `Swap.rollbackSwap` 里还会再走一遍，
    // 两处办的是同一件事，先在这里撤是因为这里知道投递那一刻的 id）
    if (outcome === "interrupted") throw new HandoffCancelledError();
    // 会话没了：没有可写的地方，也不必为一个已终止的会话再跑一次全量输入。与「没写出文档」分开报
    if (outcome === "gone") {
      throw new HandoffGoneError(
        `这一段已经不在了：交接回合里它被关闭或硬杀了，没有地方再写这份文档（${handoffPath} 上没有产出）`,
      );
    }
    // 写成那一趟还要等这一批收口：此后这段会话的消息不再增长，换手要换的就是定下来的这一份
    if (outcome === "written") await waitRoundOver(watch, request.signal);
    throwIfCancelled(request.signal);

    // 复核：盘上那一份在不在、到不到下限（不合格的那份由 `writtenBytes` 顺手删掉）
    const bytes = await writtenBytes(handoffPath, minBytes).catch(() => undefined);
    if (outcome === "written" && bytes === undefined) {
      // 结局说写了、盘上没有（不到下限或根本不在）：以盘为准
      noteDisagreement(app.log, request.sessionId, "written", bytes, handoffPath);
      throw notWrittenError(handoffPath, minBytes, blocked);
    }
    if (outcome === "missing" && bytes === undefined) {
      // 一个字节都没写出来（硬线拒过就带上那条理由）
      throw notWrittenError(handoffPath, minBytes, blocked);
    }
    if (outcome === "missing") {
      // 结局说没写、盘上有：以盘为准 —— 文档已经在那儿了，那这一趟就是写成了
      noteDisagreement(app.log, request.sessionId, "missing", bytes, handoffPath);
    }
    // 写成了：换手那一档这一回合先留在记忆里，整段记忆马上被换掉（`keepTurn`）
    kept = request.keepTurn === true;
  } finally {
    // 撤交接回合：从**投进去的那条 user 消息**起整段删（`rewind` 的语义就是「这一条与它之后的」）。
    // 放在 finally 里：取消、失败、换手失败三条路都要把历史还原成投递之前那一条不差的样子；
    // 只有「换手真要成了」那一条不撤（`kept`）—— 理由见 `DocumentRequest.keepTurn`
    stopWatchingDenials();
    // 门在这一趟结束（成了 / 没成 / 取消 / 会话没了）就完全让开：下一趟由下一个 `arm` 重新划界。
    // 与撤回合同一个 `finally`：漏一条路，下一趟交接就带着上一趟那份文档的路径当门限
    gates.disarm(request.sessionId);
    if (!kept && pushed !== undefined) agent.rewind(pushed.messageId);
  }
}

/**
 * 这一段的活物；没有就是「没有在跑的 Agent」（旧版 `assertStartable` 的第二条判据）。
 *
 * 装配失败（模型解析不出来、工作区打不开）与「表里根本没有它」在这里落到同一句话上：四个调用点
 * （`summarize` / `writeBySelf` / `assertStartable` / 换手那一趟）要的都是「它没在跑，先唤醒它」，
 * 而装配那一份错由 `Sessions.liveIfAssembled` 另记一行。照旧把那个 promise 原样交出去的话，
 * 装配失败时它们报出来的是「模型配置」的错，读者照着去改配置，而会话只是没起来
 * （活物表里那一格是 promise，装配失败时它 reject，见 `Sessions.liveIfAssembled` 的注释）。
 */
async function liveSession(app: DocumentDeps, sessionId: string): Promise<Session> {
  const live = app.sessions.get(sessionId);
  const session =
    live === undefined
      ? undefined
      : await app.sessions.liveIfAssembled(
          sessionId,
          live,
          "its handoff document cannot be written",
        );
  if (session === undefined) {
    throw new HostError(
      "not-found",
      "session-missing",
      `写不了会话「${sessionId}」的交接文档：这一段没有在跑，先叫醒它`,
      { entity: "session", sessionId, reason: "no-agent" },
    );
  }
  return session;
}

/**
 * 等这一趟的结局：门报的四格里先落定的那一格（`onToolEnd` / `onOuterLoopEnd` / `onAbort` / `onStop`）。
 *
 * 取消信号响了就按「被中断」算 —— `handoff.cancel` 只中止这一趟的取消口（`Sessions.cancelHandoff`），
 * 不碰执行体，所以那一格不会从钩子那边自己落定。
 *
 * 不用定时器：这一回合什么时候结束由请求与工具决定，猜一个数早晚会错（旧版同一句）。
 */
function waitOutcome(watch: SelfHandoffWatch, signal?: AbortSignal): Promise<SelfHandoffOutcome> {
  return raceSignal(watch.outcome, signal, "interrupted");
}

/**
 * 等这一批收口（`written` 之后还要等它）：此后这段会话的消息不再长，换手要换的就是定下来的这一份。
 * 取消来了也提前交回 —— 结论由调用方按结局判，收尾统一在 `runDocument`。
 */
function waitRoundOver(watch: SelfHandoffWatch, signal?: AbortSignal): Promise<void> {
  return raceSignal(watch.over, signal, undefined);
}

/**
 * 一个已经会落定的事实，加上「取消信号响了就先交回 `onAbort` 那个值」。
 *
 * 用 `Promise.race` 的写法而不是给每个事实各造一个取消承诺：谁先落下就是谁，监听器在交回时摘掉
 *（一个会话上连做几趟交接，取消口是同一条 `AbortSignal` 也攒不下来）。
 */
function raceSignal<T>(fact: Promise<T>, signal: AbortSignal | undefined, onAbort: T): Promise<T> {
  if (signal === undefined) return fact;
  if (signal.aborted) return Promise.resolve(onAbort);
  return new Promise<T>((resolve) => {
    const onSignal = () => resolve(onAbort);
    signal.addEventListener("abort", onSignal, { once: true });
    void fact.then((value) => {
      signal.removeEventListener("abort", onSignal);
      resolve(value);
    });
  });
}

/**
 * 「没写出可用的文档」那一句：硬线拒过一次就带上它的理由，否则就是最普通的那一句。
 *
 * 为什么非带上不可：硬线拒的那一次请求根本不发出去，模型一个字都写不了 —— 那与「模型没调用 write」
 * 是两件要人做不同动作的事。那一句话里带着两个数（这一次要带上去多少输入、那条线在哪），
 * `plugins/guard/Guard.ts` 的 `blockedSentence` 原样接在后面（旧版同一个坑，`runSelfHandoff` 只订 `failed`）。
 */
function notWrittenError(
  handoffPath: string,
  minBytes: number,
  blocked: readonly string[],
): HandoffNotWrittenError {
  const blockedReason = blocked[0];
  if (blockedReason !== undefined) {
    return new HandoffNotWrittenError(
      `没写出可用的文档：这一回合的请求被硬线挡住了，模型一个字都写不了 —— ${blockedReason}`,
    );
  }
  return new HandoffNotWrittenError(
    `没写出可用的文档：这一回合没有把文档写到 ${handoffPath}（模型没有调用 write，或者写出来的不到 ${minBytes} 字节）`,
  );
}

/**
 * 门的结局与盘上那一判不一致：以盘为准，并记一句 —— 不一致本身是个信号（门漏了一次写、或者盘上有
 * 一份不是这一趟写的），静默按盘处理会让它永远查不出来。
 *
 * 只记日志、不改判据：盘上有没有那份文档是外部事实，比任何一回合的经过都硬。
 */
function noteDisagreement(
  log: Log,
  sessionId: string,
  outcome: SelfHandoffOutcome,
  bytes: number | undefined,
  handoffPath: string,
): void {
  const disk =
    bytes === undefined
      ? "there is no usable document on disk"
      : `the document on disk is ${bytes} bytes`;
  log.warn(
    `Handoff of session "${sessionId}": the gate reported "${outcome}" but ${disk} (${handoffPath}); taking the disk as the truth`,
  );
}

/**
 * 把文档落到盘上：**先判下限、再写**。
 *
 * 顺序是这一处的全部要点：先写再判，判不过时那个半截文件已经在盘上了 —— 下一次接手方会把不完整的
 * 内容当成真实交接读进去（旧版 `discardPartialFile` 就是为了收这一手）。判不过就一个字节都不写。
 */
async function persist(handoffPath: string, document: string, minBytes: number): Promise<void> {
  const bytes = Buffer.byteLength(document, "utf-8");
  if (bytes < minBytes) {
    throw new HandoffNotWrittenError(
      `没写出可用的文档：模型只回了 ${bytes} 字节，不到 ${minBytes} 字节（${handoffPath} 上一个字节都没写）`,
    );
  }
  await mkdir(dirname(handoffPath), { recursive: true });
  await writeFile(handoffPath, document, "utf-8");
}

/**
 * 盘上那份文档写出来了没有：文件在、且不小于 {@link MIN_HANDOFF_BYTES}（旧版 `isHandoffFileReady`，
 * `:987-997`）。只 `stat`、不读内容 —— 判断「够不够长」不需要读懂写了什么。
 *
 * 判不过就把这一趟留下的文件删掉再抛：盘上留一个 0 字节或半截的 `.md`，比没有它更坏。
 */
async function writtenBytes(handoffPath: string, minBytes: number): Promise<number> {
  try {
    const info = await stat(handoffPath);
    if (info.isFile() && info.size >= minBytes) return info.size;
  } catch {
    // 文件根本不在：落盘那一步没走到（`self` 那一档最常见的失败）
  }
  await unlink(handoffPath).catch(() => undefined);
  throw new HandoffNotWrittenError(
    `没写出可用的文档：盘上没有 ${handoffPath}，或者它不到 ${minBytes} 字节`,
  );
}

/** 取消检查点：每经过一个阶段确认一次，别让人按了停之后接着写（旧版 `throwIfAborted`） */
function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted === true) throw new HandoffCancelledError();
}

/** 这一趟是不是被取消掉了：信号触发，或者抛出来的就是取消那一种 */
export function isCancelled(cause: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted === true) return true;
  if (cause instanceof HandoffCancelledError) return true;
  const name = (cause as { name?: string } | null)?.name;
  return name === "AbortError" || name === "APIUserAbortError";
}

/**
 * 起一趟交接：判据当场过（不过就抛，调用方拿得到理由），过了之后把真跑的那一趟交给后台。
 *
 * 两档（`kind`）判据完全一样、交接态与取消口完全一样，分岔只在后台那一趟的最后一步
 *（`runDocument`）：`document` 写完就收，`swap` 写完再把记忆换掉。缺省是 `swap`（旧版也是它，
 * 见 `DEFAULT_HANDOFF_KIND`）；只写文档那一档要调用方自己开口：它把文档写出来而记忆一个字不动，
 * 于是这一段接下来还接在一份早就该换掉的记忆上 —— 意外拿到它比意外拿到 `swap` 危险。
 *
 * 不等结果，与旧版 `handoff.start` 同一条口径：交接是一整次模型调用，等它就是把「开始了」这句话
 * 扣到交接快结束时才说 —— 那期间界面上还允许发消息。成与不成从通知里看。
 */
export async function startDocument(
  app: DocumentDeps,
  input: {
    readonly sessionId: string;
    readonly mode?: HandoffMode;
    readonly kind?: HandoffKind;
    readonly now?: () => Date;
    readonly minHandoffBytes?: number;
  },
): Promise<{ sessionId: string; mode: HandoffMode; kind: HandoffKind }> {
  const kind = kindOf(input);
  const mode = input.mode ?? "self";
  await assertStartable(app, input.sessionId, mode);
  // 「这一段正在交接」那一格由会话域持有（`Sessions`），进这一格同时拿到这一趟的取消口；
  // 换手那一档同一刻进「不落库」那一格（交接回合不属于下一份记忆，见 `Sessions.suppressesPersist`）
  const signal = app.sessions.beginHandoff(input.sessionId, {
    suppressPersist: kind === "swap",
  });
  // 开局那一帧（`_handoff { handingOff: true }`）发在起趟之前：`true` 与 `false` 一比一，
  // 客户端据此算「在交接中」；先发再开跑，就不会有「已经开始、界面还不知道」的那一段窗口
  await emitHandoff(app, input.sessionId, true);
  const request: DocumentRequest = {
    sessionId: input.sessionId,
    mode,
    kind,
    signal,
    ...(input.now === undefined ? {} : { now: input.now }),
    ...(input.minHandoffBytes === undefined ? {} : { minHandoffBytes: input.minHandoffBytes }),
  };
  void runDocument(app, request).catch((cause: unknown) => {
    // 这一条路上没有人等结果：收不了尾的那一下只记一句，绝不变成一个没人接的 rejection
    app.log.warn(`Cannot finish the handoff of session "${input.sessionId}": ${describe(cause)}`);
  });
  return { sessionId: input.sessionId, mode, kind };
}

/**
 * 交接这一趟的判据（旧版 `assertStartable`，五条，顺序不能换）：
 * 行在不在 → 有没有活物 → 是不是已经在交接 → 还压着话没有 → （`self` 那一路）输出闸开不开。
 *
 * 「已经在交接」那一条留在 `beginHandoff`（会话域那一格只有一个写口）：这里只判其余四条。顺序仍有
 * 意义：没有活物时后面几条都无从谈起；最后那条只对 `self` 成立 —— `summary` 那一档根本不往这一段
 * 的队列里投东西，闸关着也不影响它。
 */
async function assertStartable(
  app: DocumentDeps,
  sessionId: string,
  mode: HandoffMode,
): Promise<void> {
  const row = app.sessions.row(sessionId);
  if (row === undefined) {
    throw new HostError(
      "not-found",
      "session-missing",
      `发起不了会话「${sessionId}」的交接：库上没有这一行`,
      { entity: "session", sessionId },
    );
  }
  const session = await liveSession(app, sessionId);
  if (session.agent.state === "working") {
    throw new HostError(
      "busy",
      "handoff-busy",
      `会话「${sessionId}」此刻交接不了：这一轮还在跑，等它答完`,
      { entity: "session", sessionId, reason: "working" },
    );
  }
  if (session.agent.inboxSize > 0) {
    throw new HostError(
      "busy",
      "handoff-busy",
      `会话「${sessionId}」此刻交接不了：还有 ${session.agent.inboxSize} 条消息排着队没跑，等它们跑完`,
      { entity: "session", sessionId, reason: "queued" },
    );
  }
  // `self` 那一档要往这一段里投一条指令：闸关着时不投（`writeBySelf` 里还会再判一次，那一处是
  // 判据与投递之间隔着一次模型调用的那一段窗口）
  if (mode === "self" && session.agent.isInboxOutputPaused) {
    throw new HostError(
      "busy",
      "handoff-output-paused",
      `会话「${sessionId}」此刻交接不了：取走那一道闸关着，先把它开回来`,
      { entity: "session", sessionId, reason: "output-paused" },
    );
  }
}

/**
 * 真跑的那一趟：按这一档分岔，三条收场（成 / 不成 / 被取消）各说一句，最后走同一处收口。
 *
 * 分岔只有一步：`document` 写完文档就收（片一那一路，一个字节都没动）；`swap` 写完再把记忆换掉
 *（`Swap.commitSwap`：存档行 → 改挂 → 新记忆 → 碰 `updatedAt` → 发一片 `_message_removed`）。
 *
 * 三条收场都要走同一处收口：退出交接态、发一片 `_handoff { handingOff: false }`，以及处置这一趟关过的
 * 那道输出闸 —— **闸怎么处置三档不一**（判据在 `finally` 那一段）：成与失败把它开回来，被用户中断那一路
 * 保持关着（账 4.11 的裁定）。留在交接态里的会话此后每一拍 `idle` 都会被自动交接跳过 —— 那不是「安静」，
 * 是这一段从此不再自动交接。
 */
async function runDocument(app: DocumentDeps, request: DocumentRequest): Promise<void> {
  const kind = kindOf(request);
  /**
   * 这一趟那几句话说出去的翻译口：按**这一段会话所属那个项目**的语言（`TRD.md` §18.3「读的那一侧按
   * 这一次的处境」）。一趟只服务一段会话，所以只问一次。
   */
  const t = app.translator.at({ workspaceId: app.sessions.row(request.sessionId)?.workspaceId });
  /**
   * 这一趟把输出闸关过没有。判据是「这一趟关的」，不是「此刻还在不在交接态」：取消会抢先把这一段从
   * 交接态里摘掉（`cancelHandoff` 先摘牌再中止），而闸是这一趟关的，于是也只有这一趟说得清该不该动它。
   * 收口拿它与 `ending` 一起决定开不开（`finally` 那一段）。
   */
  let closedGate = false;
  /**
   * 这一趟的收场：成 / 被用户中断 / 失败。输出闸的处置按它分岔，三档里只有**被用户中断**那一档停在
   * 暂停（账 4.11）。它只在这两处写：`try` 的最后一句记「成」，`catch` 里按取消判据分另外两档。
   * 初值取「失败」的口径 —— 除了认得出的用户中断，其余一律按 4.25 把闸开回来。
   */
  let ending: "done" | "cancelled" | "failed" = "failed";
  /** 关闸那一处订的东西（`self` 那一档是一个 `outer-loop-start` 订阅）：收口时摘掉 */
  let stopWatchingRound: (() => void) | undefined;
  /** 换手那一档的现场：取消或失败要照它退回交接前（只写文档那一档没有这一格） */
  let trace: SwapTrace | undefined;
  /**
   * 记忆换成了没有：换成了就不再回滚 —— 同时也记下换成的两样东西：存档那一段的 id（通知里要说），
   * 与那份文档的路径（换完之后那条「接着干」指令要指它）。
   */
  let swapped: { readonly archivedSessionId: string; readonly handoffPath: string } | undefined;
  try {
    // 关闸：交接这一趟的闸只在这里关（见 `closeGateForTrip`）。它排在这一趟最前面 —— 交接那一批
    // 被取走那一刻闸就该已经关着，否则用户的消息会跟着这一批一起被取走
    stopWatchingRound = await closeGateForTrip(app, request, kind, () => {
      closedGate = true;
    });
    const outcome = await runTrip(app, request, kind, {
      onTrace: (made) => {
        trace = made;
      },
      onSwapped: (archivedSessionId, handoffPath) => {
        swapped = { archivedSessionId, handoffPath };
      },
    });
    app.notices.push({
      level: "success",
      code: HANDOFF_DOCUMENT_NOTICE_CODE,
      sessionId: request.sessionId,
      // 永久留到用户自己清：路径是这条通知的全部内容，一闪而过就等于没说
      durationMs: null,
      // 两档的码是同一个（客户端按码分支的口径不变），句子说清这一档多了什么：换手那一档的收尾是
      // 「记忆换了」，而那份文档仍然是用户要去读的东西
      message:
        swapped === undefined
          ? t("交接文档已写到 {path}", { path: outcome.handoffPath })
          : t("交接文档已写到 {path}；记忆已换手，旧记忆成为存档会话 {sessionId}", {
              path: outcome.handoffPath,
              sessionId: swapped.archivedSessionId,
            }),
    });
    // 走完这一趟没出岔子：只写文档那一档写完就成，换手那一档换成了才算成（`swapped` 有值）
    ending = "done";
  } catch (cause) {
    // 换手那一档：记忆没换成就是「退回交接前」。截掉这一趟多出来的消息（`self` 那一档的交接回合），
    // 取消连这份文档一起丢掉（旧版 `discardPartialFile`）；失败留下文档 —— 它是一份真写成了的东西
    if (kind === "swap" && trace !== undefined && swapped === undefined) {
      await rollbackSwap(app, {
        trace,
        discardDocument: isCancelled(cause, request.signal),
      }).catch((failure: unknown) => {
        // 退回本身失败不是第二次错误：记忆里多出来的那几条已经不影响库（那几条本来没落库）
        app.log.warn(
          `Cannot roll back the handoff of session "${request.sessionId}": ${describe(failure)}`,
        );
      });
    }
    if (isCancelled(cause, request.signal)) {
      // 用户按了中断：这一趟的闸停在关着那一边（账 4.11 的裁定），收口不再碰它。
      // 例外只有一种：记忆已经换掉了 —— 那一路没有可回滚的东西（`Swap.ts`：换完之后取消不再回滚，
      // 改成把闸开回来），按成功那一档处置。
      ending = swapped === undefined ? "cancelled" : "done";
      // 两档各是一整句字面量：没有原因的那一档不拼一个空括号
      const reason = cancelledReason(cause);
      app.notices.push({
        level: "info",
        code: HANDOFF_CANCELLED_NOTICE_CODE,
        sessionId: request.sessionId,
        durationMs: null,
        message:
          reason === undefined
            ? t("交接已取消：这一段没有产出文档")
            : t("交接已取消：这一段没有产出文档（{reason}）", { reason }),
      });
      return;
    }
    // 不是用户按的停：这一档照 4.25 把闸开回来（只有中断回滚才停在暂停）
    ending = "failed";
    app.notices.push({
      level: "error",
      code: HANDOFF_FAILED_NOTICE_CODE,
      sessionId: request.sessionId,
      // 永久：失败的原因得有机会读到，一闪而过的错误档等于没说（旧版同一句）
      durationMs: null,
      message: t("交接失败：{reason}", { reason: describe(cause) }),
    });
  } finally {
    // 先摘关闸那一处订阅：此后这一段的 `outer-loop-start` 与这一趟无关（尤其要排在开闸与投那条
    // 「接着干」之前 —— 那一条不是交接指令，也不该被当成一次交接关闸）
    stopWatchingRound?.();
    /**
     * 输出闸只在「成」与「失败」两档开回来，**被用户中断那一路保持关着**（账 4.11、4.25）。
     *
     * 裁定原文（2026-12-14 仓主）：「回滚一定是用户行为；如果回滚之后又因为其他事件造成继续运行，
     * 那才是真 BUG。」回滚只发生在人按中断的时候，所以按停之后这一段停在暂停状态、不替用户按「继续」。
     * 这一档因此一件事都不做：闸本来就是关着的，`session.gates` 与列表那一行的 `outputPaused` 照实
     * 读得到 —— 用户自己按的停，他知道，不必再为此发一条通知。
     *
     * 另外两档开回来是账 4.25：交接完这一段接着取新活；失败那一档同理，只有中断回滚才停在暂停。
     *
     * 开闸排在出交接态之前：这两件事的先后对客户端没有意义（那一片在最后发），但对「此刻还在不在
     * 交接态」的读者有意义 —— 闸开着、交接态还没摘的那一小段，正是「这一趟还在收尾」
     */
    if (closedGate && ending !== "cancelled") await openOutputGate(app, request.sessionId);
    app.sessions.endHandoff(request.sessionId);
    // 换手成了：往新记忆里投一条「接着干」（旧版 `HandoffService.migrate` 里那一步，`:483-484`）。
    // **排在出交接态之后**：这一条要落库，而落库口（`Session.push`）在「换手期间不落库」那一格还在时
    // 会跳过它 —— 那一格由 `endHandoff` 摘掉。它不属于交接回合，它是新记忆的第一句。
    // **排在 `_handoff { handingOff: false }` 之前**：客户端看到「交接结束」那一刻，新记忆里已经有
    // 一条在等着跑的话（它在闸开之后投进去，所以下一拍就取走）
    if (swapped !== undefined) {
      await pushResumeInstruction(app, request.sessionId, swapped.handoffPath);
    }
    await emitHandoff(app, request.sessionId, false);
  }
}

/** 收口那几件小事的回调：换手那一档中途要把几个事实交给 `runDocument`（它们决定失败时怎么退） */
interface TripReport {
  readonly onTrace: (trace: SwapTrace) => void;
  /** 记忆换成了：存档那一段的 id，与那份交接文档的路径（换完之后那条指令要指它） */
  readonly onSwapped: (archivedSessionId: string, handoffPath: string) => void;
}

/**
 * 换手成功之后那条「接着干」指令的投递口（正文与来源标签在 `Swap.ts`：`createResumeInstruction` /
 * `HANDOFF_RESUME_SOURCE_LABEL`）。
 *
 * 三个取值都不是随便挑的：
 * - `priority: "high"`：这属于「现在就该做」的事，与用户说的那句话同级（旧版 `:867-868` 同一个取值）。
 *   这一段此刻是 idle，没有「插进正在跑的那一轮」的风险；
 * - `source: { kind: "system", label: HANDOFF_RESUME_SOURCE_LABEL }`：它不是谁说的话，是宿主替新记忆
 *   写的第一句；标签与交接指令那一条**不同**（为什么必须不同，见那个常量那一段话）；
 * - **走 `Session.push`**：它落账（消息行 + 排队行）。这一条必须落库 —— 它不是交接回合的一部分，
 *   而是新记忆的第一句：不落库的话，重启之后那段会话既不知道自己为什么在干活，也丢了那条指令。
 *
 * **闸开着才有意义**：调用点在 `runDocument` 的收口里，排在开闸与出交接态之后 —— 关着的时候投进去
 * 只会排在队里，等放行之后自己跑起来。
 *
 * 投不进去不算这一趟失败（旧版 `:871-876` 同一句）：记忆已经换完，这一趟真正要做的事都做完了。队列
 * 关着只可能是「这一段在这期间已经结束」，而那种情况也不会有人去读那份文档。
 */
async function pushResumeInstruction(
  app: DocumentDeps,
  sessionId: string,
  handoffPath: string,
): Promise<void> {
  const session = await liveSessionOf(app, sessionId);
  if (session === undefined) return;
  try {
    session.push({
      content: createResumeInstruction(handoffPath),
      priority: "high",
      source: { kind: "system", label: HANDOFF_RESUME_SOURCE_LABEL },
    });
  } catch (cause) {
    app.log.warn(`Cannot push the resume instruction of session "${sessionId}": ${describe(cause)}`);
  }
}

/**
 * 这一趟真正做的事：写完文档，换手那一档再把记忆换掉。成功交回那份文档的落盘结果。
 *
 * 换手那一步的三件先后不能换：
 * ① 闸在换记忆**之前**就关着 —— 这一句话之后旧记忆就要没了，新落进来的话会跑在一份已经作废的记忆上
 *  （关闸那一处在 `runDocument` 的 `closeGateForTrip`：`self` 那一档关在交接那一批被取走那一拍，
 *   这一处不碰闸）；
 * ② `commitSwap` 里那个事务（存档行 → 改挂 → 新记忆）在改内存之前 —— 落库失败时内存还没动；
 * ③ 换完才算「这一趟成了」，此后取消不再回滚（只把闸开回来）。
 */
async function runTrip(
  app: DocumentDeps,
  request: DocumentRequest,
  kind: HandoffKind,
  report: TripReport,
): Promise<DocumentOutcome> {
  if (kind !== "swap") {
    // 只写文档那一档：片一那一路，一行没动
    return writeDocument(app, request);
  }

  // ① 先算路径、记下交接前的样子：取消时删的就是这一份、退的就是这几条
  const plan = handoffPlan(app, request);
  const trace = await traceBeforeSwap(app, request.sessionId, plan.handoffPath);
  report.onTrace(trace);

  // ② 写文档（两档共用那一份实现）。`keepTurn`：交接回合先留在记忆里 —— 整段记忆马上要被换掉
  const outcome = await writeDocument(app, {
    ...request,
    handoffPath: plan.handoffPath,
    keepTurn: true,
  });

  // ③ 换手：记忆一换，旧记忆就没了（闸已经在这一趟开头关上了，见 `closeGateForTrip`）
  const session = await liveSession(app, request.sessionId);
  const made = commitSwap(app, {
    session,
    handoffPath: outcome.handoffPath,
    ...(request.now === undefined ? {} : { at: request.now().getTime() }),
  });
  report.onSwapped(made.archivedSessionId, outcome.handoffPath);
  return outcome;
}

/**
 * 关闸：这一段从此刻起不再按旧记忆取新活。交回「这一趟真把它关上了没有」。
 *
 * **时序按执行者分两条**，两条都是「这一趟关的、也就只有这一趟会开」（`runDocument` 的 `closedGate`）：
 *
 * - `self`：等到**交接那一批被取走那一拍**（`outer-loop-start` 且这一批里带着交接指令）。不能提前到
 *   投递之前 —— 输出闸管的就是「取」：关着的时候投进去的那条交接指令自己也取不出来（队列的
 *   `takeAll()` 在开关上直接回空，`asTakeAll()` 停在开关上不退出），交接回合于是永远不会开始，
 *   这一趟就永远等不到结局。而取件是一次把队列里现有的全取走，所以这一拍关下去之后，非交接的
 *   消息就只能排在队里等收口（旧版正是把这一手放在 `HandoffGuardPlugin.onOuterLoopStart`）；
 * - `summary`：不往这一段投任何东西（另起一台执行体摘历史），换手那一档要在换记忆**之前**关着，
 *   所以当场关。只写文档那一档没有要换的记忆，不关（不必白停一段）。
 *
 * 交回撤掉那一处订阅的那一手（没订东西时是个空函数）—— `runDocument` 的 `finally` 里调它。
 */
async function closeGateForTrip(
  app: DocumentDeps,
  request: DocumentRequest,
  kind: HandoffKind,
  onClosed: () => void,
): Promise<() => void> {
  // 没有活物就没有闸可关（这一趟马上会因为没有活物而失败）：不当成错误，也不造一个闸出来
  const session = await liveSessionOf(app, request.sessionId);
  if (session === undefined) return () => undefined;
  /** 关闸的调用只在这一处（交接这一路上唯一一处 `pauseInboxOutput()` 就是它内部那一下） */
  const close = (): void => {
    if (closeOutputGate(session)) onClosed();
  };
  if (request.mode !== "self") {
    if (kind === "swap") close();
    return () => undefined;
  }
  return session.agent.on("outer-loop-start", ({ entries }) => {
    if (!entries.some((entry) => isHandoffEntry(entry))) return;
    close();
  });
}

/**
 * 关输出闸：这一段从此刻起不再按旧记忆取新活。交回「这一趟真把它关上了没有」。
 *
 * 本来就关着（用户自己按了暂停 —— `self` 那一档起趟之前就判过，`summary` 那一档不判）就不是这一趟
 * 关的：交回 `false`，收口不替用户把它打开 —— 那是他的决定，与交接无关。
 *
 * 只被 {@link closeGateForTrip} 调（「一个关闸者」）。
 */
function closeOutputGate(session: Session): boolean {
  if (session.agent.isInboxOutputPaused) return false;
  session.agent.pauseInboxOutput();
  return session.agent.isInboxOutputPaused;
}

/**
 * 把闸开回来：这一段接着取新活。只有「这一趟关过」且收场是成或失败时才调，**不看此刻还在不在交接态**
 *（取消会先把交接态摘掉）；被用户中断那一趟不调它，闸停在关着那一边（账 4.11，判据在 `runDocument`
 * 的 `finally` 里）。
 *
 * 活物不在就什么都不做：用户在这一趟里删了会话、或者那一段被拆了，没有闸可开。
 */
async function openOutputGate(app: DocumentDeps, sessionId: string): Promise<void> {
  const session = await liveSessionOf(app, sessionId);
  session?.agent.resumeInboxOutput();
}

/**
 * 「这一段此刻在不在交接」那一片（`_handoff`）：开局一条 `true`、收口一条 `false`。
 *
 * 走 `Session.emitUpdate`（会话自己发的那条路，与撤回那一片同一个口），由 `session.update` 那条流
 * 原样带出去 —— ACP 那一侧照转，不另造一张映射表。
 * 没有活物就没有订阅可发：开局那一刻不会有（`assertStartable` 要求有活物），收口那一刻可能有
 * （这一趟里会话被删了），那时也确实没人听。
 */
async function emitHandoff(
  app: DocumentDeps,
  sessionId: string,
  handingOff: boolean,
): Promise<void> {
  const session = await liveSessionOf(app, sessionId);
  session?.emitUpdate({ sessionUpdate: "_handoff", handingOff });
}

/** 这一段此刻的活物；没有（或者装不起来）就是 `undefined` —— 收口那两件事都不许抛 */
async function liveSessionOf(app: DocumentDeps, sessionId: string): Promise<Session | undefined> {
  const live = app.sessions.get(sessionId);
  if (live === undefined) return undefined;
  return live.catch(() => undefined);
}

/** 取消那一条的尾巴：取消本身不带原因，只有「文档删掉了没有」这件事值得提一句 */
/**
 * 取消那一趟带出来的原因；除了「就是取消本身」之外都有：那句 `Handoff cancelled` 是取消的记号，
 * 不是给用户读的原因（旧版 `cancelledTail` 同一道判据，只是那里直接拼了个括号）。
 */
function cancelledReason(cause: unknown): string | undefined {
  const rest = describe(cause);
  return rest === "Handoff cancelled" ? undefined : rest;
}

/**
 * 取消这一趟：中止它的取消口，并把这一段从交接态里摘出来。
 * 不在交接态时什么都不做（交回 `false`）—— 一次无处可去的取消不该把一段没在交接的会话按住。
 *
 * 「已取消」那一条通知不在这里发：它由那一趟自己的收尾发（`runDocument` 的 catch），两处各发一条
 * 同一件事就有两个出口。
 */
export function cancelDocument(app: DocumentDeps, sessionId: string): boolean {
  return app.sessions.cancelHandoff(sessionId);
}
