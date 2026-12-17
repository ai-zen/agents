/**
 * 撞软线那一刻问一句「用哪种方式交接」：出那张三选一的表，等一个答复，按答复开跑。
 *
 * 旧版这一整条在 `reference/agents/packages/host/src/modules/handoff/service.ts:556-631`：
 * `automaticMode` 判三道（自动交接开着就不问、这一段答过「不交接」就不再问、否则出表），
 * `askHandoffMode` 出表并等答复。本仓搬到这一处的只有被自动交接那一拍用得上的那一条路
 * （`plugins/handoff/Auto.ts` 的 `onIdle`）：手动 `handoff.start` 由客户端点名 `mode`，不问。
 *
 * 五条口径照旧版：
 *
 * 1. **一个判据**：自动交接开关。关着就问一次（这一次正是因为它关着才走到这里），开着就不问 ——
 *    开关那一格由 `plugins/handoff/cells.ts` 认领，判据在调用处（`Auto.ts`）。
 * 2. **一段会话同时只挂一张表、只开一趟交接**：撞线是可能连着来的（用户还没答，第二次 `onIdle` 就来了）。
 *    表那一侧由登记表保证「屏幕上只有一张」（`form/registry.ts` 文件头第 2 条），这里那一格 {@link asking}
 *    保证「只问一次、只跑一趟」—— 后来的人等的是同一趟，也就是同一份答复。
 * 3. **同一段只问一次是一次进程内的记忆**：答「不交接」之后这一段不再问第二次（`ACCEPTANCE.md` 4.5）。
 *    答案不落库 —— 旧版同一句（`service.ts:563`：「答案不持久化，重启之后还会问一次」），因为它记的
 *    是本进程里「这一段已经表过态」，而会话行上那一格（`autoHandoff`）本来就已经是关着的。
 * 4. **`cancel` 与 `decline` 都算「不交接」**：三态里不是 `accept` 的一律折成 `no`（旧版
 *    `service.ts:38-42` 的 `handoffModeOf`）。`undefined`（那一段没了、或者表被 `forget` 掉）
 *    是另一件事：这一趟不迁移，也不记成「这一段不再问」。
 * 5. **没有交互通道照样问**（`prd/12-nongoals.md` 末节那条待定的口径照存量走）：判据里没有「有没有
 *    人连着」这一格 —— 客户端断开再连回来照样看得到那张表（`form.list`）。
 *
 * ## 这一格状态放在哪
 *
 * 交接这一域在本仓没有实例对象（`plugins/handoff/procedures.ts` 是「根 + 自由函数」，一趟交接现造一个 SDK
 * 侧的实例）。而这里要记的两格是**按会话、跨唤醒活到进程结束**的：
 *
 * - `asking`：此刻挂着的那一趟（出表、等一份答复、按答复开跑）—— 后来的人等的是同一份答复
 *   （旧版 `service.ts:588-628`）；
 * - `declined`：这一段答过「不交接」，不再问（旧版 `service.ts:198` 的 `declined`）。
 *
 * 于是按根实例记在 {@link books} 里：键是根，值是这两格。放进 `Sessions` 会多一个不属于会话域的事实
 * （会话域只管行、活物、排队、两本消息账），放模块级一个 `Set` 则会让同一进程里装配两次的两个根互相
 * 串味。根没了这两格跟着走，这正是要的 —— 它们本来就是内存事实。
 *
 * 这里会出什么错：把 `declined` 落进会话行。旧版与 PRD 都写着「答案不持久化」，落库之后「重启之后再问
 * 一次」这条行为就没了，而它是有意留着的：用户当时拒的是那一次撞线，不是这一段从此不许问。
 */
import type { App } from "../../app/App.js";
import type { FormAnswer, FormSchema } from "../../form/types.js";
import { startDocument, type HandoffMode } from "./Document.js";

/**
 * 这一句问出来的答复，折成宿主看得懂的四种：`self` / `summary` / `no` / `undefined`（没人答它了）。
 * 怎么处置是调用方的事（旧版同一句）：阈值那条路上「不交接」要记成这一段不再问，手动那条路上只是
 * 这一次不交 —— 本仓只有前一条路，处置在 {@link askThenHandoff}。
 */
export type HandoffChoice = HandoffMode | "no" | undefined;

/** 这一处要的那几格：出表的登记表、推片的会话域、写一句文案的翻译口，以及起一趟交接那三格 */
export type AskDeps = Pick<App, "forms" | "sessions" | "notices" | "store" | "definitions" | "paths" | "log" | "clock" | "ids" | "translator">;

/** 问的是哪一段：`askThenHandoff` 起交接时只认会话 id，阈值与定义那一侧另有自己的目标格 */
export interface AskTarget {
  readonly sessionId: string;
}

/** 按根记的那两格（见文件头「这一格状态放在哪」） */
interface AskBook {
  /**
   * 此刻挂着的那一趟：出那张三选一的表、等一份答复、按答复开跑（自交接 / 独立交接 / 不交接）。
   *
   * 一格管整趟，不管只「那一问」：「后来的人等的是同一份答复」与「只开一趟交接」是同一件事 ——
   * 撞软线连着来两次时两趟 `onIdle` 都走到这里，只挡前一半的话答复一到两处都会去起交接，第二趟落在
   * `handoff-in-progress` 上，用户看到的是一次没头没脑的失败通知。
   */
  readonly asking: Map<string, Promise<void>>;
  readonly declined: Set<string>;
}

const books = new WeakMap<object, AskBook>();

/**
 * 按身份取那一本账。收的是**根实例本身**（不是它哪几格的拷贝）：拿 `Pick<App, ...>` 那几格当键，
 * 两次调用拿到的就是两个不同的对象字面量，两本账。参数形态收成 `object` 是因为读它的人手里握着的是
 * 根的不同切片（`Sessions` 手里是 `SessionsDeps`，`Auto.ts` 手里是 `AutoHandoffDeps`），而这三处说的
 * 是同一台宿主。
 */
function bookOf(app: object): AskBook {
  const existing = books.get(app);
  if (existing !== undefined) return existing;
  const book: AskBook = { asking: new Map(), declined: new Set() };
  books.set(app, book);
  return book;
}

/** 这一段答过「不交接」没有（答过之后这一段不再问第二次） */
export function hasDeclinedHandoff(app: object, sessionId: string): boolean {
  return bookOf(app).declined.has(sessionId);
}

/**
 * 撞软线、自动交接关着的那一整条：问一次，按答复开跑或者记成这一段不再问。
 *
 * 三档各自的后果：
 * - 答「自交接」/「独立交接」→ 按选的那一档起一趟换手（`kind: "swap"`，与自动那一档同一个程度：
 *   「交接」在这个仓里就是换手，只写文档那一档要调用方自己点名 `kind`）；
 * - 答「不交接」（含 `decline` 与关掉那张表）→ 记成这一段不再问（`ACCEPTANCE.md` 4.5）；
 * - 没人答（那一段没了）→ 什么都不做，也不记成「不再问」。
 *
 * 这一趟起不来（那一段在这期间被关掉、队列里又压了话、输出闸关着）按失败处理：报一条失败通知，
 * 不换成另一种执行者 —— 换一个接着写会把一次失败的交接显示成成功（旧版 `service.ts` 与
 * `ACCEPTANCE.md` 4.2 同一句）。
 *
 * 已经有这一趟在（这一段的表还挂着、或者答复刚到手里、交接还没起完）就等那一趟：见 `asking` 那段话。
 */
export function askThenHandoff(app: AskDeps, target: AskTarget): Promise<void> {
  const { sessionId } = target;
  const book = bookOf(app);
  if (hasDeclinedHandoff(app, sessionId)) return Promise.resolve();

  const asking = book.asking.get(sessionId);
  if (asking !== undefined) return asking;

  const trip = askOnce(app, sessionId).finally(() => {
    // 摘之前认一次身份：这一格可能已经被 `forgetHandoffAsk` 清掉、又被下一趟填上
    if (book.asking.get(sessionId) === trip) book.asking.delete(sessionId);
  });
  book.asking.set(sessionId, trip);
  return trip;
}

/** 问一次并按答复处置：`askThenHandoff` 去重之后真正跑的那一段 */
async function askOnce(app: AskDeps, sessionId: string): Promise<void> {
  const choice = await ask(app, sessionId);
  if (choice === undefined) return;
  if (choice === "no") {
    noteDeclined(app, sessionId);
    return;
  }
  await startDocument(app, { sessionId, mode: choice, kind: "swap" });
}

/**
 * 出那张三选一的表，等一个答复。一趟只问一次，所以这里不去重：「这一段上只挂一张表」由登记表保证
 * （`form/registry.ts` 文件头第 2 条），「后来的人等的还是这一份答复」由 {@link askThenHandoff} 那一格
 * 保证 —— 它把整趟（出表、等答复、按答复开跑）记成同一格。
 *
 * 表是 `blocking: false`：「表单挂着时不挡发送」—— 要不要因为一张没答的表单把发送按住是客户端的事，
 * 它手上就有那张表，而宿主只知道有这么一张（`blocking` 仍进载荷）。`buttons: []`：一格枚举里回车就是
 * 同意、Esc 就是关掉，面板上不画任何按钮（旧版 `service.ts:614-616`）。
 */
function ask(app: AskDeps, sessionId: string): Promise<HandoffChoice> {
  // 这一问的两句话按这一段会话所属那个项目的语言说（`TRD.md` §18.3）
  const t = app.translator.at({ workspaceId: app.sessions.row(sessionId)?.workspaceId });
  return app.forms
    .askAwaitable({
      sessionId,
      message: t("用哪种方式交接？"),
      requestedSchema: handoffModeSchema(app, sessionId),
      blocking: false,
      buttons: [],
    })
    .answer.then(choiceOf);
}

/**
 * 这一段答过「不交接」：记下这一次表态，这一段不再问第二次（`ACCEPTANCE.md` 4.5）。
 *
 * 只记内存那一格：走到这一问的前提就是会话行上的自动交接开关关着（`Auto.ts` 的 `onIdle` 第 ⑤ 步判的
 * 就是它），在那里再写一遍 `autoHandoff: false` 是一个空写 —— 值本来就是那个。
 */
export function noteDeclined(app: object, sessionId: string): void {
  bookOf(app).declined.add(sessionId);
}

/**
 * 这一段没了：把交接这一侧按会话记的那两格一起忘掉。
 *
 * 两格都是「按会话 id 记住这件事」的内存格（`declined` 是「答过不交接、这一段不再问」，`asking` 是此刻
 * 挂着的那一趟），会话行被删掉时它们不会跟着消失 —— 留着只会一直长大，而同一段 id 万一再出现，它会
 * 带着上一段的答案接着不说话：一撞线就不问，而那段其实从没被问过（旧版 `service.ts:633-646` 同一段话）。
 * 表本身由 `Forms.forget` 收（还等在那里的那一句解出 `undefined`）。
 */
export function forgetHandoffAsk(app: object, sessionId: string): void {
  const book = bookOf(app);
  book.declined.delete(sessionId);
  book.asking.delete(sessionId);
}

/** 交接那张表：一格单选枚举，候选顺序即展示顺序（旧版 `service.ts:588-617` 逐字照抄） */
function handoffModeSchema(app: AskDeps, sessionId: string): FormSchema {
  const t = app.translator.at({ workspaceId: app.sessions.row(sessionId)?.workspaceId });
  return {
    type: "object",
    properties: {
      mode: {
        type: "string",
        title: t("用哪种方式交接？"),
        enum: ["self", "summary", "no"],
        enumNames: [
          t("自交接：在这段会话里接着写交接文档"),
          t("独立交接：另起一次调用写交接文档"),
          t("不交接：保持现状"),
        ],
      },
    },
    required: ["mode"],
  };
}

/**
 * 答复折成宿主看得懂的那四种。不是 `accept` 的一律是 `no`（`decline` 与 `cancel` 都算），
 * `content.mode` 照它自己那张表读：候选只有那三个值，登记表已经在 `answer` 那一处校验过了。
 */
function choiceOf(answer: FormAnswer | undefined): HandoffChoice {
  if (answer === undefined) return undefined;
  if (answer.action !== "accept") return "no";
  return answer.content?.mode as HandoffMode;
}
