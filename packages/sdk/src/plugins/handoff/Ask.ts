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
 * 2. **一段会话同时只挂一张**：撞线是可能连着来的。表那一侧由登记表保证（`form/registry.ts` 的
 *   「一段一张」），而「两次 `onIdle` 都等到同一个答复、只开一趟交接」由这里的 {@link asking} 保证
 *   —— 两处各管一半：表是「屏幕上只有一张」，这里是「只跑一趟」。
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
 * - `asking`：此刻挂着的那一趟问（后来的人等同一份答复，旧版 `service.ts:588-628`）；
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
import { HANDOFF_EXT_KEY } from "./cells.js";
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

/** 按根记的三格（见文件头「这一格状态放在哪」） */
interface AskBook {
  /** 此刻挂着的那一问：后来的人等的是同一份答复（旧版 `service.ts:588-628` 的 `asking`） */
  readonly asking: Map<string, Promise<HandoffChoice>>;
  /**
   * 这一整条「问 → 按答复开跑」：同一段上撞两次线时，两趟 `onIdle` 都走到这里，后来的人等的是同一趟。
   *
   * 为什么不能只去重「那一问」（`asking`）：两趟都等在同一个答复上，答复一到两处都会去起交接，第二趟
   * 落在 `handoff-in-progress` 上，用户看到的是一次没头没脑的失败通知。去重放在这一层，是因为
   * 「问」与「问完之后干什么」是同一件事的两半，只挡前一半等于没挡。
   */
  readonly running: Map<string, Promise<void>>;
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
  const book: AskBook = { asking: new Map(), running: new Map(), declined: new Set() };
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
 * - 答「不交接」（含 `decline` 与关掉那张表）→ 记成这一段不再问，并照旧版把自动交接开关写成关
 *   （`ACCEPTANCE.md` 4.5「把选择记成这一段的处理策略」）—— 它本来就是关着的，写这一笔是为了在行上
 *   留下「这一段被问过、用户选了不交接」的那一格事实，而真正挡住第二次提问的是内存里那一格；
 * - 没人答（那一段没了）→ 什么都不做，也不记成「不再问」。
 *
 * 这一趟起不来（那一段在这期间被关掉、队列里又压了话、输出闸关着）按失败处理：报一条失败通知，
 * 不换成另一种执行者 —— 换一个接着写会把一次失败的交接显示成成功（旧版 `service.ts` 与
 * `ACCEPTANCE.md` 4.2 同一句）。
 *
 * 已经有这一条在跑（这一段的表还挂着、或者答复刚到手交接还没起）时就等那一条：见 `running` 那段话。
 */
export function askThenHandoff(app: AskDeps, target: AskTarget): Promise<void> {
  const { sessionId } = target;
  const book = bookOf(app);
  if (hasDeclinedHandoff(app, sessionId)) return Promise.resolve();

  const running = book.running.get(sessionId);
  if (running !== undefined) return running;

  const trip = askOnce(app, book, sessionId).finally(() => {
    // 摘之前认一次身份：这一格可能已经被 `forgetHandoffAsk` 清掉、又被下一趟填上
    if (book.running.get(sessionId) === trip) book.running.delete(sessionId);
  });
  book.running.set(sessionId, trip);
  return trip;
}

/** 问一次并按答复处置：`askThenHandoff` 去重之后真正跑的那一段 */
async function askOnce(app: AskDeps, book: AskBook, sessionId: string): Promise<void> {
  const choice = await ask(app, book, sessionId);
  if (choice === undefined) return;
  if (choice === "no") {
    noteDeclined(app, sessionId);
    return;
  }
  await startDocument(app, { sessionId, mode: choice, kind: "swap" });
}

/**
 * 出那张三选一的表，等一个答复。一段会话上同时只挂一张表由登记表保证（`form/registry.ts`），
 * 这里那一格 `asking` 管的是「后来的人等同一份答复」，不再往同一张表上挂第二个等待者。
 *
 * 表是 `blocking: false`：「表单挂着时不挡发送」—— 要不要因为一张没答的表单把发送按住是客户端的事，
 * 它手上就有那张表，而宿主只知道有这么一张（`blocking` 仍进载荷）。`buttons: []`：一格枚举里回车就是
 * 同意、Esc 就是关掉，面板上不画任何按钮（旧版 `service.ts:614-616`）。
 */
function ask(app: AskDeps, book: AskBook, sessionId: string): Promise<HandoffChoice> {
  const asked = book.asking.get(sessionId);
  if (asked !== undefined) return asked;

  const answer = app.forms
    .askAwaitable({
      sessionId,
      message: app.translator.t("用哪种方式交接？"),
      requestedSchema: handoffModeSchema(app),
      blocking: false,
      buttons: [],
    })
    .answer.then(choiceOf);

  book.asking.set(sessionId, answer);
  // 答复到手就摘掉这一格 —— 拿到 `undefined`（那一段没了、或表被 `forget` 掉）也算答复，抛错也摘：
  // 留着它，这一段从此永远在等一个已经结束的答复，下一张表单再也问不出去（旧版同一处）。
  void answer.finally(() => {
    if (book.asking.get(sessionId) === answer) book.asking.delete(sessionId);
  });
  return answer;
}

/**
 * 这一段答过「不交接」：记下这一次表态（不再问第二次），并把自动交接开关写成关。
 *
 * 行已经没了就只记内存那一格（`patch` 认不出行会抛）：一段正在被删的会话没有「处理策略」可写。
 */
export function noteDeclined(app: AskDeps, sessionId: string): void {
  bookOf(app).declined.add(sessionId);
  if (app.sessions.row(sessionId) === undefined) return;
  app.sessions.patch(sessionId, { ext: { key: HANDOFF_EXT_KEY, changes: { autoHandoff: false } } });
}

/**
 * 这一段没了：把交接这一侧按会话记的三格一起忘掉。
 *
 * 三格都是「按会话 id 记住这件事」的内存格（`declined` 是「答过不交接、这一段不再问」，`asking` 是此刻
 * 挂着的那一问，`running` 是这一整趟），会话行被删掉时它们不会跟着消失 —— 留着只会一直长大，而同一段
 * id 万一再出现，它会带着上一段的答案接着不说话：一撞线就不问，而那段其实从没被问过（旧版
 * `service.ts:633-646` 同一段话）。表本身由 `Forms.forget` 收（还等在那里的那一句解出 `undefined`）。
 */
export function forgetHandoffAsk(app: object, sessionId: string): void {
  const book = bookOf(app);
  book.declined.delete(sessionId);
  book.asking.delete(sessionId);
  book.running.delete(sessionId);
}

/** 交接那张表：一格单选枚举，候选顺序即展示顺序（旧版 `service.ts:588-617` 逐字照抄） */
function handoffModeSchema(app: AskDeps): FormSchema {
  const t = app.translator.t;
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
