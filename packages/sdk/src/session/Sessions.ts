import { AgentError, AgentNS, Message } from "@ai-zen/agents-core";
import type { Model, Tool, ToolDeclaration } from "@ai-zen/agents-core";

import type { App } from "../app/App.js";
import type { RowCells, RowCreationFacts } from "../app/Rows.js";
import { assetTransportHooks } from "../asset/transport.js";
import { DENY_ALL } from "../definition/Permissions.js";
import { emitFact } from "../app/events.js";
import { hoistsSystemMessages } from "../models/EndpointModel.js";
import {
  paramsOf,
  resolveModel,
  selectableLevelsOf,
  type ModelRequest,
  type ResolvedModel,
} from "../models/resolveModel.js";
import { describe, textOf } from "../app/document.js";
import { HostError } from "../link/hostError.js";
import type { Assembly, AssemblyRequest, Rejection } from "../workspace/Assembly.js";
import type { MessageRow } from "../store/Store.js";
import { lastAssistantAnswer, lastAssistantExcerpt } from "./excerpt.js";
import { memoryMessage } from "./memory.js";
import { promptMessages } from "./prompt.js";
import type {
  PeerSessionCreated,
  PeerSessionPosted,
  PeerSessionSendRejectReason,
  PeerSessionStatus,
  PeerSessionWoken,
} from "./peers/names.js";
import type { SessionNameSource, SessionRow } from "./records.js";
import { Session } from "./Session.js";
import { autoTitle, type TitleDeps } from "./title.js";
import { diffTools, toolsChangedMessage, toolsRecordOf, type SessionTools } from "./tools.js";
import { blocksOf } from "./updates.js";

/**
 * 会话那一对表：行永远在，活物有 agent 才有。
 *
 * 这里会出什么错：建行之前不解析模型，行上会留下一个指不到任何模型的 `modelId`，这一段会话
 * 此后既唤不醒也看不出为什么 —— 半成品行比一次失败更难查。
 */
export type SessionsDeps = Pick<
  App,
  | "store"
  | "clock"
  | "ids"
  | "log"
  | "fetch"
  | "workspaces"
  | "config"
  | "settings"
  | "definitions"
  | "assets"
  | "notices"
  | "forms"
  | "pipelines"
  | "rows"
  | "events"
  | "paths"
>;

/**
 * 重装那一刻要关回去的两道闸：`restart()` 读旧执行体、交给 `wake()`，由 `bootstrap()` 在起跑**之前**
 * 关上。
 *
 * 它不是「这一段的两道闸」—— 那一份状态一直长在执行体的队列上（`Agent.isInboxInputPaused` /
 * `isInboxOutputPaused` 是现读），换一个执行体就换了一份。这一份是一次性的：说「这一段造出来
 * 之后、起跑之前先把哪几道关上」，用完即弃。
 *
 * 为什么非得赶在起跑之前：`bootstrap` 的最后一步是 `start()`，而外循环起步之后的第一拍就取走了
 * 第一批（`for await` 那一次 `next()` 背后就是 `takeAll()`）。把闸留到 `start()` 之后再关，排队着的
 * 那几条已经在跑了 —— 一段「用户按了暂停」的会话在重装之后自己跑起来，等于替他撤销了那个决定。
 * 闸本来开着的时候没有这一层：那时取走正是用户要的。
 */
export interface SessionGates {
  readonly inputPaused: boolean;
  readonly outputPaused: boolean;
}

/**
 * 一次唤醒的两个可选：重装那一条路（`restart()`）用得上，平唤醒一样都不给。
 *
 * - `gates`：「造好之后、起跑之前先把哪几道闸关上」（见 `SessionGates`）；
 * - `queue`：排队区由谁交出来 ——
 *   `"ledger"`（缺省）是照库里的账（`Session.restore()`：先装历史，再交库里那几行）；
 *   `"caller"` 是调用方自己按手里那一份交（`Session.restoreQueued()`）。重装那条路用后一种：
 *   它手里就有那一份（拆之前那一刻还没被取走的那几条），不必再从库里读一遍
 *   （按 id 清账与末尾那一判，两条路走的是同一份 `Session.restoreQueued`）。
 */
export interface WakeOptions {
  readonly gates?: SessionGates;
  readonly queue?: "ledger" | "caller";
}

/**
 * 一行的一次变化：哪一段，以及它变成了什么。
 *
 * `row` 是 `null` 的那个取值只说一件事：这一行没了（`session.delete`）。三个取值面
 * （新来 / 变了 / 没了）用同一个形状说，是因为听众只有一个动作 —— 按 `sessionId` 把手里那一行
 * 整份换掉，或者把它摘掉；分成两种载荷，同一个听众就要写两条分支，而这两条分支里除了一行以外
 * 别的都是同一件事。
 *
 * 这一份不落库、不出网：`session.watch` 那条流拿到它之后自己折成线上的片（`session/watch.ts`）。
 *
 * `row` 是**叫这一声那一刻**的那一行，不是读它那一刻的：`session.watch` 因此只取 `sessionId`、
 * 到发片之前自己现读一次（那一段可能在这一声与那一拍之间又变了，也可能已经没了）—— 现读那一次
 * 才是客户端该看见的那一份。留着这一格是给「拿到就能用、不需要最新」的听众（例如记一条日志、
 * 或者只要知道「这一段的名字现在是什么」），别把它当成权威份。
 */
export interface RowChange {
  readonly sessionId: string;
  readonly row: SessionRow | null;
}

/**
 * 一次改写要动的那几格。只收用户能改的：项目与助手创建即定，改它们等于新开一段。
 * `nameSource` 与 `name` 同进同出：改完名字之后自动起名不该再碰这一段。
 *
 * `handoff` 是交接那一模块认领的那三格（`ext.handoff`）：开关与两条阈值线都是用户能改的，改完下一次
 * 越线就按新的（判线那一侧每次现读，见 `handoff/thresholds.ts`）。只写到这里给了的格，没给的
 * 保持现在的值 —— 两条线里 `null` 是有意义的取值（跟随定义），所以「没给」与「给 `null`」在这一格
 * 上必须分得开，`null` 因此要一路写到那一格上，不能被当成「没给」。
 */
export interface SessionPatch {
  readonly name?: string;
  readonly nameSource?: SessionNameSource;
  readonly pinned?: boolean;
  readonly modelId?: string;
  readonly thinkingLevel?: string | null;
  /**
   * 写行上**模块认领的那几格**：`key` 是 `ext` 里那一袋的名字、`changes` 是那一袋里要改的格。
   *
   * 核心不知道任何一袋叫什么（`§9` 末句）：袋名由调用方给（今天调它的两处都在模块里），哪一袋归谁
   * 认领由 `app.rows.claim` 那一口定。这一格从前叫 `handoff`、形状写死在核心，于是「袋子叫什么」
   * 这件事被抄进了会话域 —— 与「不装那个模块就没有那几格」是同一条规矩的两半。
   */
  readonly ext?: {
    readonly key: string;
    readonly changes: Readonly<Record<string, unknown>>;
  };
}

/**
 * 把「那一袋里要改的几格」叠上去，交回新的一袋。
 *
 * 袋里的**现有取值**问认领表（`app/Rows.ts`）：认领方的 `fold` 按行折出来的就是完整那一份（缺省也在
 * 里面），所以写下去的永远是一整袋，与它过线时折出来的那一份逐格同形。
 *
 * 找不着认领方就是装配错了：这一袋没有主人，写进去的格没有谁抬得上线 —— 报出来，不悄悄写一半。
 * 这一段算式不借认领方那一侧的实现：核心不 import 模块（`§9` 末句），而 `SessionPatch` 上那三格是
 * 用户能改的行格，写口只能在这一处。
 */
function extBagWith(
  claims: readonly RowCells[],
  row: { readonly ext: Record<string, unknown> },
  bag: string,
  cells: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const claim = claims.find((one) => one.key === bag);
  if (claim === undefined) {
    throw new Error(`行扩展格「${bag}」没有认领方：这一袋没有主人，写进去的格抬不到线上`);
  }
  return { ...row.ext, [bag]: { ...claim.fold(row), ...cells } };
}

/**
 * 新行那一刻的扩展格：**每一个认领了的袋**都写一整袋出厂值，再叠上 `seed` 里给的那几格。
 *
 * 缺省由认领方给（`RowCells.defaults`），不由这里按袋名分派：某一格的出厂值取决于建行时的那几个事实
 * （今天只有血缘），而那些事实只有这一处手里有 —— 所以这里把事实递过去，算式留在认领方那一侧
 * （`§9` 末句：核心不知道任何一袋里每一格是什么意思）。
 *
 * 没认领的袋一个字都不写（§4.2：不装哪个模块，行上就没有它那几格）—— 所以这个函数不报错，
 * 「这台宿主没装那一颗」在这里是一件正常的事。
 */
function seededExt(
  claims: readonly RowCells[],
  created: RowCreationFacts,
  seed: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
): Record<string, unknown> {
  const ext: Record<string, unknown> = {};
  for (const claim of claims) {
    const fromClaim = claim.defaults?.(created) ?? claim.fold({ ext: {} });
    ext[claim.key] = { ...fromClaim, ...(seed[claim.key] ?? {}) };
  }
  return ext;
}

/**
 * 撤回交回的那一份：被撤那条的正文（原样，图也在内），与一起没掉的条数。
 * 两个数各自有用：正文拿去回填输入框，条数拿去把那几行从界面上抹掉。
 *
 * 正文是内核那一格原样（`AgentNS.MessageContent`：一句话，或者一组段），不过 `onlineBlocks` 也不
 * 过 `blocksOf`：旧版把这一格原样交回去（`reference/agents/packages/host/src/modules/api/session.ts:284`
 * 的 `z.custom<AgentNS.MessageContent>()`），客户端拿到的就是当初发出去的那一份。过一次手就会
 * 改变形状（出网形状的段消失、字符串变成块数组），而回填输入框要的恰恰是原样。
 */
export interface Rewound {
  readonly content: AgentNS.MessageContent;
  readonly removed: number;
}

/**
 * 删掉一段会话会没掉的东西，以及真删掉时各自去了几条。
 * 计的是账上那几行（`session.history` 与列表读的也是这一份）：客户端先拿 `cost` 给人看，
 * 删完拿 `delete` 的数字把那几行抹掉，两处读同一份才不会对不上。
 */
export interface SessionCost {
  readonly messages: number;
  /** 这一段的消息引用到的素材数（去重）；同一张图用了两次算一份 */
  readonly assets: number;
}

export interface DeletedSession {
  readonly messages: number;
  /** 跟着一起删掉的素材份数（引用归零才删）：旧版这一格就叫 `assets`（`session.ts:301`） */
  readonly assets: number;
  readonly inbox: number;
  readonly sessions: number;
}

/**
 * 这几条消息引用到的素材 id（去重）。`cost` 数的、删会话时扫的是同一份判据。
 * 只看正文：图片块是历史里唯一的素材引用处，附件与工具结果都落在这一格上。
 * 正文那一格是 `MessageContent | undefined`（一句话 / 段数组 / 还没有正文），先收窄成本机块再数。
 */
function assetIdsIn(messages: readonly { content?: AgentNS.MessageContent }[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    for (const block of blocksOf(message.content)) {
      if (block.type === "image") ids.add(block.assetId);
    }
  }
  return ids;
}

export class Sessions {
  private readonly live = new Map<string, Promise<Session>>();

  /**
   * 已经投给创建者的那几条回答：键是回答自己的消息 id。
   *
   * 为什么是 id、不是正文：两次回答内容相同时正文一模一样，按正文判会把第二句吞掉。
   *
   * 为什么只有 id（而不是「会话 → 最近一条」）：要答的那一问就是「**这一条**回答报过没有」，
   * 而回答的身份是它自己的 id —— 一张只装 id 的表就是那一问本身，没有第二种读法。按会话记
   * 「最近一条」的话，子会话被 `rewind()` 撤到更早之后，再回到 `idle` 时 `lastAssistantAnswer`
   * 读到的是上一条已经报过的回答，而那一格记着的是被撤掉的那一条，同一句话会再投一遍。
   *
   * 为什么不必在 `delete()` 里摘：键不是会话，是那一条回答的 id —— 它不会被重用、也不会被
   * 另一条顶掉，删掉那段会话留下的只是几串再也没人会比到的 id。代价是按「投过的回答数」长，
   * 不按会话数长（一条回答一条格式化 id）。放在 `Sessions` 上、不放 `Session` 上：活物会被
   * `forget`（销毁与删除会话都会），表跟着活物一起丢的话，同一段回答在活物被拆掉之后重建时
   * 会被再投一次。
   */
  private readonly reported = new Set<string>();

  /**
   * 这几段此刻在交接：键是会话 id，值是**这一趟的取消口**。
   *
   * 为什么这一格在会话域而不在交接模块里：它是「一段会话此刻是什么状态」的那一份账（会话域已经是
   * 「一段会话的账」的唯一入口：行、活物、排队、两本消息账都在这里），而读它的不止交接自己 ——
   * 自动交接要在这里让行（不挡就是「交接触发交接」的无限递归），`Session` 也要能答「我在交接」。
   * 交接模块只带一个实例自己的 `handingOff` 标记的话，一段会话上同时存在几个实例时它们互相看不见。
   *
   * 为什么值是取消口：取消只认「谁发起这一趟」手里的那个信号（旧版同一口径）。这一格是宿主侧唯一
   * 知道「这一趟的发起方是谁」的地方，于是 `handoff.cancel` 也从中止这一格里的那一个。
   *
   * 只在内存里：这一趟没了它也就没了，会话行上不占第四格。
   * 它只管「这一段此刻在交接」这一件事；「交接回合不落库」是另一格（见下面的 `swapping`）。
   */
  private readonly handing = new Map<string, AbortController>();

  /**
   * 这几段此刻在**换手**：交接期间它们的消息不落库（旧版 `swapping`，
   * `reference/agents/packages/host/src/modules/handoff/service.ts:474-481`）。
   *
   * 只有换手那一档进这一格 —— 那一份记忆马上要换成新的一份。不挡的话，交接回合（几 KB 的指令、
   * 工具调用、工具结果、回执）全落进库，接着记忆被换掉，库里就留下一批「原会话有、新记忆里没有」
   * 的孤儿行，而下一次装载照库里那一份装回来，那一段指令于是自己又跑一趟。
   * 只写文档那一档不进这一格：它那一回合是这段会话真实发生过的，与库里那几行一致。
   *
   * 问它的是两个写库口（`Session.push()` 里那次双写、`Session.attach()` 里 `message-finished`
   * 那一次 upsert）：两处都问同一格，才不会有一处漏判。
   */
  private readonly swapping = new Set<string>();

  /**
   * 行写完要叫一声的那几处：键是会话 id，值是这一段的活物挂上的听众（今天只有 `Session` 自己一条）。
   *
   * 为什么是「活物挂上来」而不是这里按 id 去查活物：`live` 那一格里是 promise，改行这一处是同步的
   * （`session.rename` / `session.pin` 那几条过程本身就是同步的），在这一处 await 一下会把「写完之后
   * 立刻发」变成「写完之后某一拍再发」—— 同一趟里的片于是可能排到写之前的状态上去。
   *
   * 听众跟着活物走：`forget()` 把它名下的那几张一起摘掉，此后改这一段的行不再有人在听。
   * 一段会话被关掉之后它那一条流也收尾了，行再变不发片是对的（那一条流没有谁还听着）。
   */
  private readonly rowWatchers = new Map<string, Set<(row: SessionRow) => void>>();

  /**
   * 不盯某一段的听众：每一次「行变了 / 行新来了 / 行没了」都收一份（{@link RowChange}）。
   *
   * 与 `rowWatchers` 只差一处：那张表按 id 分，这一张不分。列表页那种「看着整张表、没订任何一段」的
   * 客户端挂在这一张上（`session.watch` 那条流），于是它同时收得到「多了一行」与「少了一行」——
   * 按 id 的那张收不到这两件事：它挂在活物身上，新行还没有活物，删掉之后活物已经没了。
   *
   * 这一张不随活物走：挂上来的那条流在客户端断开时自己摘（`watchRows` 交回的那个函数），
   * `forget()` 不动它 —— 它根本不认 id，一段会话没了与这张表没有关系。
   */
  private readonly rowObservers = new Set<(change: RowChange) => void>();

  constructor(private readonly app: SessionsDeps) {}

  /** 这一段此刻在不在交接（自动交接据此让行，界面上的「正在交接」也读它） */
  isHandingOff(id: string): boolean {
    return this.handing.has(id);
  }

  /**
   * 这一段此刻在换手（交接期间它的消息不落库）。旧版同名方法
   * （`HandoffService.suppressesPersist`，`reference/.../modules/handoff/service.ts:527-529`）。
   * 只写文档那一档读这一格永远是 `false` —— 它那几行照常落库。
   */
  suppressesPersist(id: string): boolean {
    return this.swapping.has(id);
  }

  /**
   * 进交接态，交回这一趟的取消口。已经在交接的那一段拒掉：两趟交接同时动一段会话，谁写哪份文档、
   * 谁撤哪一段历史都说不清（旧版 `assertStartable` 的第三条判据，那一条报 `handoff_in_progress`）。
   *
   * `suppressPersist` 是换手那一档的标志：置上之后这一段的消息不落库（见 `swapping`）。它与交接态
   * **同一刻**置上、同一刻摘掉，中间不留一个「在交接、却还照落库」的窗口。
   *
   * 同步、没有 `await`：判据与置态之间不能有窗口 —— 隔着一次 `await`，两个调用方都会判过。
   */
  beginHandoff(id: string, options?: { readonly suppressPersist?: boolean }): AbortSignal {
    if (this.handing.has(id)) {
      throw new HostError(
        "busy",
        "handoff-in-progress",
        `会话「${id}」正在交接：等这一趟交接完再来一次`,
        { entity: "session", sessionId: id, reason: "handoff-in-progress" },
      );
    }
    const ticket = new AbortController();
    this.handing.set(id, ticket);
    if (options?.suppressPersist === true) this.swapping.add(id);
    // 「这一段正在交接」是列表页看得见的一格（视图上的 `handingOff`），而它不经过行写口：进交接态
    // 那一刻在这里叫一声
    this.noteRuntime(id);
    return ticket.signal;
  }

  /** 出交接态：这一趟收尾了（成、不成、被取消三条路都要走这里）。两格一起摘 */
  endHandoff(id: string): void {
    this.handing.delete(id);
    this.swapping.delete(id);
    this.noteRuntime(id);
  }

  /**
   * 中止这一趟并出交接态，交回「本来在不在交接」。
   * 不在交接态时什么都不做 —— 一次无处可去的取消不该把一段没在交接的会话按住（旧版 `cancel` 同一句）。
   */
  cancelHandoff(id: string): boolean {
    const ticket = this.handing.get(id);
    if (ticket === undefined) return false;
    // 先摘牌再中止：中止会同步叫醒那一趟，而它的收尾（`endHandoff`）不该与这一行抢同一格。
    // 「不落库」那一格跟着一起摘：这一趟已经中止，此后落下的消息属于仍然活着的那一份记忆
    this.handing.delete(id);
    this.swapping.delete(id);
    // 摘牌之后叫一声，`handingOff` 此刻已经是 false（与 `endHandoff` 同一处口径）；这一趟的收尾
    // （`endHandoff`）随后还会再叫一声，那一片说的是同一件事，不多出一格新事实
    this.noteRuntime(id);
    ticket.abort();
    return true;
  }

  /** 行永远在；id 认不出来时给 undefined */
  row(id: string): SessionRow | undefined {
    return this.app.store.sessions.get(id);
  }

  /** 置顶优先，再按最后一次动过的时刻倒序；不给 `workspaceId` 就是全仓 */
  list(workspaceId?: string): SessionRow[] {
    return workspaceId === undefined
      ? this.app.store.sessions.list()
      : this.app.store.sessions.listByWorkspace(workspaceId);
  }

  /** 活物可能不在 */
  get(id: string): Promise<Session> | undefined {
    return this.live.get(id);
  }

  /**
   * 等这一段登记在活物表里的那一个；装配失败时交回 `undefined`，就当它没有活物。
   *
   * 为什么每一处等活物的时候都要过这一道：活物表里那一格是 **promise**，装配失败（模型解析不出来、
   * 工作区打不开）时它 reject，而 `wake()` 那个 `catch` 只把这一条从表里摘掉（`forget`）—— 摘不掉
   * **已经有人握在手里的那一份**。与装配同一拍进来的调用方手里就是那一个 reject 的 promise，不接住，
   * 一次装配失败会把「删这一段」「换它的模型」「列这一张表」一起带走：删会话于是一行都没删就报出
   * 一个与「删」无关的失败（修复前就是这样）。
   * 旧版没有这一层：它的登记表里只有造好了的 Agent（`assemble` 成功之后才 `set`，
   * `reference/agents/packages/sdk/src/runtime/AgentRuntime.ts:673`），`kill()` 是不带 promise 的同步
   * 一句（`:607-618`：登记表里没有那一条就直接 return），装不起来的那一段根本不在表里；
   * 删这一段的 `modules/session/remove.ts:51` 因此只是一句同步调用。本仓把 promise 放进表里换来
   * 「同一段只装一次」，代价就是等它的每一处都自己接住这一下。旧版对「一段装不起来」的处置是
   * 逐段接住、只报那一句（`modules/agent/reload.ts:81-86` 交给 `onError`），不连累其余几段。
   *
   * `what` 说这一处拿它做哪件事 —— 日志里那句因此能读出「哪一件事没做成、因为装配没成」；不给就
   * 不记：读一眼的那几处（列视图、数素材）一次要走过整张表，在那里报一句，一张表就有几行同一个原因。
   * 这里会出什么错：把 `undefined` 当成「还没有活物」往下去叫醒它（`wake` 那一条路之外的地方不该
   * 复活会话）；或者接住了不记一句，客户端只看见「没删掉/没换成」而没有任何原因。
   */
  async liveIfAssembled(
    id: string,
    live: Promise<Session>,
    what?: string,
  ): Promise<Session | undefined> {
    try {
      return await live;
    } catch (cause) {
      if (what !== undefined) {
        this.app.log.warn(`Session "${id}" was not assembled, so ${what}: ${describe(cause)}`);
      }
      return undefined;
    }
  }

  /**
   * 把这一条从活物表里清掉：之后 `get` 拿不到，`wake` 会照着行与账重新造一个。
   * 走的路有三处：活物自己拆自己那一趟（`Session.kill`），以及「表里这一格已经不该在」的那两处 ——
   * 装配失败（`wake()` 那个 `catch`）与停机收尾时等不到活物（`settleOne`）。行与历史一律不动。
   *
   * 摘完叫一声（{@link noteRuntime}）：视图上的 `alive` 问的就是「活物表里还有没有它」
   * （`records.ts` 的 `sessionViewOf` 只有拿到活物才写 `alive: true`），所以在**摘之后**叫 —— 摘之前
   * 叫一声，发出去的还是「这一段在跑」，列表页要等下一次 `session.list` 才看见它没了。
   * 走 `stop` / `kill` 的两条路由 `Session.attach()` 里那一声兜住；装配失败与 `settleOne` 这两条
   * 不经过那两个事件，此前在列表页上那一段永远显示为活着。
   *
   * 这里会出什么错：顺手把行也删了，那一段的历史与队列账跟着成了查不到的孤儿；
   * 或者不删而只叫停，`get` 还会交回一个已经没有谁在跑它的活物。
   */
  forget(id: string): void {
    this.live.delete(id);
    // 这一段没有了活物：它那条流也收尾了，行再变不必再往一条没有谁听的流上发。
    // 全局那几位（`rowObservers`）不在这里摘：它们不看 id，行没了也是它们该听见的一件事
    this.rowWatchers.delete(id);
    // 摘掉之后才叫（见上面那一段）：此刻 `get` 已经拿不到这一条，看整张表的人读到的是「没在跑」
    this.noteRuntime(id);
  }

  /**
   * 挂一条「这一段的行改了」的听众，交回摘掉它的那一个函数。
   *
   * 只有 `Session` 在构造时挂一条（那一条把整行交给挂在它上面的流）。别处再挂一条，同一件事就有
   * 两个出口，而片的形状是流那一侧的事 —— 写入口从这里再看不见它发了几片。
   * 摘不摘由 `forget()` 兜底 —— 活物没了，它挂的听众也就不该再留着（`Sessions` 活过整台宿主，
   * 留着就是一段死会话的闭包一直占着这张表）。
   */
  onRowChanged(id: string, listener: (row: SessionRow) => void): () => void {
    let listeners = this.rowWatchers.get(id);
    if (listeners === undefined) {
      listeners = new Set();
      this.rowWatchers.set(id, listeners);
    }
    listeners.add(listener);
    return () => {
      const current = this.rowWatchers.get(id);
      if (current === undefined) return;
      current.delete(listener);
      if (current.size === 0) this.rowWatchers.delete(id);
    };
  }

  /**
   * 挂一条「哪一段的行变了」的听众：不盯某一段，整张表的变化都来一份，交回摘掉它的那个函数。
   *
   * 只有 `session.watch` 那条流挂它（`session/watch.ts`）：一条订阅一个听众，客户端断开就摘。
   * 别处再挂一条，同一件事就有两个出口 —— 而片的形状是流那一侧的事，写入口从这里再看不见它发了几片。
   */
  watchRows(listener: (change: RowChange) => void): () => void {
    this.rowObservers.add(listener);
    return () => {
      this.rowObservers.delete(listener);
    };
  }

  /**
   * 某一段的行变了 / 新来了 / 没了 —— **全仓只有这一处通报**：行的那三个写口
   * （{@link patch} 改写、{@link create} 新来、{@link delete} 没了）都从这里叫一声。
   *
   * 旧版这一件事在事件总线上（`session.changed { session }` / `session.removed { sessionId }`，
   * `reference/agents/packages/host/src/modules/events.ts:64-70`），谁都能听见；本仓把它收进会话域
   * 这一格，片归订阅流那一侧拼（`session/updates.ts` 的 `_session`、`session/watch.ts` 的
   * `changed` / `removed`）。
   *
   * 两类听众合在一处说：按 id 的那几条（`Session.attach()` 挂着它们，把整行交给这一段的那条
   * `session.update` 流）与不盯某一段的这几条（`watchRows`，交给 `session.watch` 那条流）。
   * 三个写口各叫各的、两处听众各挂各的，就会有第三条写路漏叫而没人发现。
   *
   * **`row: null`（这一行没了）只交给不盯某一段的那几条**：按 id 的那几张挂在活物身上，它们要说的是
   * 「这一段现在是这一行」，没有「没有行」这个说法；而且「行没了」那件事已经由这一段自己的流收尾
   * 那一片说过了（`updates.ts` 的 `endingFrame`，`session: null`）—— 同一件事在那条流上第二遍就多余。
   *
   * 推送里不抛：三个写口分别跑在过程调用（`session.rename` 那几条）与执行体的回调栈上（一轮开跑那
   * 一次 `touch()`）。一个听众坏掉不该把一次改名、一次建会话、一次删会话一起带崩 ——
   * 处置与 `Session.attach()` 里那几处订阅一样：记一句、接着叫下一个。
   */
  private announce(sessionId: string, row: SessionRow | null): void {
    if (row !== null) {
      for (const listener of this.rowWatchers.get(sessionId) ?? []) {
        try {
          listener(row);
        } catch (cause) {
          this.app.log.warn(
            `Cannot announce the row of session "${sessionId}" to one of its listeners: ${
              cause instanceof Error ? cause.message : String(cause)
            }`,
          );
        }
      }
    }
    this.announceToWatchers(sessionId, row, "the row");
  }

  /**
   * 这一段的**运行态**变了：它活着还是没了、在跑还是在等、压着几条、两道闸关着没有、在不在交接。
   *
   * 这六格（视图上的 `alive` / `state` / `queued` / `inputPaused` / `outputPaused` / `handingOff`）
   * 一个都不经过行写口 —— 它们由活物与交接态现算（`records.ts` 的 `sessionViewOf`），所以 `patch()`
   * 那一处永远不知道它们变了。看整张表的人要看见「这一段开始跑了」「这一段已经闲了」「这一段按了
   * 暂停」「这一段正在交接」，只能由变化的那一刻自己叫一声。
   *
   * **只叫给不盯某一段的那几位（`rowObservers`，也就是 `session.watch` 那条流），不叫给按 id 的那
   * 几张（`rowWatchers`）**：订了某一段的人已经在同一条流上收到了那件事本身 —— 状态是 `state_update`
   * 那一片、排队是 `_inbox`、两道闸是 `_paused`、交接是 `_handoff`、死活是收尾那一片（`updates.ts`）。
   * 再补一片 `_session` 就是同一件事的第二个出口，客户端要按两片的先后去猜哪一份更新。而看着整张
   * 表的人没有那几条流，它拿不到那几片，只能靠这一路。
   *
   * 只传 id、不传视图：形状只有 `sessionViewOf` 一处拼，这一处不知道片该长什么样（与 `announce`
   * 同一道理）。读行也在听众那一侧现做 —— 这一声跑在内核事件派发栈上，这里多读一次行就是多看一份
   * 可能已经过时的行。
   *
   * 行已经不在的那一段什么都不做：这一声说的是「这一行的运行态变了」，行没了就没有可变的运行态，
   * 而「这一行没了」只由 `delete()` 那一处发（`announce(id, null)`）。不挡住的话，删完行之后紧接着
   * 来的那几声（活物收尾的 `buried()`、`forget()` 摘表、交接收尾）各自会把这一段的 id 排进那条流，
   * 而发片那一侧是按 id 现读行做出来的 —— 读不到就发一片 `removed`，于是同一段删除在列表页上收到
   * 好几片「它没了」，每一片都在替换它刚刚收到的那一片。
   *
   * 推送里不抛：叫它的几处分别在过程调用栈（`beginHandoff` 那三条）与内核事件派发栈上
   * （`Session.attach()` 里那几条订阅）。一个坏监听把那一条派发栈带崩，此后这一段的流一条片都收不
   * 到了 —— 处置与 `announce` 同一份：记一句、接着叫下一个。
   */
  noteRuntime(id: string): void {
    const row = this.row(id);
    if (row === undefined) return;
    this.announceToWatchers(id, row, "the runtime state");
  }

  /**
   * 一个**完整的**行已经造好、直接入库：`store.sessions.put` 加一声「多了一行 / 变了」，交回那一行。
   *
   * 为什么要单独一个口：造行的地方有两个 —— 会话域自己建的（{@link create}）与换手那一档（`handoff/
   * Swap.ts` 的 `commitSwap` 造的存档行，它的 id、名字、血缘都按原会话现算，不走这里那一整套解析）。
   * 后者此前是直接 `app.store.sessions.put(archived)` 入库的，于是它绕过了这一声通报：列表页要等到
   * 下一次 `session.list` 才看见「多了一段存档会话」，而那条 `session.watch` 流上一片都没有 —— 换手
   * 换出来的那一段，看整张表的人实时看不见。
   *
   * 次序只有这样才对：先入库、再叫一声 —— 反过来，听见这一声的人去读行读到的是入库之前的那一份
   * （`session.watch` 那条流就是拿到 id 之后现读行的），那一段于是要么被当成「没了」，要么发出一份
   * 旧样子。
   *
   * 这里不理解「这一行是怎么来的」：校验、模型解析、缺省全在造行的那一侧（`create` 与 `buildArchiveRow`），
   * 这一处只认「它已经是一份能入库的行」。
   */
  register(row: SessionRow): SessionRow {
    this.app.store.sessions.put(row);
    this.announce(row.id, row);
    return row;
  }

  /**
   * 叫给不盯某一段的那几位：一次变化一份（{@link RowChange}）。`announce` 与 {@link noteRuntime}
   * 共用这一处，于是「推送里不抛」只有一处实现。
   */
  private announceToWatchers(sessionId: string, row: SessionRow | null, what: string): void {
    for (const listener of this.rowObservers) {
      try {
        // 每一次现造一份：一个听众改了手里那一个，不该让下一个听见别的样子
        listener({ sessionId, row });
      } catch (cause) {
        this.app.log.warn(
          `Cannot announce ${what} of session "${sessionId}" to the watchers of the whole table: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
        );
      }
    }
  }

  /**
   * 改写一行：`changes` 里给到的格换掉，`updatedAt` 推到此刻，写回只走这一处。
   * 改名、置顶、换模型三条过程都从这里出去：各写各的，总有一处忘了推 `updatedAt`，
   * 那一段于是永远排在建会话那一天的位置上。
   * 行不在就是 `not-found`：改一段不存在的会话不该静默成功，客户端会以为它改的是另一段。
   * 这里会出什么错：把 `undefined` 当成一个要写的值 —— 没给的那一格不该被抹掉。
   */
  patch(id: string, changes: SessionPatch): SessionRow {
    const row = this.mustRow(id);
    const next: SessionRow = {
      ...row,
      name: changes.name ?? row.name,
      nameSource: changes.nameSource ?? row.nameSource,
      pinned: changes.pinned ?? row.pinned,
      modelId: changes.modelId ?? row.modelId,
      // `null` 是一个有意义的值（跟随定义），所以这里不能写成 `??`
      thinkingLevel:
        changes.thinkingLevel === undefined ? row.thinkingLevel : changes.thinkingLevel,
      // 扩展格按认领的模块逐袋叠：整袋替换会把别的模块认领的那几个键一起清掉
      ext:
        changes.ext === undefined
          ? row.ext
          : extBagWith(this.app.rows.claims("session"), row, changes.ext.key, changes.ext.changes),
      updatedAt: this.app.clock.now(),
    };
    this.app.store.sessions.put(next);
    // 行上真的有一格变了才叫一声：`touch()`（一轮开跑时那一次）也走这条写路，而它只推 `updatedAt`
    // —— 那一格没有谁盯着看，替它发一片只会让每一轮多一片「什么都没变」的行，还插在「这一轮开跑」
    // 那一片前面（`Session.attach()` 里那个 `working` 回调挂在流那一条之前）。
    // 总线那一条与它同一个判据、同一刻：片说的是「整行现在是这样」（给订了这一段的人），事实说的是
    // 「哪几格变了」（给进程内的观察者）—— 两件事两个载体，取值来自同一处算式
    const changed = changedCellsOf(row, next);
    if (changed.length > 0) {
      this.announce(next.id, next);
      emitFact(this.app.events, {
        name: "session.changed",
        sessionId: next.id,
        changed: [...changed],
      });
    }
    return next;
  }

  /**
   * 只把 `updatedAt` 推到此刻：一轮开跑时写一次，列表靠它回答「哪一段最近动过」。
   * 行不在了就什么都不做 —— 调用它的是执行体身上的一次回调，那一处不许抛。
   */
  touch(id: string): void {
    if (this.row(id) === undefined) return;
    this.patch(id, {});
  }

  /**
   * 换模型、换思考深度：两格一次写完，行只落一次。
   * 行改成了才动活物：活物在就把执行体身上那台模型与那一段参数换掉，不在就只改行，不叫醒它。
   * 装配没成的那一段与「不在」同一条路（它此刻没有执行体可换，行上那一格改完之后下一次唤醒按
   * 新的装）：一次装配失败不该把换模型连坐成一次与模型无关的失败。
   * 不重建执行体 —— 队列、历史、闸位一个字不动，压着的那几句接着在原来那一趟外循环里跑。
   * 换的是活物身上那两个公开字段（`agent.model` / `agent.params`）：内核每一次请求现读它们，
   * 所以下一轮就生效。
   * 换了模型而没在同一次里给档位时，那一格清成 `null`：旧档位是上一台模型的事实，带到新模型上
   * 就变成了一个没人声明过的值。
   * 这里会出什么错：只改行不换活物里那一台，这一段活着的会话仍旧按旧模型跑；
   * 或者拆了重建，队列里还没被取走的那几句随内存队列一起没了。
   */
  async setModel(
    id: string,
    input: { modelId?: string; thinkingLevel?: string | null },
  ): Promise<SessionRow> {
    // 先认这一段在不在：认不出来时说「模型用不了」会把人引到配置上去改一个没坏的文件
    const row = this.mustRow(id);
    const resolved =
      input.modelId === undefined
        ? undefined
        : resolveModel(this.app, {
            sessionModelId: input.modelId,
            // 出网标识跟着会话走：换模型不换这一段在服务方那一侧的标识（旧版 SdkAgent.useModel 同一串，
            // `reference/.../runtime/SdkAgent.ts:109-111`）：换了就是一串新上下文，前缀缓存全部落空
            providerSessionId: id,
          });
    // 档位对着「改完之后的这台模型」核：换模型与换档位在同一次调用里给的时候，核的是新那一台
    const thinkingLevel =
      input.thinkingLevel === undefined
        ? resolved === undefined
          ? row.thinkingLevel
          : null
        : this.checkedLevel(id, resolved?.modelId ?? row.modelId, input.thinkingLevel);
    const next = this.patch(id, {
      ...(resolved === undefined ? {} : { modelId: resolved.modelId }),
      thinkingLevel,
    });
    const live = this.live.get(id);
    if (live !== undefined) {
      // 装不起来的那一段按「没有活物」走：行已经改了（上面那次 `patch`），执行体那一台没有可换的
      // 对象。接住这一下的理由与 `delete()` 那一处同一件事（见 `liveIfAssembled`）：不接住，
      // 一次装配失败会把「换模型」连坐成一次与模型无关的失败。
      const session = await this.liveIfAssembled(
        id,
        live,
        "there is no agent to put the new model on (only the row was changed)",
      );
      if (session === undefined) return next;
      // 换了模型才换那一台：只换档位时那条解析不做（`resolved` 不在），模型一个字不动
      if (resolved !== undefined) session.agent.model = resolved.model;
      // 参数按行上落定的那两格重新取一份（与 `resolveModel` 里那一份是同一处实现）：
      // 换档位之后请求里真的带上它，不换档位时这一次写回也与行上那一格逐字相同。
      // 模型那一条现查一次是为了它那一行的默认参数（`defaultParams`）—— 行上没设档位时参数就从那里来
      //（行上没有模型时与「这一条不在了」同一条路：没有默认参数可带）
      session.agent.params = paramsOf(
        next.thinkingLevel,
        next.modelId === null ? undefined : this.app.config.model(next.modelId)?.model,
        this.app.log,
      );
    }
    return next;
  }

  /**
   * 一个思考档位能不能落在这台模型上：`null` 是「清掉」，任何字符都要同时过**两张表** ——
   * 配置为这台模型声明过的那些，与内核那张封闭表（两张的交集在 `selectableLevelsOf`，那一处
   * 是唯一一份实现）。交集为空（模型没声明、声明了内核一个都不认、或者行上根本没有模型）就
   * 一个都不收：收下就是给界面留一个永远不生效的档位。
   *
   * 这是这一格**写行时严格**的那一半：新值不许进来。唤醒那一半在 `paramsOf` 里，方向反过来 ——
   * 老值不许把人挡在门外（一次请求少了档位远好于一段会话叫不醒）。
   *
   * 三种拒因的下一步各不相同，句子必须分开说：
   * - 模型一档都没声明 → 去配置里给它声明几档；
   * - 配置声明了、内核不认这个名字（`turbo`）→ 配置里那个档位名写错了，没有任何请求带得动它；
   * - 内核认、这台模型没声明 → 去配置里给这台模型补上这一档。
   * 这里会出什么错：只拿配置那张表核（修复前就是这样），行上于是能落下 `turbo`，这一段会话
   * 此后每一次唤醒都炸在 `paramsOf` 上；或者把后两种拒因合成一句，用户会去改模型配置，而真正
   * 写错的是那个档位名。
   */
  private checkedLevel(
    sessionId: string,
    modelId: string | null,
    level: string | null,
  ): string | null {
    if (level === null) return null;
    // 行上没有模型（schema 允许）时与「模型没声明档位」同一条路：一个都不收
    const { declared, selectable } = selectableLevelsOf(this.app, modelId);
    if (declared.length === 0) {
      throw new HostError(
        "invalid-params",
        "thinking-level-unavailable",
        `会话「${sessionId}」设不了 thinkingLevel「${level}」：模型「${modelId}」没有声明任何思考档位`,
        {
          entity: "session",
          sessionId,
          field: "thinkingLevel",
          value: level,
          modelId,
          levels: declared,
        },
      );
    }
    if (!selectable.includes(level)) {
      // 两种拒因分开说：内核不认这个名字是「配置写错了档位名」，内核认而模型没声明是「配置少了这一档」
      if (declared.includes(level)) {
        throw new HostError(
          "invalid-params",
          "thinking-level-invalid",
          `会话「${sessionId}」设不了 thinkingLevel「${level}」：模型「${modelId}」确实声明了它，但内核不认这个档位，任何请求都带不上它 —— 把模型的 reasoningLevels 里这个名字改对`,
          {
            entity: "session",
            sessionId,
            field: "thinkingLevel",
            value: level,
            modelId,
            levels: selectable,
            declared,
          },
        );
      }
      throw new HostError(
        "invalid-params",
        "thinking-level-invalid",
        `会话「${sessionId}」设不了 thinkingLevel「${level}」：模型「${modelId}」没有声明这一档，它声明的是 ${declared.join("、")}`,
        {
          entity: "session",
          sessionId,
          field: "thinkingLevel",
          value: level,
          modelId,
          levels: declared,
        },
      );
    }
    return level;
  }

  /**
   * 一轮跑完之后在后台试一次自动起名：判据不成立就什么都不做。
   * 不等它 —— 起名慢一点，用户就得多等一次回话；它失败也不会回到那一轮上。
   */
  titleInBackground(id: string): void {
    void autoTitle(this.titleTarget, id);
  }

  /**
   * 改名、置顶、换模型、起名四处要的依赖：名字那一件事自己需要哪几格，就在这里一次拼齐。
   * 这里会出什么错：把整个根递过去，那一处于是能读到它不需要的域，也就能绕过这里的写回路径。
   */
  private get titleTarget(): TitleDeps {
    return {
      sessions: this,
      store: this.app.store,
      config: this.app.config,
      settings: this.app.settings,
      definitions: this.app.definitions,
      assets: this.app.assets,
      clock: this.app.clock,
      ids: this.app.ids,
      log: this.app.log,
      fetch: this.app.fetch,
    };
  }

  /**
   * 建一行并落库。名字取当前时刻的 ISO 串：用户还没给它起名，这一格要有个能读的占位。
   * 模型先解析、后落行：解析不出就在这一步抛错，库里一行都不留 —— 建到一半的会话没有历史、
   * 没有活物，只会让列表多出一段点不开的东西。
   *
   * 建完这一行之后，这一段的历史就在库里开好了头（`messages` 表）：先定义里那几条提示词
   *（`session/prompt.ts`，每一段会话都有），再是人开的会话那一句用户级记忆（`session/memory.ts`）。
   * 两处都在**这一刻**写一次、此后谁都不再读盘：唤醒、重启、重开这一段都照库装回来（`Session.restoreHistory`）。
   *
   * 四格可选参数都只是把「要建的这一段是什么」说清，顺序一件事都不改（还是先解析、后落行）：
   * - `modelId`：这一段自己的模型覆盖（三级解析的第一级）；不给就是 `null`（跟随定义/全局）；
   * - `lineage`：谁开的这一段。`null`（缺省）是用户建的；给一个会话 id 就是那段会话开的子会话。
   *   它只影响装配（`child` 那一支的手上没有 `create_session`），不在这里拦任何调用；
   * - `systemPrompt`：客户端要追加在本段历史尾部的一段 system（ACP 的 `systemPrompt`，只收 `append`
   *   那一档）。哪一台模型收得了它在 {@link assertSystemPromptFits} 里判；收不了的连行都不建；
   * - `agentId`：跑这一段的助手。不给就取设置里那条默认助手（按这一段所属那个项目那一层合成：
   *   项目那一份 → 数据根那一份 → 默认，见 {@link agentOf}；那条定义真的
   *   在才算）；那一格空着、或者它指的那条定义不在（手改 `settings.json` 才
   *   会出现，写面已经校过）时退回占位 id，建会话不因此失败 —— 占位 id 在盘上没有文件，唤醒时按
   *   「定义不在」处置：空提示词、权限 `DENY_ALL`；
   * 模块认领的那几格**不在这里的参数里**：建行时按认领方给的缺省各写一整袋（{@link seededExt}），
   * 认领方拿得到的事实只有 `lineage` 这一格 —— 「越线之后自动交接还是先问」这类出厂值归模块自己判
   * （`§9` 末句：核心不知道任何一袋里每一格是什么意思）。
   *
   * 这里会出什么错：`updatedAt` 不给成 `createdAt`，列表的倒序会把这行排到别处去；
   * 先 `put` 再解析，失败之后那半行留在库里，重试一次就成了两段；或者给建子会话另写一条
   * 建行实现（模型解析、占位名、`ext` 的缺省各有两份，迟早漂成两种会话）。
   */
  create(input: {
    workspaceId: string;
    agentId?: string;
    modelId?: string;
    lineage?: string | null;
    systemPrompt?: string;
  }): SessionRow {
    // 这一格先定下来：模型解析的第二级就是「这条定义绑的那台」，两处要是各取一次，行上那个 id
    // 与解析用的是哪条定义会分家
    const agent = this.agentOf(input.agentId, input.workspaceId);
    const scope = this.app.settings.scoped({ workspaceId: input.workspaceId });
    const resolved = this.pickModel({
      sessionModelId: input.modelId ?? null,
      // 占位 id 不进这一级：它盘上本来就没有文件，拿它去解析只会得到一句 `agent-missing`，一段
      // 「没有助手」的会话于是变成一次建会话失败（只写了端点与模型的配置就是这种，`/tmp` 那些
      // 手写的 `config.json` 连 `defaultAgent` 那一格都没有）。真指名了而没落成定义的仍然照旧
      // 落在这里，让解析那一句把「这条助手不在」说出来
      agentId: agent.placeholder ? null : agent.agentId,
      // 新行上那一格落成 null（跟随定义），所以这一次解析不带档位。也不给 `providerSessionId`：
      // 这一行的 id 还没生成，而且交回来的模型实例到这里只用得上 `modelId`（真正出网的那一台在唤醒时造）
      sessionThinkingLevel: null,
      // 第三级（`defaultModel`）按这个项目那一层合成：项目那一份设了它，这一段就按它落行
      settings: scope,
    });
    // 空串按「没给」处置（与 `agentOf` 那一格同一个读法）：一段空的 system 正文没有意义，而
    // `session.create` 的入参是裸的 `z.string()`
    const systemPrompt = textOf(input.systemPrompt);
    // 门排在建行之前：协议要的是「收不下就报错、**一行都不建**」（ACP `session/new` 那一格）——
    // 建完再抛，库里就多一段没有历史、也没有活物的会话
    if (systemPrompt !== undefined) this.assertSystemPromptFits(resolved.model, resolved.modelId);
    const at = this.app.clock.now();
    const row: SessionRow = {
      id: this.app.ids.next(),
      workspaceId: input.workspaceId,
      name: new Date(at).toISOString(),
      nameSource: "default",
      pinned: false,
      // 指名的那条，或者配置里那条默认助手；两样都没有才是一个占位 id（`agentOf` 里记一行）
      agentId: agent.agentId,
      modelId: resolved.modelId,
      thinkingLevel: null,
      lineage: input.lineage ?? null,
      createdAt: at,
      updatedAt: at,
      /**
       * 交接那三格的缺省（`ext.handoff`）：两条线落 `null`（跟随定义/出厂），开关按「谁建的这一段」——
       * 旧版是两处各自写死的：人建的会话 `autoHandoff: false`（`reference/.../modules/session/create.ts:63`：
       * 「人建的会话默认不自动交接」），而一段对等会话（PeerSession）反过来默认开
       * （`reference/.../host/src/app.ts:422-425`：「撞线之后自动交班，不询问用户」）。
       * 两处写死两个值，在这里折成一条判据：有 `lineage` 就是别人开的子会话，默认自动交接。
       *
       * 写下去的是**每一袋的出厂份**：算式在认领方那一侧（`RowCells.defaults`），这一处只把建行那一刻
       * 的事实（`lineage`）递过去 —— 于是「开关按谁建的这段取」这条判据仍然只有一处实现，而核心不必
       * 知道那一袋叫什么。没装那个模块时那一袋不出现（§4.2），过线那边也就叠不出它那几格
       */
      ext: seededExt(this.app.rows.claims("session"), { lineage: input.lineage ?? null }, {}),
    };
    // 新建的一行由 `register` 入库并叫一声：列表页靠这一声实时看见「多了一段」。这一段的那条
    // `session.update` 流此刻还不存在（没有活物），`_session` 那一片因此发不到任何地方 —— 听见这件事
    // 的只能是不盯某一段的那几位（`session.watch` 那条流）。
    const created = this.register(row);
    /**
     * 头部那几条：定义里的提示词，逐条落进这一段的历史（`session/prompt.ts`）。
     *
     * 为什么落库（仓主 2026-12-17 的判词：必须严格以历史为准，不得篡改任何已发出去的历史）：在
     * 此之前它们不进库，是造执行体那一刻现读定义铺在记忆最前面的 —— 于是这一段会话的头不属于它的
     * 历史，而属于「那份定义文件此刻的内容」：手改一下定义、或者 `definitions.write` 写一次，正开着
     * 的那几段都被换一个头（`definition/reload.ts` 那一趟重装就是为了换它）。前面同样换一遭就是破掉
     * 前缀缓存、让用户为同一段上下文重复付钱。
     *
     * 每一段会话都有它（包括 `child`）：那是这条助手的开场白，不是一声注入的提醒。一段的头部到此
     * 刻定下，此后改定义只影响此后新开的会话；这一段安在它的历史里，唤醒、重启、重开都从库里读。
     */
    for (const message of promptMessages(
      this.app.definitions.promptOf(agent.agentId),
      this.app.log,
    )) {
      this.app.store.sessionMessages.upsert(created.id, message);
    }
    /**
     * 用户级记忆：人开的会话（`lineage === null`）在**建会话这一刻**拿到它那一份初始记忆，落库。
     *
     * 落库是这一条的全部要点：写进来的是一行 `system` 消息（`hidden`、来源 `{ kind: "system" }`），
     * 此后唤醒、重启、重开这一段都照库里那一行装回来（`Session.restoreHistory`），**谁都不再读盘**
     * —— 用户改了 `memory.md` 只影响此后新建的会话（`PRD 04-session` 的「关掉再打开」：记忆在，
     * 一个字没动）。次序在头部那几条之后：那几段是这条助手的开场白，这一条排在它们后面。
     *
     * 只有这一档注入：子会话（`lineage !== null`）对主会话负责、任务目标本就明确，注入反而干扰它
     * 干活；`one-shot` 与 `subagent` 连会话行都不建，走的是 `oneShot.ts` 与 `SubAgents` 那两条路，
     * 与这一行无关。判据是**形态**（有没有 `lineage`），不是血缘里那一串 id。
     */
    if (created.lineage === null) {
      this.app.store.sessionMessages.upsert(
        created.id,
        memoryMessage(this.app.paths.memoryFile, this.app.log),
      );
    }
    /**
     * 客户端给的那一段 system：写在历史尾部（头部那几条提示词与用户级记忆那一条之后）——
     * 客户端发的是「追加」那一档（`append`），追加的位置就是此刻的尾巴。
     *
     * 那一行的其余几格照用户级记忆那一条写（`memoryMessage`）：`hidden`（它是宿主代客户端落的
     * 一条，不是谁说的话，界面上不画）与 `status: completed`（缺着它内核 `visibleMessages()` 不放它
     * 进请求体）。来源标成客户端那一档（{@link CLIENT_PROMPT_SOURCE_LABEL}），与「助手定义」那几条
     * 分开：换手时那几条留在原会话里（`session/prompt.ts` 的 `isPromptRow` 按标签认），而这一条不是
     * 那段历史的开场白，长得与它一样只会把两件事搞成一件。
     */
    if (systemPrompt !== undefined) {
      this.app.store.sessionMessages.upsert(created.id, clientSystemPromptMessage(systemPrompt));
    }
    // 一条事实：多了一段会话（总线上那一下，与上面那一串片是两件事的两个载体）。
    // 叫在入库之后：听见这一声的人现读这一行，读到的是刚建好的那一份
    emitFact(this.app.events, {
      name: "session.created",
      sessionId: created.id,
      workspaceId: created.workspaceId,
    });
    return created;
  }

  /**
   * 这一段这一次解析出来的模型收不了中途那条 system 时当下拒掉（`invalid-params`）。
   *
   * 为什么按「面」判而不按「哪一家」：位置保不住是那一面的信封骨架决定的 —— messages 面把 system
   * 提到请求体顶层一个字符串，一条 `role: "system"` 摆进它的 `messages` 里会被端点直接拒。
   * chat 面与 responses 面把 system 摆在原位，收得下；至于中途那一条各家的模型到底「听」多少，那是
   * 每一家的实测事实，我们手上没有那个数据（不编一个声明字段出来）。
   *
   * 句子说清是哪一台模型、为什么不：收不了不是「参数写错了」而是这一个面收不了这个位置，
   * 而写这句话的人只能看句子——服务器那一侧的日志里也没有别的线索。
   */
  private assertSystemPromptFits(model: Model, modelId: string): void {
    if (!hoistsSystemMessages(model)) return;
    throw new HostError(
      "invalid-params",
      "input-invalid",
      `这一段会话收不了 systemPrompt：模型「${modelId}」属于把 system 提到请求体顶层的那一面，` +
        "历史中途的一条 system 在那里保不住位置",
      { entity: "model", modelId, field: "systemPrompt" },
    );
  }

  /**
   * `session.resume` 带的那一格 `systemPrompt`：这一处是它唯一的判据（ACP 那层只校形状，不比正文）。
   *
   * 三条，次序就是这个次序：
   * - 没给（或者空串，与 `create` 那一格同一个读法）→ 什么都不做；
   * - 历史里逐字已经有一条同样正文的 system（协议说客户端 SHOULD 发建会话时同一个值）→ 什么都不做：
   *   它已经在库里与记忆里了，再写一条只是把同一段话发两遍；
   * - 没有 → 按建会话那一支的同一道门（那一面把 system 提走就拒），追加在尾部。
   *
   * 写库与写记忆两处都要：库是重启之后那一份（`Session.restoreHistory`），而这一段此刻已经醒了，
   * 记忆里的那一份不会因为库多了一行就自己长出来。行的 id 两处是同一个（同一个 `Message`）。
   * 这里会出什么错：只写库不写记忆，这一段此刻发出去的请求体里没有那一条（重启之后又有了）；
   * 只写记忆不写库，重启之后客户端发同一个值会再长出一条新的。
   */
  ensureSystemPrompt(session: Session, systemPrompt: string | undefined): void {
    const text = textOf(systemPrompt);
    if (text === undefined) return;
    const present = session.agent.messages.some(
      (message) => message.role === AgentNS.Role.System && message.content === text,
    );
    if (present) return;
    this.assertSystemPromptFits(session.agent.model, session.agent.model.id);
    const message = clientSystemPromptMessage(text);
    this.app.store.sessionMessages.upsert(session.id, message);
    session.agent.messages.push(message);
  }

  /**
   * 这一段跑哪一条助手，连同「这一条是不是补出来的占位 id」那一位。
   *
   * 指名的那条原样用（哪怕 `definitions` 里查不到 —— 那是调用方的选择，建行那一步的模型解析
   * 会把它报成「这条助手不在」，唤醒那一步则按「定义不在」处置，见 `bootstrap`），没指名就取
   * 配置里的默认助手。
   *
   * 为什么这一格要有读者：`settings.defaultAgent` 此前只有两个读者 —— 写口的引用校验
   *（`settings/procedures.ts` 的 `assertReference`）与删定义时清掉那一格
   *（`definition/procedures.ts` 的 `config.agents.delete`），运行期一个都没有。于是
   * `session.create` 不传 `agentId` 建出来的那一段恒为「空提示词 + 四维全拒」：模型点什么工具都是
   * 「未知工具」，而配置里那一行明明说着该用哪条助手。旧版没有这个形状 —— 那一版 `agentId` 是必填
   *（`reference/agents/packages/host/src/modules/api/session.ts:91-95`），会话总要指着一条定义；
   * 本仓把入参放宽成可选，空缺的那一格在这里补上。
   *
   * 旧版那一格由客户端决定、宿主必填：CLI 建会话之前先问一次配置 ——
   * `reference/cli/src/stdio.ts:150` 那句 `defaultAgentId(client)` 读 `config.defaultAgent`、空着
   * 就当场报错（`:239-246`），换段那一路是 `config.defaultAgent ?? 当前会话那个助手`
   *（`reference/cli/src/sessions-registry.ts:131-152`）；宿主那一侧 `agentId` 必填
   *（`reference/agents/packages/host/src/modules/api/session.ts:91-95`）。本仓的 ACP 客户端建会话
   * 时一个 `agentId` 都不给（`packages/sdk/src/acp/agent.ts` 的 `session/new` 那一格），决定权因此收到宿主这一
   * 侧一处 —— 两个客户端各写一份，迟早不一致。
   *
   * 三件要说清的事：
   * - 只在表里查（`definitions.get()`），不现读那一份文件：建行是同步的，`refresh()` 是异步的，
   *   而这里要的就是一个能立刻落进 `rows.agentId` 的值。表里那一份是启动那一刻盘上的样子 —— 定义
   *   文件手删了而宿主还没重载时，这里照旧表把它落进行里，唤醒那一步的 `refresh()` 读不到它，
   *   那一段退回空提示词与 `DENY_ALL`（`bootstrap` 的同一处处置），与今天的行为一致。
   * - 查不到不抛：建会话失败比一段「没有助手」的会话更难查 —— 用户手里连一行都没有，界面上什么都
   *   不显示，更没有哪一处能把那条定义补回来。退回今天那个占位 id，往 stderr 记一行说清是哪一格
   *   出的问题。
   * - 那一位（`placeholder`）是给模型解析用的：占位 id 不是一条定义，三级解析的第二级不能拿它去
   *   查（查不到就是 `agent-missing`，建会话会当场失败）。行上那一格照旧落这个占位 id —— 它今天
   *   就是这个值，界面与 `session.list` 读的也是它。
   *
   * 空串按「没给」处置（`textOf` 与配置那几格同一个读法）：`session.create` 的入参是裸的
   * `z.string()`，客户端把「没选助手」写成 `""` 与干脆不写是同一件事，而一个空串 id 落到行上
   * 只会得到一段必然空提示词的会话。
   * 默认助手这一格按**这一段所属那个项目**那一层查（`TRD.md` §18：项目 → 数据根 → 默认）：项目那一份
   * 写着 `defaultAgent` 就用它。那一层在 `session.create` 与 `openPeerSession` 两处先读过（建行是同步
   * 的，读盘不是）：没读过的项目按数据根那一层算。
   */
  private agentOf(
    named: string | undefined,
    workspaceId: string,
  ): { agentId: string; placeholder: boolean } {
    const asked = textOf(named);
    if (asked !== undefined) return { agentId: asked, placeholder: false };

    const configured = this.app.settings.scoped({ workspaceId }).defaultAgent;
    if (configured !== null && this.app.definitions.get(configured) !== undefined) {
      return { agentId: configured, placeholder: false };
    }

    const placeholder = this.app.ids.next();
    this.app.log.warn(
      configured === null
        ? `A session was created without an agent: the configuration has no "defaultAgent", so its row carries the placeholder id "${placeholder}" and it wakes with an empty prompt and no permissions. Set one with config.update { defaultAgent } and sessions created afterwards use it`
        : `A session was created without an agent: the configuration's "defaultAgent" is "${configured}" but no agent definition has that id, so its row carries the placeholder id "${placeholder}" and it wakes with an empty prompt and no permissions`,
    );
    return { agentId: placeholder, placeholder: true };
  }

  /**
   * 开一段对等会话：`create_session` 这把工具的全部动作，落在会话域这一处。
   *
   * 五步：① 判发起方那一段还在（不在就没有项目可放新会话）→ ② 建行（还是那一条 `create`，
   * 只是多给一格 `lineage`）→ ③ 给了 `label` 就把它写成名字（`nameSource: "user"`，此后自动
   * 起名不再碰它）→ ④ `wake()` 把执行体装起来（建完即跑，它自己会去取那一句话）→ ⑤ 把 `prompt`
   * 投进去。
   *
   * 不在里面等它答完：它什么时候答、答成什么样，不是这一次调用能定下的事（旧版同一条口径）。
   * 拒绝是返回结果而不是异常（`model_unresolved` / `no-caller`）：模型要能按字段分支、改变策略。
   *
   * 同一句 `prompt` 连着调两次就是两段会话（两个 label 不同的活可以共用一个 prompt）：模型真要
   * 开两段时，第二段不会静默拿到第一段那一个 id。多开一段会话的代价是两条会话行 —— 用户看得见、
   * 删得掉；要判重也不该按正文猜（`id` 的唯一性由建行那一处负责）。
   *
   * `agentId` 的缺省是「这一段会话用的那个助手」（工具 description 里就是这么对模型承诺的）：
   * 照抄发起方行上那一格；那一格认不出定义（发起方是宿主建会话时助手那一格没落成一条定义的
   * 那一段，或者它那条定义后来被删了）就不给 `agentId` —— `create()` 于是按配置里的默认助手落
   * （见 `agentOf`），而不是把发起方那个查不到定义的 id 抄给子会话。抄过去的话，子会话恒为
   * 空提示词 + 四维全拒，而它本来可以拿那条默认助手干活。
   *
   * 这里会出什么错：把「先解析模型、后落行」在这条路上重写一遍，两处建出来的会话从此不一样；
   * 或者把 `label` 只存在返回结果里而不写行，模型下一次问状态时那个名字已经不在了。
   */
  async openPeerSession(input: {
    from: string;
    prompt: string;
    agentId?: string;
    modelId?: string;
    label?: string;
  }): Promise<PeerSessionCreated> {
    const opener = this.row(input.from);
    // 发起方自己那一段已经不在了：没有一个项目可以往里放新会话，也就谈不上「在哪里开」
    if (opener === undefined) return { ok: false, reason: "no-caller" };

    const agentId =
      input.agentId ??
      (this.app.definitions.get(opener.agentId) === undefined ? undefined : opener.agentId);

    let row: SessionRow;
    // 这个项目那一层的设置先读一遍：`create` 那一趟要按它取默认助手与 `defaultModel`（建行是同步的，
    // 读盘不是 —— `TRD.md` §18 的「这一次的处境」）
    await this.app.settings.forWorkspace(opener.workspaceId);
    try {
      row = this.create({
        workspaceId: opener.workspaceId,
        ...(agentId === undefined ? {} : { agentId }),
        lineage: input.from,
        ...(input.modelId === undefined ? {} : { modelId: input.modelId }),
      });
    } catch (cause) {
      const rejected = unresolvedModel(cause);
      if (rejected === undefined) throw cause;
      return { ok: false, reason: rejected };
    }

    // `label` 就是这一段的字：写行、`nameSource` 落成 `user`，自动起名从此刻起不再碰它
    const named =
      input.label === undefined
        ? row
        : this.patch(row.id, { name: input.label, nameSource: "user" });

    // 装起来再投：没装起来的会话投进去也没人取（`wake` 失败会抛，那一趟库里会多一行 ——
    // 行是实的，下一次 `wake_session` 还能把它叫起来，而报「已创建」却不给投一句话就是假的）
    await this.wake(row.id);
    const sent = await this.post({ from: input.from, to: row.id, content: input.prompt });
    if (!sent.ok) {
      this.app.log.warn(
        `Peer session "${row.id}" was created but its prompt was not delivered: ${sent.reason}`,
      );
    }

    return { ok: true, sessionId: row.id, label: named.name };
  }

  /**
   * 把一句话投给另一段会话（`post_message` 的全部动作）。
   *
   * 投递不创建会话、也不复活会话：先判行在不在（`gone`），再判活物在不在（`dead`），两条都立
   * 住了才投。绝不「先 wake 再 push」—— 那会把用户关掉的会话连人带队列一起拉回来（叫醒只能
   * 是显式动作，见 {@link wakeForPeer}）。
   *
   * 投递不看关系：它只问目标在不在、活不活，不问两段会话是什么关系。回执里的 `owned` 是唯一
   * 一件与关系有关的事：它说「这一段的回答会不会自己回到我这里」（见 {@link reportAnswer}）。
   *
   * 信封直接给内核（不经线上过程）：
   * - `priority: "high"`：只有 high 会在内循环「工具轮跑完」那个边界被取走；low 要等这一批全部
   *   结束才看得到 —— 对方等我这边干活时，那一步不该等这一批工具全跑完；
   * - `source: { kind: "agent", label }`：落进对方历史里那一行注释是「这条消息来自 <label>」，
   *   所以 `label` 说的是发起方（旧版 `labelOf(input.from)` 同一处）。名字现读行上那一格：
   *   本地存一份就会过期。
   *
   * 这里会出什么错：拿 `wake()` 顶替判活物（会复活一段用户关掉的会话）；或者不接住输入闸
   * 那一下的 `AgentError`，让它冒到工具外面变成一条工具错误消息。
   */
  async post(input: { from: string; to: string; content: string }): Promise<PeerSessionPosted> {
    if (this.row(input.to) === undefined) return { ok: false, reason: "gone" };
    const live = this.live.get(input.to);
    if (live === undefined) return { ok: false, reason: "dead" };

    // 装配那一天就没起来（模型解析不出来等）也按「没有 agent」回 —— 投过去也确实没人取。
    // 接住那一下走 `liveIfAssembled`（装配的错交回 `undefined`），这里不另写一个 catch
    const session = await this.liveIfAssembled(input.to, live);
    if (session === undefined) return { ok: false, reason: "dead" };

    const label = this.row(input.from)?.name ?? input.from;
    try {
      session.push({
        content: input.content,
        priority: "high",
        source: { kind: "agent", label },
      });
    } catch (cause) {
      // 输入闸关着的那一下（判据与投递之间的竞态）：折成结构化拒绝。抛到工具外面的话，模型读到
      // 的是一句异常文本，而不是一个能分支的原因
      const refused = refusalOf(cause);
      if (refused === undefined) throw cause;
      return { ok: false, reason: refused };
    }

    // `owned` 说的是「这一段是不是我开的」：我开的，它的回答会自动回给我；不是我开的，它的
    // 回答回给它自己的上级，这句话投到了也带不回回音
    return { ok: true, owned: this.row(input.to)?.lineage === input.from };
  }

  /**
   * 现读一段会话的「忙不忙 + 死活 + 名字 + 最近一句」（`read_session_status` 的全部动作）。
   *
   * 不存镜像：状态是活对象身上的事实，每一格都当场读。找不到行就是 `found: false`（这不是
   * 第五格状态，是「没有这一段」）；行在而活物不在（宿主重启之后都是这一种）就是 `alive: false`、
   * `status: null`，此时名字与摘要从库里读 —— 拿 `idle` 顶替会让模型把「它根本不活着」当成
   * 「它闲着」，于是等一个永远不会来的回答。
   *
   * 摘要走 `excerpt.ts` 那一份实现：有活物读 `agent.messages`，没有活物读库，同一套规则一份
   * 实现（两边各写一遍，截断与跳过迟早会漂）。
   */
  async statusOf(id: string): Promise<PeerSessionStatus> {
    const row = this.row(id);
    if (row === undefined) return { found: false, status: null };

    const live = this.live.get(id);
    if (live === undefined) return this.storedStatus(row);

    // 装不起来的那一段同样按「没有活物」读：名字与最近一句从库里读，忙闲没有读数
    const session = await this.liveIfAssembled(id, live);
    if (session === undefined) return this.storedStatus(row);

    return {
      found: true,
      // 内核那一格原样报（`working` / `pending` / `idle`），不换词、不合并
      status: session.agent.state,
      alive: true,
      label: row.name,
      lastMessage: lastAssistantExcerpt(session.agent.messages),
    };
  }

  /** 没有活物（或活物没装起来）那一段的状态：名字与最近一句都从库里读，忙闲没有读数 */
  private storedStatus(row: SessionRow): PeerSessionStatus {
    return {
      found: true,
      status: null,
      alive: false,
      label: row.name,
      lastMessage: lastAssistantExcerpt(this.app.store.sessionMessages.listBySession(row.id)),
    };
  }

  /**
   * 给一段会话把 agent 装回来，可选带一句交接语（`wake_session` 的全部动作）。
   *
   * 先自己判行在不在：`wake()` 在行不存在时是**抛**（`HostError not-found`），拿它当判据就把
   * 一次「没有这一段」变成了一个工具错误消息。判过之后 `wake()` 是幂等的（已经在跑就不重启）。
   *
   * 「装不起来」也是一种拒绝（`reason: "model_unresolved"`）：`wake()` 里那次装配会把模型解析不
   * 出来的错抛出来，不接住就冒成工具外面的一句异常文本 —— 同一个域里 `create()`（`model_unresolved`）
   * 与 `post()`（`{ ok: false, reason }`）都是折成结构化拒绝的，模型才能按字段分支。
   *
   * `delivered` 必须来自投递的实际结果：装着起来了不等于它收到了，把两件事当成一件就是在假
   * 报一个未来。
   */
  async wakeForPeer(input: {
    from: string;
    sessionId: string;
    message?: string;
  }): Promise<PeerSessionWoken> {
    const row = this.row(input.sessionId);
    if (row === undefined) return { found: false };
    try {
      await this.wake(input.sessionId);
    } catch (cause) {
      // 判据与建会话那一处同一份（`unresolvedModel`）：两个业务码才是「模型没解析出来」，
      // 其余错误原样抛 —— 存储写不进去不是模型配错了
      const rejected = unresolvedModel(cause);
      if (rejected === undefined) throw cause;
      return { found: true, label: row.name, delivered: false, reason: rejected };
    }
    // 名字现读：`wake` 期间那一行可能已经被改过
    const label = this.row(input.sessionId)?.name ?? input.sessionId;
    const delivered =
      input.message === undefined
        ? false
        : (await this.post({ from: input.from, to: input.sessionId, content: input.message })).ok;
    return { found: true, label, delivered };
  }

  /**
   * 唤醒：live 表只由这一处写；同一段会话两次唤醒拿到的是同一个 promise。
   * 行不在就认不出来：给一段不存在的会话造执行体，投递会成功、订阅会空转，客户端因此以为它还在。
   * 模型走行上那一格再解析一次：重启之后配置可能换了，会话该跟着行上那个 id 走，而不是跟着宿主
   * 起来那一刻的默认值走。解析不出就在这一处停下来，不把失败推到第一次投递。
   * 造出执行体之后把这段会话装回内存（历史整段、还没被取走的那几条排队）：库在那之前是它唯一的
   * 一份，装完就不再是 —— 重启之后打开还是上次的样子，靠的就是这一步。
   *
   * `options` 只有重装那一条路会交（`restart()`）：`gates` 是「造好之后、起跑之前先把哪几道闸关上」，
   * `queue: "caller"` 是「排队区由我自己放回」（见 `WakeOptions`）。平唤醒一样不给（新执行体的两道闸
   * 就是它自己的观测值，队列照库里的账装）。已经活着的那一段不接这一格 —— 它原样交回同一个活物，
   * 而重装那一条路是先把旧的拆掉才走到这里来的。
   */
  wake(id: string, options?: WakeOptions): Promise<Session> {
    const row = this.row(id);
    if (row === undefined) {
      throw new HostError(
        "not-found",
        "session-missing",
        `认不出会话「${id}」：库上没有这一行，叫不醒它`,
        { entity: "session", sessionId: id },
      );
    }

    const existing = this.live.get(id);
    if (existing !== undefined) return existing;

    // 先登记再等：装配要等一次发现，两个要同一段会话的地方在那段等待里都会走到这一行
    const created: Promise<Session> = this.bootstrap(id, row, options).catch((cause: unknown) => {
      // 这一段没造出来：把它从活物表里摘掉，下一次唤醒照行重来一次。
      // 摘之前先认一下那一格还是不是我：这一段在装配期间被关掉过一次（`Session.kill()` 里那次
      // `forget`）又唤醒了一次时，表里已经是新那一次的 promise，而这一次的失败要等装配走到头才
      // 落下 —— 盲摘会把新那一条从表里抹掉，它却仍在跑：`get` 说它没有活物、`wake` 照行再装第二份，
      // 两趟装配各装一遍历史、各起一趟外循环，投递落进哪一份看运气。
      if (this.live.get(id) === created) this.forget(id);
      throw cause;
    });
    this.live.set(id, created);
    return created;
  }

  /**
   * 把一段**活着**的会话按当前的定义重装一遍：拆了再造，历史、排队区、两道闸一样不丢。
   * 没有活物（或者那一段的活物根本没装起来）就交回 `undefined` —— 这一次重装与它无关。
   *
   * **为什么只能拆了再造**：这一段执行体身上有两样东西是按定义算出来、造出来那一刻就定死的 ——
   * 工具清单（`assemblyRequest` 把定义那四维权限交给装配）与模型（行上那一格过定义的 `modelId`
   * 解析）。它们不在可变字段里（能就地换的只有模型与档位，见 {@link setModel}），所以「改了定义、
   * 开着的那一段跟着换」只有换一个执行体这一条路。这与旧版同一条路
   *（`reference/agents/packages/host/src/modules/agent/reload.ts:63-80`：杀、再唤醒）。
   *
   * **提示词不在这一趟里换**：那几条是这一段历史开头那几格（建会话那一刻就落库了），`kill()` 一行
   * 不动、`restoreHistory()` 照库装回来 —— 重装前后那几段逐字节相同。改定义里的提示词只影响此后
   * 新开的会话（仓主 2026-12-17：必须严格以历史为准，不得篡改任何已发出去的历史）。
   *
   * **三样东西各自怎么保住**（拆用的是 `Session.kill()`，它的语义是「用户主动关掉这一段」，会把
   * 排队区作废，所以三样都要自己接住）：
   * - **历史**：权威份一直在库里（`messages` 表），`kill()` 一行都不动它；造新的那一步
   *   （`bootstrap` → `Session.restoreHistory()`）照库整段 `append` 回来。等待那一处（`killAndWait`）是
   *   这一样的前提：在途那一轮要先收尾落库，装出来的历史才带得上它。
   * - **排队区**：拆之前按库里那几行取一份（`inbox` 表就是「这一句还欠一轮」的唯一凭据 —— 只在内存
   *   里留一份副本，进程一重启就没了），拆完先写回账上（进程这一刻崩了，那几句下一次唤醒还在），
   *   再造、再按手里这一份放回队列（`Session.restoreQueued()`）。不走 `Session.restore()` 那一道：
   *   那一道要从库里那几行账里读一份，而这一条手里就有那一份，读是白读一遍（按 id 清账、末尾欠不
   *   欠一轮这两步两条路走的是同一份 `restoreQueued`）。
   *   放回去的时候 `createdAt`（ISO 串）、档位、来源、消息 id 全是原样。
   * - **两道闸**：输出闸与输入闸都是用户的决定、不属于执行体，而它们长在旧执行体的队列上，所以
   *   读在拆之前、关在造好之后**起跑之前**（`SessionGates`：起跑之后的第一拍就会取走第一批，晚一步
   *   就是一段「用户按了暂停却自己跑起来」的会话）。只关「拆之前确实关着」的那一道：
   *   新执行体的两道闸本来都是开着的，替用户打开一道没关过的闸是把他的决定改掉。
   *
   * 这里会出什么错：拆之前不取排队区（`kill()` 那一清是它的语义，丢的那几句此后没有任何凭据）；
   * 拆完不写回账上（内存里还排着、库空了，这一趟用不上，进程一重启那几句就没了）；不等收尾就造
   *（见 `killAndWait` 的两段话）；或者拿 `stop()` 顶替 `kill()`（存量走完才终结，一轮长回答能把
   * 一次改定义拖到分钟级）。
   */
  async restart(id: string): Promise<Session | undefined> {
    const live = this.live.get(id);
    if (live === undefined) return undefined;
    // 装不起来的那一段没有执行体可换：按「没有活物」交回 `undefined`，装配的错另记一行 —— 一次
    // 与「换定义」无关的装配失败不该让这一次重装静默地什么都没做
    const session = await this.liveIfAssembled(
      id,
      live,
      "there is no agent to rebuild from the new definition",
    );
    if (session === undefined) return undefined;

    // ① 排队区先取一份：拆会把库里那几行清掉，而它们才是「这一句还欠一轮」的唯一凭据
    const queued = this.app.store.sessionInbox.listBySession(id);
    // ② 两道闸读在拆之前：它们长在旧执行体的队列上，拆完就没处读了
    const outputPaused = session.agent.isInboxOutputPaused;
    const inputPaused = session.agent.isInboxInputPaused;
    // ③ 拆，并等到真的拆干净（在途那一轮收尾落库之后才往下走）。这一句不等：`kill()` 是同步的，
    // 它一返回，库里那几行就已经没了 —— 所以④紧跟在这一行后面
    const closing = session.killAndWait();
    // ④ 排队区立刻写回账上：③ 那一次清空是 `kill()` 的语义，这里要的是「换个定义接着跑」。
    // 写回排在「等收尾」之前，把「账上没那几行」的窗口缩到一条同步语句（等到收尾再写，那一段
    // 窗口就是一次 abort 收尾的时长 —— 那一拍里进程没了，排着的那几句就再没有凭据）
    for (const entry of queued) this.app.store.sessionInbox.insert(id, entry);
    await closing;
    // ⑤ 造：历史整段装回，**队列那半先空着** —— 交给下面 ⑥ 用手里这一份放回
    //（`queue: "caller"`）。不让 `restore()` 再读一遍库：④ 手里这一份就是那几行（见
    // `Session.restoreQueued` 的注释）。
    const next = await this.wake(id, {
      gates: { outputPaused, inputPaused },
      queue: "caller",
    });
    // ⑥ 手里这一份放回队列。放回之后外循环按闸位决定要不要取：闸开着就从下一拍开始跑，
    // 闸关着就一直排到用户开闸（闸在 ⑤ 里、起跑之前就已经关上了）。
    next.restoreQueued(queued);
    return next;
  }

  /**
   * 把中断策略两项**就地赋到每一段活着的执行体**上，交回赋了几段。
   *
   * 旧版就是这一手：`config.update` 写完之后走一步 `applyInterruptStrategies`
   *（`reference/agents/packages/host/src/modules/api/config.ts:121` 那一句、`:297-315` 那一个函数）。
   *
   * **为什么不靠「下次唤醒」**：`wake()` 只对还没有活物的会话有用（活物在就原样交回同一个）。
   * 用户按的是「中断之后保留半截回答」这类开关，而那一刻会话正开着、下一句话就在同一个执行体上跑
   * —— 等唤醒等于等一次永远不会发生的重启。旧版那一处注释把另一半也说清了：重建会把排队区作废、
   * 把正在写的那一条置成 aborted，用户按的只是改个开关。
   *
   * **就地赋为什么下一批就生效**：内核在每一批取件的开头修一遍历史 —— `Agent.ts:1377-1386` 的
   * `outerLoop`，`this.repair()` 在 `:1386`；而 `repair()` 现读这三格（`Agent.ts:1443-1446`：
   * `this.abortedToolRoundStrategy` / `this.abortedToolRoundReason` / `this.abortedMessageStrategy`）。
   * 这三格是 `AgentContext` 上的公开可改字段（`AgentContext.ts:55-62`），所以赋完不必重建、不必重启，
   * 下一批开头用的就是新值。
   *
   * 三项里只赋两项：`abortedToolRoundReason` 不是配置项（出厂清单与旧版 `DEFAULT_APP_CONFIG` 都没有
   * 这一格），它由造执行体那一处按内核缺省给一次，没有第二条来路会让它变。
   *
   * 活物表里那一格是 **promise**：还没装起来的那一段就等它一下（`config.update` 本来在异步路上，
   * 而「写完之后活物身上已经是新值」要的是这一刻的事实，不能推给 `then`）；装不起来的那一段没有
   * 执行体可赋（`wake` 里那个 `catch` 会把它摘掉），跳过它。
   */
  async applyInterruptStrategies(): Promise<number> {
    let applied = 0;
    for (const [id, live] of this.live) {
      // 那一段没装起来（装配失败、还没来得及摘）：没有 agent 可赋，跳过。这一趟要走过整张表，
      // 因此不给 `what` —— 报在这里就是一段会话一行同一个原因
      const session = await this.liveIfAssembled(id, live);
      if (session === undefined) continue;
      // 每一项按**它自己所属那个项目**那一层现读：一次写入只改了其中一层，其余几段读到的是它们那一层
      // 合成出来的值（`TRD.md` §18：同一台宿主几个项目并行，各读各的那一份）
      const row = this.row(id);
      if (row === undefined) continue;
      const strategies = (await this.app.settings.forWorkspace(row.workspaceId)).interruptStrategies();
      session.agent.abortedMessageStrategy = strategies.message;
      session.agent.abortedToolRoundStrategy = strategies.toolRound;
      applied += 1;
    }
    return applied;
  }

  /**
   * 把一个项目里**活着的**会话按盘上现状重装一遍：换掉它们手上那几把工具，别的一动都不动。
   *
   * 这是 `TRD.md` §5.4 那一句的核心那一半：「刷新之后重装活着的会话是核心行为，不是插件：否则 `reload`
   * 只对『下一次唤醒』有效，而那一次可能永远不来。」刷新（`workspace.reload`）换掉的是这个项目的
   * 发现结果，而活着的执行体手上还握着上一次装配出来的那几把 —— 不重装，用户在 `tools/` 里新写的脚本
   * 对一段长会话永远看不见。
   *
   * 换的方式是**原地更新那个数组**（`splice`），不是换一个新的执行体：
   * - 身份不动：会话 id、历史、队列、两道闸、门与簿子都还长在同一个对象上；
   * - 正在跑的那一轮不受影响：内核在发请求那一刻把 `tools` 映射成线上一份，在调工具那一刻按名字现查
   *   —— 这一拍之后的下一次请求/下一次工具调用看到的是新的那一份，这就是「刷新」该有的粒度；
   * - 装配失败的那一段跳过（它本来就没有 agent），不因为一段坏掉连累其余几段。
   *
   * 交回重装了几段：调用方（`workspace.reload` 与自动刷新那一档）拿它写进自己的那份账里 —— 线上
   * `workspace.reload` 的出参是冻结的，所以那个数只进事件与日志，不进回执。
   */
  async reassemble(workspaceId?: string): Promise<number> {
    let seated = 0;
    for (const [id, live] of this.live) {
      const row = this.row(id);
      // 行没了（刚被删）或不是这个项目的：这一趟与它无关
      if (row === undefined) continue;
      if (workspaceId !== undefined && row.workspaceId !== workspaceId) continue;
      const session = await this.liveIfAssembled(id, live);
      if (session === undefined) continue;
      const workspace = await this.app.workspaces.open(row.workspaceId);
      // 重装这一趟也把项目那一份设置现读一遍：装配出来的那几把工具按它取输出上限（`TRD.md` §18）
      await this.app.settings.forWorkspace(row.workspaceId);
      // 模型用执行体上正握着的那一台：重装工具不该顺手把模型也换掉（换模型是 `setModel` 那一条）
      const assembly = workspace.assembly(this.assemblyRequest(row, session.agent.model));
      session.agent.tools.splice(0, session.agent.tools.length, ...assembly.tools);
      // 换完之后拿 live 那一份与已告知那一份比：有差就往后追一条消息，`told` 前移；没差就不说话
      this.tellToolChanges(session);
      seated += 1;
    }
    return seated;
  }

  /**
   * 停宿主那一刻：把**每一段活着**的会话收尾（`abort` → `kill`），有上界，交回没等到的那几段 id。
   *
   * 补的是旧版 `stop()` 里那一步（`reference/agents/packages/host/src/app.ts:748-800`：先
   * `runtime.close()` 把每一段活着的 Agent 都 kill 掉，再断连接、关库）。本仓 `App.stop()` 此前只有
   * 一句 `disconnectAll()`、一段会话都不碰，后果是停机那一轮如果正在跑，它更早的落库只发生在
   * 「定稿」那一拍（`Session.attach()` 的 `message-finished`）；进程一退，库里那条 assistant 还是空
   * 的/旧的 —— 重启之后用户看到的是「那半截回答丢了」。
   *
   * 次序（每一段都走一遍，见 {@link settleOne}）：先 `abort()` 让在途那一轮落成 `abort` 并写进库
   * → 再 `kill({ keepQueue: true })` 硬着陆 → 最后等它真的拆干净。`kill()` 自己也会中断在途，但它同时
   * 把活物丢掉：先 abort 是把「那一轮先落成一条事实」排在「拆」之前，两件事就不会挤在同一拍里互相
   * 盖掉。
   *
   * **排队区在这一条路上一条都不删**（`keepQueue`，旧版 `observer.ts` 的 `goingDown` 同一格）：停在途
   * 那一轮并让它落成 `abort`，这不是「这些 InboxEntry 作废」—— 它们一条都没作废，下次打开还要接着等
   * （ACCEPTANCE 1.18：关掉宿主再打开，记忆与还没被取走的排队条目都还在）。用户主动关掉某一段
   * （`session.close`）走的仍是 `kill()` 的默认那一支，那里照旧清空排队区（ACCEPTANCE 2.10）。
   * 下一次唤醒时那几行由 `Session.restoreQueued()` 按 id 清一遍：正文已经在历史里的销掉，剩下的放回
   * 队列，末尾还欠一轮就在内存里叫一轮。
   *
   * 上界是 {@link SESSION_SETTLE_BOUND_MS}：过了就放手、记一句、把那几段的 id 交回去。停机这条路
   * 不许被一段会话拖住 —— 一段执行体卡在「kill 之后仍旧不响应」时，`onClosed` 永远不来，等下去就是
   * 整台宿主永远退不出去。
   *
   * 幂等：`live` 表里没有的那一段什么都不做；已经被别处拆掉的那一段（`kill()` 会 `forget`）同样
   * 直接跳过。`App.stop()` 那一层还有一道「这一趟只跑一次」。
   */
  async closeAll(): Promise<readonly string[]> {
    // 快照：`kill()` 会 `forget`，边走边读这张表会漏掉一半
    const ids = [...this.live.keys()];
    if (ids.length === 0) return [];

    const finished = new Set<string>();
    const closing = Promise.all(
      ids.map(async (id) => {
        try {
          await this.settleOne(id);
        } catch (cause) {
          // 一段收不干净不许把别的几段一起拖下水：这一条说的是「这一段没成」，不是「这一趟没成」
          this.app.log.error(`Session "${id}" did not settle on shutdown: ${describe(cause)}`);
        } finally {
          finished.add(id);
        }
      }),
    );
    if (await within(closing, SESSION_SETTLE_BOUND_MS)) return [];

    const abandoned = ids.filter((id) => !finished.has(id));
    this.app.log.error(
      `[shutdown] ${abandoned.length} live session(s) did not settle within ${SESSION_SETTLE_BOUND_MS} ms, abandoning them so that the host can exit: ${abandoned.join(", ")}`,
    );
    return abandoned;
  }

  /**
   * 一段会话收尾的三步：中止在途 → 硬着陆 → 等它真的拆干净。
   *
   * 与 `killAndWait()` 同一手（那一段的两段话把「先挂 `onClosed` 再 `kill`」与「为什么要等」说清了），
   * 两处不同：一是多一句 `agent.abort()`（理由见 {@link closeAll} 的次序那一段），二是给它
   * `keepQueue: true` —— 停机一趟库里那几行排队条目一条都不删（理由同上：「关掉」不是「杀死那一
   * 段」）。作废与不作废只在 `Session.kill()` 那一行里分，这里只交那一格。
   * 装不起来的那一段（`wake` 那一步就失败了）没有执行体可收，把它从活物表里摘掉就走。
   */
  private async settleOne(id: string): Promise<void> {
    const live = this.live.get(id);
    if (live === undefined) return;
    const session = await this.liveIfAssembled(id, live);
    if (session === undefined) {
      // 只摘我自己等到的这一格：等它的这一段里又有人唤醒了一次同一段的话，表里已经是新那一次的
      // promise，摘掉它等于凭空抹掉一个仍在跑的装配（判据与 `wake()` 那个 catch 同一句）
      if (this.live.get(id) === live) this.forget(id);
      return;
    }
    // ① 在途那一轮落成 `abort`：`message-finished` 由 `attach()` 那一条订阅写进库（出厂 `keep`
    //    把半截正文留在历史里，那正是「重启之后还看得到它」的那一份）
    session.agent.abort();
    // ② 硬着陆 + ③ 等它收干净（`killAndWait()` 做的是这两步）。
    //    `keepQueue` 是停机与杀死的那一格区别：排队区留着，下次唤醒照 `restore()` 放回队列
    await session.killAndWait({ keepQueue: true });
  }

  /**
   * 造一个活物：解析模型、把这个目录装一遍、造执行体、装回历史，最后起内核那一趟外循环。
   * 装配是每次唤醒现算的一个值：模型的事实、定义上那两列、形态看血缘。
   *
   * 七步的先后是这一段的全部要点，换一步都会错：
   * ① 两种东西先装上：核心路径那几颗（素材出网，见下面）与插件中间件那一折（`app.pipelines` 里
   *    按阶段登记的链）—— 晚于起跑的话，第一批取件已经在没有钩子的状态下跑完了；
   * ② 历史逐条 `append`、③ 还没被取走的那几条 `restore` 回队列 —— 记忆先就位，不会有一批在
   *    「历史的权威份还在库里」的时候被取走；这一段记得什么全在 ② 那一份里（头部那几条提示词也在），
   *    造执行体那一刻记忆是空的，一个字节也不现铺；
   * ④ 挂上所有订阅 —— 排在 ② 之前的话，装载历史会对着还没有客户端的状态推一遍 `user_message`；
   *    订阅只观察，一拍都不驱动；
   * ⑤ 挂上上行汇报（`idle` 那一拍把这一轮那条回答投给创建它的那段会话，见 {@link reportAnswer}）
   *    —— 同样排在起跑之前，理由同 ④（`idle` 是「这一批真的跑完了」那个时刻，订阅它不驱动任何一拍）；
   * ⑥ 重装要关回去的那两道闸（`SessionGates`，只有 `restart()` 会交进来）；
   * ⑦ `agent.start()` 一次，**不 await**：那一趟外循环（取件与收口）到这个会话终结才 resolve，
   *    等它等于把唤醒堵在整段会话上。
   *
   * 插件只有这一处装（`agent.use`）：装第二个地方，同一个 agent 上就有两套钩子各判各的。
   * 这里装的两样是两种东西：素材出网是**核心路径**（`§6.5`：不装就坏），插件那一折是插件们登记的
   * 中间件（`§6.1` 的第一个口）。插件中间件不在这里逐个列——它们是各自 `install` 里登记上去的，
   * 这一页只负责把那一折挂上（见下面 ① 之二、① 之三）。
   * 装填在登记进 live 之前跑完：await 拿到这一段的地方看到的一定是装好的那一个。
   *
   * **头部不进这里**：这条定义里的提示词不在唤醒时现读、也不在这里现铺 —— 它们是这一段历史开头的
   * 那几条（建会话那一刻就落库了，`Sessions.create`），于是 ② 装回来的那一份里就已经带着它们，
   * 次序也是库里那一个（先提示词、后一段一段的对话）。在这里现铺一份，就是把这一段会话的头重新
   * 交给「那份定义文件此刻的内容」——那正是被拆掉的那一件事。
   */
  private async bootstrap(id: string, row: SessionRow, options?: WakeOptions): Promise<Session> {
    /*
     * 先把这一段指名的那一条定义现读一遍：接下来那几格（权限、`modelId` 那一级）按它算。
     *
     * **只为了那几格**：提示词不从这儿拿（它在历史里，见上面那一段）。权限手改之后关掉再唤醒还是
     * 要生效的（那不是历史，是这一段此刻能做什么），所以这一步留着；它把表里这一条换成盘上此刻
     * 那一份，后面 `assemblyRequest` 的 `definitions.get` 读的就是它。
     *
     * 只读**一条**（`Definitions.refresh`）：本仓的定义表是启动读一次建起来的，手改盘上那一份要有人
     * 再读一遍才看得见；而旧版每一次唤醒都只读那一个文件 —— `materialsFor` 里那次
     * `definitions.get()` 落到
     * `reference/agents/packages/host/src/modules/config/agents.ts:64-68` 的 `repository.read(id)`，
     * 那就是一次 `readFile`。
     *
     * 为什么不是整目录重读一遍（`Definitions.load()`）：那会替**别的**会话做主 —— 目录里任何一条
     * 此刻读不出来（用户正在编辑器里改、文件写了一半），它就从这个表里消失，而它的会话下一次唤醒
     * 按「定义不在」处置：权限变 `DENY_ALL`，而它的记忆里那几段提示词照旧还在，界面上一切正常。
     * 只读这一条，坏文件的影响面就落在正用它的那一段。
     */
    await this.app.definitions.refresh(row.agentId);
    // 项目那一份设置（`<项目>/.ai-zen/settings.json`）这一趟现读一遍：这一段会话这一趟要读的每一格
    // （中断策略、默认项、装配出来的那几把工具的输出上限）都按它合成（`TRD.md` §18）。文件不在就是
    // 没有这一层 —— 不建、也不报错，读到的只是数据根那一份
    await this.app.settings.forWorkspace(row.workspaceId);
    const resolved = this.pickModel({
      sessionModelId: row.modelId,
      // 行上那一格就是这一段会话的档位（null = 跟随定义，于是 `params` 里不放这一格）
      sessionThinkingLevel: row.thinkingLevel,
      // 出网标识：一段会话一串，跨重启不变（旧版 `AgentRuntime.assemble` 给的也是会话 id，
      // `reference/.../runtime/AgentRuntime.ts:645`）。端点声明了 `providerSessionHeader` 时它才出去
      providerSessionId: id,
      // 第三级（`defaultModel`）按这个项目那一层合成
      settings: this.app.settings.scoped({ workspaceId: row.workspaceId }),
    });
    const workspace = await this.app.workspaces.open(row.workspaceId);
    const assembly = workspace.assembly(this.assemblyRequest(row, resolved.model));
    // 工具那两格（冻结份 / 已告知份）：没有就这一刻定下 —— 发出去的那一份就是当趟装配
    const frozen = this.sessionToolsOf(id, assembly.tools);
    const session = new Session(
      {
        sessions: this,
        store: this.app.store,
        assets: this.app.assets,
        config: this.app.config,
        settings: this.app.settings,
        // 行过线时要抬的那几格由模块认领（`app/rows`）：这一格给的是登记表本身，不是算好的结果
        rows: this.app.rows,
        // 总线：这一段身上发生的事由 `attach()` 那几折翻成根上的名字
        events: this.app.events,
        clock: this.app.clock,
        ids: this.app.ids,
        log: this.app.log,
      },
      id,
      resolved.model,
      // 参数与模型同一次解析、同一个出口：解析出来什么，执行体第一轮请求就带什么
      resolved.params,
      assembly.tools,
      frozen.sent,
    );
    // ① 之二 素材出网：每一轮请求发出去之前，把历史里的素材块换成本轮模型认的形状。
    // 它是**核心路径**（`§6.5`：不装就坏的那一档），所以直接挂在执行体上，不进插件那一折。
    // 与硬线的次序：硬线今天是插件（`plugins/guard`）挂进 `app.pipelines` 的那一道，而这一折在
    // ① 之三 才装上来 —— 于是**素材出网先跑、硬线后判**（旧版相反：护栏先挂、`AssetTransportPlugin`
    // 最后）。行为没有差别：硬线判的是阈值与 `agent.messages` 上的用量，素材出网改的是本轮请求体的
    // 副本，两者不互相影响；代价只有一条 —— 撞线那一轮会白读一遍字节、白编一遍 base64
    //（写在 `plugins/guard/Guard.ts` 的文件头）。反方向没有对称的代价：这一颗永远不返回判决，
    // 挂在硬线前面也挡不住它
    session.agent.use(assetTransportHooks(this.app));
    // ① 之三 插件中间件：`app.pipelines` 里按阶段登记的链折成一份内核钩子（`TRD.md` §6.2，
    // 折法在 `app/Pipelines.ts` 的 `hooks()`）。它排在核心那几颗**之后**：`dispatchHook` 遇到第一次
    // 拒绝就停，所以核心那几道（素材出网这类「不装就坏」的步骤）先跑完，插件那一折再进来 ——
    // 排序的判据是「谁不许被谁绕过」，不是「谁更重要」。
    //
    // 硬线（`plugins/guard`）、自动交接（`plugins/handoff` 的 `idle` 那一档）与交接门（同一颗的
    // `toolStart` 等几档）都在这一折里，**同一折内的先后由插件 `install` 里 `use` 的次序定**。
    // 交接这一模块的三个口（行扩展格、模块服务、四条过程）也是那一颗装的 —— 这一页里一个交接的名字
    // 都不出现（§9 末句），把这一模块拿掉，这一段照样装配、只是不长那三格、也没有门与自动交接
    session.agent.use(this.app.pipelines.hooks());
    // ② 历史整段按序装回，③ 还没被取走的那几条放回队列
    //（重装那一条路只装历史：队列由 `restart()` 自己按手里那一份放回）
    if (options?.queue === "caller") session.restoreHistory();
    else session.restore();
    // ④ 订阅（只观察）：排在装历史之后，装载那几条不推给还不存在的客户端
    session.attach();
    // 上一次告诉过那一份之后工具又变了的（睡着那段期间 reload 过、或老会话头一趟），在这里补一句。
    // 排在 `restore` 之后：`restoreQueued` 末尾那一判算的是库里那段历史，不能拿这条宿主注入的话语去
    // 充一句「用户在等回答」（`owesRound` 那一处）。也没差就不说话
    this.tellToolChanges(session);
    // ⑤ 上行汇报：这一段每说完一段话，把这一轮那条回答投给开它的那段会话
    //（订阅只观察，一拍都不驱动；挂在 `idle` 上是因为它就是「这一批真的跑完了」那个时刻）
    session.agent.on("idle", () => this.reportAnswer(session));
    // ⑥ 起跑之前先把两道闸按重装那一刻的样子关上（见 `SessionGates`）：外循环在起步后的第一拍就
    // 把第一批取走了，晚一步就成了一段「按了暂停却自己跑起来」的会话。平唤醒不给这一格
    const gates = options?.gates;
    if (gates !== undefined) {
      if (gates.outputPaused) session.agent.pauseInboxOutput();
      if (gates.inputPaused) session.agent.pauseInboxInput();
    }
    // ⑦ 外循环起一次；返回的 promise 到终结才 resolve，这里不等它
    void session.agent.start();
    // 「这一段活着了」也是列表页要看见的一格（视图上的 `alive`）：它从装配成功这一刻起变成 true，而
    // 这一格不经过行写口。叫在这一句之后（`start()` 不等它，起跑是后台那一趟）：那一片的行是发片时
    // 现读的（`session/watch.ts`），读到的一定是装好的这一段；而「跑起来」那一格由 `working` 那条
    // 订阅另叫一声（`Session.attach()`），同一拍里两片说的是不同的事，不重复
    this.noteRuntime(id);
    return session;
  }

  /**
   * 把一段子会话刚说完的那一段话投给创建它的那段会话 —— 整个模型里唯一一条由宿主发起的上行投递。
   *
   * 为什么会有这条回话：一段被别的会话开出来的会话，它的收件人是**开它的那一段**（`lineage`；最上面
   * 那段会话没有创建者，它的收件人是人，也就是屏幕）。中间没有第二个人去取，于是「它说完了」这件事得
   * 由宿主送到——旧版真跑过（`reference/agents/packages/sdk/src/runtime/AgentRuntime.ts:453`，挂同一条
   * 事实流上：`:290` 那一句 `if (fact.type === "idle") this.reportAnswer(fact.sessionId)`），今天按
   * `dev-docs/prd/00-frame.md` 硬规矩 1「旧版需求只认两件事：代码里真跑，或 docs/zh 明写」是存量行为。
   *
   * 它不看这条回答原本回复谁：一段会话的每句话都是对它的上级说的。因此「记得汇报」不依赖对子会话
   * 提出任何要求，它记不记得都不影响这句话能否送到。**投递本身不看关系**（硬规矩 6）：这条路不挡
   * 谁给谁投，也不给谁发通行证，它只是把「这一段说给它的开者」那一次送达做掉。
   *
   * 四种情况不报：这一段的行已经不在了（删了）；它不是子会话（`lineage === null`）；这一轮没有文本
   * 回答（只调了工具）；这条回答已经投过（见 {@link reported}）。投不出去只有一种：创建它的那一段
   * 不在了（没被唤醒，或者已经销毁）—— 那是唯一允许丢一条回答的情形，因为读它的人不存在，所以
   * **只记一行日志、不抛**。
   *
   * 转发原文，不截断、不加包装：上级需要的就是它说了什么，而「谁说的」已经在来源里标明
   * （`{ kind: "agent", label }`，见 {@link post}）。
   */
  private reportAnswer(session: Session): void {
    const owner = this.row(session.id)?.lineage;
    if (owner === undefined || owner === null) return;

    const answer = lastAssistantAnswer(session.agent.messages);
    if (answer === null) return;
    // 先记再投：投递是异步的，若在投出去之后再记，两条 `idle` 挨得很近时会把同一段回答投两遍
    if (this.reported.has(answer.id)) return;
    this.reported.add(answer.id);

    void this.post({ from: session.id, to: owner, content: answer.text })
      .then((sent) => {
        if (sent.ok) return;
        // 投不出去只有一种：上级不在（没被唤醒，或者已经销毁）。这是唯一允许丢弃一条回答的
        // 情况，因为读它的人不存在
        this.app.log.warn(
          `An answer of session "${session.id}" was not delivered to its owner "${owner}": ${sent.reason}`,
        );
      })
      // 投递过程本身出错（比如读名字时存储报错）：这条路径没有人等结果，不接住会成为一个未处理的
      // rejection，进而把进程带走
      .catch((cause: unknown) => {
        this.app.log.warn(
          `An answer of session "${session.id}" could not be posted: ${describe(cause)}`,
        );
      });
  }

  /**
   * 这一段会话的工具那两格（`{ sent, told }`，见 `session/tools.ts`）：**库里没有就这一刻定**。
   *
   * 定下来的是当趟装配 —— 这一段会话发出去的第一份 `tools` 就是它（`Session` 把 `sent` 交给内核，
   * 内核每一趟请求照它拼）。为什么定在这一刻而不是 `create()`：建行那一步是同步的、手里没有装配
   *（装配要 `workspaces.open` 那一趟异步），而它定的那一份本来也是「第一次发请求那一份」——
   * 建完还没唤醒就改盘上工具的那种会话，第一次请求发的就该是改完之后那一份（那时一个字节都还没发过）。
   *
   * 有就原样交回：一个字节都不重写 —— `sent` 是历史（改了就是撞硬规矩 9），`told` 是游标
   *（重写了就要么重复告知、要么漏告知）。
   */
  private sessionToolsOf(sessionId: string, live: readonly Tool[]): SessionTools {
    const known = this.app.store.sessionTools.get(sessionId);
    if (known !== undefined) return known;
    const first: SessionTools = { sent: toolsRecordOf(live), told: toolsRecordOf(live) };
    this.app.store.sessionTools.put(sessionId, first);
    return first;
  }

  /**
   * 手上那一份（`agent.tools`，随重装换）与**已告知那一份**（`told`）比一次：有差就往后追一条消息，
   * `told` 前移到 live；没差就不说话（同一件事只说一次）。
   *
   * 两处调：`bootstrap`（睡着那段期间 reload 过 —— 这句话没人说过）与 `reassemble`（活着的时候换的）。
   * 两处走同一份实现：分两份写，迟早一处说了一处不说。
   *
   * 次序三件：先把那一行写进库（历史是权威：库里没有它，下一次唤醒就装不回来，而 `told` 已经前移，
   * 这句告知就永远不会再说一遍）→ 再 `append` 进记忆（订阅者看见、下一趟请求带上它）→ 最后才前移
   * 游标。不显式写库不行：`attach()` 那一处落库只放行助手与工具结果（`landsInLedger`），注入的消息各有
   * 各的写口，这一条就是它那一个（与头部那几条、记忆那一条同一处置）。
   */
  private tellToolChanges(session: Session): void {
    const record = this.sessionToolsOf(session.id, session.agent.tools);
    const live = toolsRecordOf(session.agent.tools);
    const diff = diffTools(record.told, live);
    if (diff === undefined) return;
    const message = toolsChangedMessage(diff);
    this.app.store.sessionMessages.upsert(session.id, message);
    session.agent.append(message);
    this.app.store.sessionTools.put(session.id, { sent: record.sent, told: live });
  }

  /**
   * 这一段会话该按什么装配：模型的事实、定义上写的那两列、形态看血缘。
   * 定义认不出来时按一个都不放行（`DENY_ALL`）—— 一段没有助手的会话不该带着别人的能力。
   */
  private assemblyRequest(row: SessionRow, model: Model): AssemblyRequest {
    const definition = this.app.definitions.get(row.agentId);
    return {
      model: model.declaration,
      permissions: definition?.permissions ?? DENY_ALL,
      shape: row.lineage === null ? "human" : "child",
    };
  }

  /**
   * 这一段会话的能力报告：同一段会话装配一遍，把没装上的那些拒因交出去。
   * 它是给「我放了技能为什么看不见」这一个问题用的，不进打开会话时那份快照。
   * 这里会出什么错：另写一遍筛法，报告说的跟真正装上的那份不是同一件东西。
   */
  async diagnostics(id: string): Promise<readonly Rejection[]> {
    const row = this.row(id);
    if (row === undefined) {
      throw new HostError(
        "not-found",
        "session-missing",
        `读不出会话「${id}」的能力报告：库上没有这一行`,
        { entity: "session", sessionId: id },
      );
    }
    const model = this.pickModel({
      sessionModelId: row.modelId,
      providerSessionId: id,
      settings: this.app.settings.scoped({ workspaceId: row.workspaceId }),
    }).model;
    const workspace = await this.app.workspaces.open(row.workspaceId);
    // 诊断也按这个项目那一层合成：报告里那几把工具与真正装上的那一份必须是同一件事
    await this.app.settings.forWorkspace(row.workspaceId);
    return workspace.assembly(this.assemblyRequest(row, model)).report;
  }

  /**
   * 撤回到某一条自己说过的话之前：那一条与它之后的全部消息硬删，交回那一条的正文与删掉的条数。
   *
   * 三道门先过：会话不在（或没唤醒）就没什么可撤的，这里不叫醒它；跑着的时候记忆正在被写，等这一轮
   * 跑完再说；队列里还压着话时那几句还没被取走，撤了之后它们会在一段已经作废的对话上开跑。
   * 装配没成的那一段与「没唤醒」同一处置：它此刻没有 agent，内存里那一份无从撤起（库照旧不动），
   * 报的也还是「它没在跑，先唤醒它」—— 装配的错另记一行，不顶替这一句（客户端拿着一次模型解析
   * 失败会去查配置，而它该做的只是唤醒这一段）。
   * 两种忙各自报一个 `reason`：客户端对它们的下一步不一样 —— 一个等这一轮跑完，一个先决定压着的
   * 那几句要不要。
   * 内存那一份是权威：先截内存（`agent.rewind`），库里的账跟着那一次删走 —— 会话层挂着
   * `message-removed` 的订阅（`Session.attach()`），**删库与推那一片只有那一处**。删库失败只记一句，
   * 绝不把内存回滚成半截 —— 已经删掉的那几条回不来了，回滚只会让同一条消息在内存与库里各留一半。
   * 判据全在会话域：内核的 `rewind()` 只管删记忆，它不判这一刻能不能撤（跑着没有、队列里压着没有
   * 都是会话的词），也不检查那一条是谁说的。
   * `agent.rewind` 会逐条发 `message-removed`，会话层那条订阅逐条删库、把挨着的那几条攒成一段报一片；
   * 这里自己再删一次、再推一片就成了两条路各删一遍、各推一遍 —— 一件事只留一条路。
   * 素材不留在库里当孤儿：删之前按**正文**把那几条引用到的素材 id 收起来，删完之后交给
   * `releaseAssets` 逐个判「还剩不剩引用」，**归零的才真删**（同一张图可能被另一段会话用着）。
   * 收的只是被撤掉的那几条，不扫整段会话：还活着的那几条自有它们自己的引用，扫了是白扫。
   * 这一步既不走线上回执也不发事件（旧版同一处：`reference/agents/packages/host/src/modules/session/rewind.ts:133-135`）——
   * 删素材不是线上那一片的事，推回执只会多一条客户端看不懂的片。
   * 这里会出什么错：先删库再删内存，库删成功而内存抛错时，活着的这一段还在接着答一段库里
   * 已经没了的对话；或者反过来先删素材再删消息，那一刻消息还在、引用没归零，什么都不删，
   * 删完消息之后就再没有谁记得问过一遍。
   */
  async rewind(id: string, messageId: string): Promise<Rewound> {
    const live = this.live.get(id);
    // 装配没成的那一段与「没唤醒」合成同一个 `undefined`（理由见这一段的注释）：下面那一句报的
    // 因此仍是「它没在跑」，装配的错由 `liveIfAssembled` 另记一行
    const session =
      this.row(id) === undefined || live === undefined
        ? undefined
        : await this.liveIfAssembled(
            id,
            live,
            "its history cannot be rewound (there is no agent holding it)",
          );
    if (session === undefined) {
      throw new HostError(
        "not-found",
        "session-missing",
        `会话「${id}」撤回不了：这一段没有在跑，先叫醒它`,
        { entity: "session", sessionId: id },
      );
    }
    const agent = session.agent;
    // 排队条数现读内核那一格（不在这里数、不存第二份）：线上那一格仍叫 `queued`
    const queued = agent.inboxSize;
    if (queued > 0) {
      throw new HostError(
        "busy",
        "busy",
        `会话「${id}」撤回不了：还有 ${queued} 条消息排着队没跑，等它们跑完或者清掉排队区`,
        { entity: "session", sessionId: id, reason: "pending" },
      );
    }
    if (agent.state === "working") {
      throw new HostError("busy", "busy", `会话「${id}」撤回不了：这一轮还在跑，等它停下来`, {
        entity: "session",
        sessionId: id,
        reason: "working",
      });
    }

    // 要判「是不是用户说的」，得先在手边找到这一条：所以「不在历史里」这一支实际先发生
    const at = agent.messages.findIndex((message) => message.id === messageId);
    const target = at < 0 ? undefined : agent.messages[at];
    if (target === undefined) {
      throw new HostError(
        "not-found",
        "message-missing",
        `会话「${id}」撤回不了：它的历史里没有 id 为「${messageId}」的消息`,
        { entity: "message", sessionId: id, messageId },
      );
    }
    if (target.role !== "user") {
      throw new HostError(
        "invalid-params",
        "input-invalid",
        `会话「${id}」撤回不了：消息「${messageId}」是 ${target.role} 消息，撤回点只能是用户说的那一句`,
        { entity: "message", sessionId: id, messageId, field: "messageId" },
      );
    }

    // 正文原样交回去（字符串就是字符串，段数组就是段数组）：客户端拿去回填输入框，与历史里那一条
    // 应当逐字相同。撤回点一定是用户说的那一句，而投递口判过「空正文不算一条消息」
    //（`assertDeliverable`），所以这一格在用户消息上一定在；真缺了（更早的写入方、别人的库）就交回
    // 空串，不让这一趟在消息已经删完之后才爆一次形状错。
    const content = target.content ?? "";
    // 素材 id 必须在删之前按正文收：那几条消息一没，再问「这一段引用过什么」就只剩空。
    // 只收被撤掉的那几条（`at` 起，内核 `rewind` 的 `splice(at)` 删的就是这一段），不扫整段会话
    const doomed = assetIdsIn(agent.messages.slice(at));
    // 删的是记忆本身（内核就地 `splice`），交回的是被删掉的那几条；条数是它们自己的个数。
    // 库里那几行与线上那一片都由 `attach()` 里那一条订阅跟着删、跟着发：这一处再删一次就是两条路
    const removed = agent.rewind(messageId).length;
    // 删完之后才判「还剩不剩引用」：消息行要真的没了，别处那一判才归零；归零的才真删，
    // 同一张图可能还被另一段会话用着 —— 这一判断只有 `releaseAssets` 一处实现
    await this.releaseAssets(doomed);
    return { content, removed };
  }

  /**
   * 删之前先读代价：几条消息、几份素材。会话不在就是 `not-found` —— 没有哪一段能算出代价。
   * 这里会出什么错：拿内存那一份算，正在跑的那一轮多一条还没定稿的回话；或者猜一个素材数，
   * 用户在确认框上看到的数字与删完对不上。
   */
  async cost(id: string): Promise<SessionCost> {
    const row = this.row(id);
    if (row === undefined) {
      throw new HostError(
        "not-found",
        "session-missing",
        `算不出会话「${id}」要删的代价：库上没有这一行`,
        { entity: "session", sessionId: id },
      );
    }
    const rows = this.app.store.sessionMessages.listBySession(id);
    // 装配没成的那一段与「没有活物」同一份代价：库里那几行照样数得到，活物身上那一份读不到
    const live = this.live.get(id);
    const session = live === undefined ? undefined : await this.liveIfAssembled(id, live);
    // 条数计的是账上那几行；素材要看活物身上那一份 —— 工具结果里的图不入库（见 referencedAssets）
    const assets = this.referencedAssets(id, rows, session);
    return { messages: rows.length, assets: assets.size };
  }

  /**
   * 这一段引用到的素材 id。有活物时把它身上那一份也算进去：图片块通常落在一条工具结果上，
   * 而工具消息不入账 —— 只看库的话，「这一段用过哪些素材」永远数成 0。
   * 没有活物时只有库那一份（重启之后工具结果本来就没了）。
   *
   * 装配没成的那一段由调用方交 `undefined`（它们各自用 `liveIfAssembled` 等一次活物，那一段的
   * 装配错因此只在调用方那一处说一次），这里按「没有活物」算：库里那一份照样数得到。
   * 这个函数因此是同步的：等活物那一拍不在它里面 —— 它有三个读者（删之前数素材、读代价、扫引用），
   * 一次删会话会走进来两遍，报在这里就是两行同一个原因。
   */
  private referencedAssets(
    id: string,
    rows: readonly MessageRow[],
    session: Session | undefined,
  ): Set<string> {
    const ids = assetIdsIn(rows);
    if (session === undefined) return ids;
    for (const message of session.agent.messages) {
      for (const block of blocksOf(message.content)) {
        if (block.type === "image") ids.add(block.assetId);
      }
    }
    return ids;
  }

  /**
   * 硬删一段会话：先杀活物，再把三本账划掉。会话不存在也算成功，三个计数都是 0 —— 重试一次
   * 与真的删掉一次在调用方眼里是同一件事。
   * 计数在动手之前取：排队账一清就数不出来了。
   * 活物那一格等一次就够（`liveIfAssembled`）：装配没成的那一段没有活物可杀，这一趟照删、三个计数
   * 照报，装配的错另记一行（它说的是「哪一段没装起来、为什么」，不是「删失败」）。
   * 这里会出什么错：先删行再杀活物，那一段执行还在跑、库里已经没有它的行，投递与收尾都找不到
   * 自己；或者只删行不删账，那几行消息成了永远查不到的孤儿；或者不接住活物那一格的 rejection，
   * 一次装配失败让这一次删除一行都没删、还回一个与「删」无关的错。删字节不在这里：素材引用归零
   * 之后由素材域自己扫，行与账先没了也不影响它。
   */
  async delete(id: string): Promise<DeletedSession> {
    const rows = this.app.store.sessionMessages.listBySession(id);
    const inbox = this.app.store.sessionInbox.listBySession(id).length;
    // 这一段正在交接就同时中止那一趟：它写的是这一段的东西（文档、交接态），段没了再让它跑完，
    // 收尾时会去叫一段已经不存在的会话。中止之后它的收尾自己会出交接态。
    this.cancelHandoff(id);
    // 挂在它上面的表单跟着没：表活在这一段名下，段没了就没有谁能答它（等答复的那一句解出
    // `undefined`，交接那一条路据此按「没人做决定」处置）。
    // 交接那一侧按会话记的那几格（问过没有、现在挂着哪一问、这一趟跑到哪）不在这里摘：那几格归交接
    // 这一模块（§9 的表格），它们跟着下面那一条 `session.removed` 走（`plugins/handoff` 的订阅）——
    // 这一页里不出现那一模块的名字（§9 末句）
    this.app.forms.forget(id);
    // 活物在这一处等一次，两个用途共用这一份：素材要在杀活物之前数（工具结果只活在它身上），
    // 杀也在它身上。
    // 装不起来的那一段没有活物可杀，这一趟照删：一次装配失败只该让那一次装配失败，不该让这次删除
    // 一行都不删、又回一个与「删」无关的错（修复前 `(await live).kill()` 抛在这里，三本账一行没动）。
    // 旧版这一处也是「没有就什么都不做」：`remove.ts:51` 那一句 `deps.runtime.kill(sessionId)` 是不带
    // promise 的同步调用，登记表里只有造好了的 Agent（`AgentRuntime.ts:607-618`、`:673`）
    const live = this.live.get(id);
    const session =
      live === undefined
        ? undefined
        : await this.liveIfAssembled(
            id,
            live,
            "its live agent cannot be killed before the rows go (the rows and both ledgers are deleted anyway)",
          );
    const referenced = this.referencedAssets(id, rows, session);
    if (session !== undefined) session.kill();
    this.app.store.sessionInbox.clear(id);
    this.app.store.sessionMessages.deleteBySession(id);
    // 工具那两格跟着会话走：段没了，那两份声明就没主了（它只有这一段会读）
    this.app.store.sessionTools.delete(id);
    // 通知跟行一起没：那几条挂在这一段名下，段没了就再没有谁读得到它们，也没法按会话清
    this.app.store.notices.clearBySession(id);
    // 上一行那次现读是「删之前还在不在」这一问的答案；这一趟要说的「没了」只对本来就在的那一段说
    const sessions = this.row(id) === undefined ? 0 : 1;
    // 删行这几句与上面那次 `kill()` 在同一个同步块里（中间一次 await 都没有）：`session.update` 那条流
    // 收尾那一片是**现读**这一行来分「关掉」还是「删掉」的（`updates.ts` 的 `endingFrame`）——
    // 中间让出一拍，那一片读到的是删之前那一行，删掉于是被报成「行还在、可以再唤醒」。
    this.app.store.sessions.delete(id);
    // 「这一行没了」两个出口各说各的一件：这一段自己那条流的收尾片（`endingFrame`，`session: null`）
    // 说给订了这一段的人，这一声说给看着整张表、没订任何一段的那几位（`session.watch` 那条流）。
    // 落在删之后：听众读一次 `row(id)` 的答案必须已经是「没有这一行」。
    if (sessions === 1) {
      this.announce(id, null);
      // 一条事实：这一段没了。叫在删之后（与上面那一句同一条次序）：听见这一声的人再读 `row(id)`
      // 得到的就是「没有这一行」
      emitFact(this.app.events, { name: "session.removed", sessionId: id });
    }
    // 这一批消息引用过的素材：别处还有一条指着它就不能删 —— 同一张图可能被另一段会话用着
    const assets = await this.releaseAssets(referenced);
    return { messages: rows.length, assets, inbox, sessions };
  }

  /**
   * 引用归零的素材才真删（行、字节、两处内存）：这一处是全仓唯一的素材删除路径。
   * 扫的是所有会话的消息 —— 今天没有「谁引用了这份素材」的反向索引，而账上那几组也就这几个问题；
   * 真到了扫不动的规模再加索引，那时它有第二个消费者了。
   * 这里会出什么错：删一段会话就把它的素材全删，同一张图在另一段里还是那一条消息的全部内容。
   */
  private async releaseAssets(candidates: ReadonlySet<string>): Promise<number> {
    if (candidates.size === 0) return 0;
    const stillUsed = new Set<string>();
    for (const session of this.app.store.sessions.list()) {
      // 装配没成的那一段按库里那一份算：它此刻没有记忆可读，而这一次扫描只是「别处是不是还指着
      // 这份素材」，读一眼的地方不报装配的错（原因在删那一处已经说过一次）
      const live = this.live.get(session.id);
      const settled = live === undefined ? undefined : await this.liveIfAssembled(session.id, live);
      const referenced = this.referencedAssets(
        session.id,
        this.app.store.sessionMessages.listBySession(session.id),
        settled,
      );
      for (const assetId of referenced) stillUsed.add(assetId);
    }
    let released = 0;
    for (const assetId of candidates) {
      if (stillUsed.has(assetId)) continue;
      this.app.assets.forget(assetId);
      released += 1;
    }
    // 交回真的删掉了几份：调用方要报「删这一段连带没了什么」，只有这里数得准
    return released;
  }

  /** 改一段不存在的会话不该静默成功：客户端会以为它改的是另一段 */
  private mustRow(id: string): SessionRow {
    const row = this.row(id);
    if (row === undefined) {
      throw new HostError("not-found", "session-missing", `改不了会话「${id}」：库上没有这一行`, {
        entity: "session",
        sessionId: id,
      });
    }
    return row;
  }

  /**
   * 这一段该用哪台模型：行上的覆盖 > 定义 > 全局默认，那一处只有 `resolveModel`。
   *
   * 解析不出来就是一次失败（`HostError` 说清缺的是哪一级）：这里不替任何一台模型说话 ——
   * 没有配置就报「没有配置」，不拿装配期注入的另一台顶上。
   */
  private pickModel(request: ModelRequest): ResolvedModel {
    return resolveModel(this.app, request);
  }
}

/**
 * 客户端给的那一段 system 的来源标签：界面与换手都按它认「这是客户端发的，不是谁说的话」。
 *
 * 与「记忆」（`session/memory.ts`）和「助手定义」（`session/prompt.ts`）各一格：换手时那两条头部
 * 提示词留在原会话里（`isPromptRow` 按标签认），而这一条不是那段历史的开场白 —— 标签长得一样
 * 就把它当成头部搬到存档会话里去了。
 */
const CLIENT_PROMPT_SOURCE_LABEL = "客户端提示词";

/**
 * 客户端那一段 system 落成一条消息（`session.create` / `session.resume` 的 `systemPrompt` 那一格）。
 *
 * 几格照用户级记忆那一条写（`memoryMessage`）：`role: system`（它本来就是一段系统提示词）、
 * `hidden`（宿主代客户端落的一条，不是谁说的话，界面上不画）、`status: completed`（缺着它内核
 * `visibleMessages()` 不放它进请求体）、来源标成客户端那一档。正文原样，一个字不改 —— 它进的是
 * 已经发出去的历史，改写就是破前缀缓存。
 */
function clientSystemPromptMessage(text: string): AgentNS.Message {
  return new Message({
    role: AgentNS.Role.System,
    content: text,
    status: AgentNS.MessageStatus.Completed,
    hidden: true,
    source: { kind: "system", label: CLIENT_PROMPT_SOURCE_LABEL },
  });
}

/**
 * 这一行上哪几格（`updatedAt` 不算）真的变了。
 *
 * 判这一格是因为 `touch()` 走同一条写路：一轮真的开跑时它只把 `updatedAt` 推到此刻，行上别的格子
 * 一个字不动。那一格不进任何一份视图的语义（列表排序读它，而它自己的变化不单独发片），替它发一片、
 * 报一条就是每一轮多一次「什么都没变」。
 *
 * 交回格名而不是一个布尔：片那一侧（`Sessions.announce`）只要「变了没有」，事实那一侧
 * （`session.changed`）要说清「改了哪几格」—— 订阅方据此决定重读哪一段，而不必从事件里再拿一份
 * 整行（那是同一件事的第二个形状）。两处问的是同一个算式。
 *
 * `ext` 那一袋按 JSON 比：它是一袋标量（交接那三格），两个袋子的写法都由认领方的 `fold` 给（这一侧
 * 写下去的就是「折出来那一份 + 要改的那几格」，`extBagWith`），键的次序稳定。比出来「其实没变」时报错
 * 了方向也只是多一片、多一条，收方按整行 / 按格名去读，值一个字不差。
 */
function changedCellsOf(before: SessionRow, after: SessionRow): string[] {
  const changed: string[] = [];
  if (before.name !== after.name) changed.push("name");
  if (before.nameSource !== after.nameSource) changed.push("nameSource");
  if (before.pinned !== after.pinned) changed.push("pinned");
  if (before.modelId !== after.modelId) changed.push("modelId");
  if (before.thinkingLevel !== after.thinkingLevel) changed.push("thinkingLevel");
  if (before.workspaceId !== after.workspaceId) changed.push("workspaceId");
  if (before.agentId !== after.agentId) changed.push("agentId");
  if (before.lineage !== after.lineage) changed.push("lineage");
  if (JSON.stringify(before.ext) !== JSON.stringify(after.ext)) changed.push("ext");
  return changed;
}

/**
 * 一段会话收尾的上界（毫秒）：`Sessions.closeAll()` 等一段会话最多等这么久。
 *
 * 为什么要有这一格：停机这条路不许被一段会话拖住。一段执行体在「`kill()` 之后仍旧不响应」（外循环
 * 停在一把不理 `abort` 的工具上，或者收尾那一拍里挂住了）时，`onClosed` 永远不来，等下去就是整台宿主
 * 永远退不出去。过了这个上界就放手、记一句，进程照退 —— 库里那一条的最后一拍已经落过了，剩下的只是
 * 拆。
 *
 * 1500 而不是更长：宿主那一侧收尾还有几步（停监听、清发现文件、关库），而拉起它的那些脚本在
 * SIGTERM 之后只肯等两秒（`scripts/vslice.mjs` 的 `stopHostHard`）。
 */
const SESSION_SETTLE_BOUND_MS = 1_500;

/**
 * 等 `work` 到一个上界：完成交回 `true`，过点交回 `false` 并放手（`work` 自己接着跑）。
 * 定时器在完成那一支清掉 —— 留着它，进程要多等这一个上界才退得出去。
 */
function within(work: Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const finish = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => resolve(false), ms);
    // 两边都收敛到 `finish`：这一等只回答「等到没有」，「为什么没成」由 `work` 自己接住
    work.then(finish, finish);
  });
}

/**
 * 建会话时模型解析不出来的那两类：它们是结构化拒绝，不是异常 —— 模型能据此改策略
 *（换 `modelId`，或者换一个绑了模型的 `agentId`），异常只会把这一步打断。
 * 判据是两个业务码，不是错误文本：`resolveModel` 三级都落空时抛的就是这两个。
 * 其余错误原样抛（存储写不进去不是「模型没解析出来」，冒充它只会把人引去改一个没坏的配置）。
 */
function unresolvedModel(cause: unknown): "model_unresolved" | undefined {
  if (!(cause instanceof HostError)) return undefined;
  return cause.code === "model-missing" || cause.code === "agent-missing"
    ? "model_unresolved"
    : undefined;
}

/**
 * 投递被当场拒掉的两种原因（判据与投递之间的竞态）：
 * - `input-paused` / `input_paused`：输入闸关着（会话层先判一次，内核那一层还可能在两步之间抛）；
 * - `closed`：那一个 agent 刚好被终结（`stop()` / `kill()` 动过）—— 对投递方与 `dead` 是同一件事。
 * 其余错误原样抛：那是真出了事，不该冒充一次业务拒绝（拒绝是结果，异常是不幸）。
 */
function refusalOf(cause: unknown): PeerSessionSendRejectReason | undefined {
  if (cause instanceof HostError) {
    return cause.code === "input-paused" ? "paused" : undefined;
  }
  if (!(cause instanceof AgentError)) return undefined;
  if (cause.code === "input_paused") return "paused";
  if (cause.code === "closed") return "dead";
  return undefined;
}
