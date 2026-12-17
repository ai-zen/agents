import { resolve } from "node:path";

import { Agent, AgentError, AgentNS, inboxEntryMessage, keepsAbortedAnswer } from "@ai-zen/agents-core";
import type {
  AbortedMessageStrategy,
  ChatParams,
  Model,
  Tool,
  ToolDeclaration,
} from "@ai-zen/agents-core";

import type { App } from "../app/App.js";
import { assetIdsOf } from "../asset/Assets.js";
import { emitFact } from "../app/events.js";
import { HostError } from "../link/hostError.js";
import type { InboxEntry, MessageRow } from "../store/Store.js";
import type { SessionRow } from "./records.js";
import { sessionViewOf } from "./records.js";
import { blocksOf, inboxEntriesOf, type SessionUpdate, type WireInboxEntry } from "./updates.js";

/**
 * 一段会话的活物：身份、它身上那个 agent，以及把 agent 身上发生的事记下来的那些订阅。
 * 消息与队列的账由它写：它同时握着 agent（真身）与 store（账）。
 *
 * 执行不在这里：取件与收口是内核那一趟外循环（`agent.start()` 一次，`Sessions.bootstrap` 里起），
 * 会话层只挂订阅看它身上发生了什么 —— 订阅只观察，一拍都不驱动。
 * 这里会出什么错：在会话层另起一趟「一条一条跑下去」的循环（两处同时取件，一起写 `messages`）；
 * 或者在这里存一份消息 / 队列副本，那两份从存下来的那一刻起就开始过期。
 *
 * `config` 在依赖里、不在构造参数里：中断策略那三格是**设置里的值**，不是这一段会话解析出来的事实
 * （`model` / `params` / `tools` 那三格是，它们每一段都不一样）。造执行体那一刻从设置现读一次
 * （`interruptStrategies()`）—— 读的是**这一段会话所属那个项目**那一层的合成结果（项目那一份 →
 * 数据根那一份 → 默认，见 `TRD.md` §18）；此后由 `Sessions.applyInterruptStrategies()` 在写设置那一刻
 * 就地赋到活物身上。两处读的都是设置那一域（`app.settings`），这里不存第二份快照。
 */
export type SessionDeps = Pick<
  App,
  "sessions" | "store" | "assets" | "config" | "settings" | "rows" | "events" | "clock" | "ids" | "log"
>;

/**
 * {@link Session.kill} 的那一格开关：这一段拆掉的时候，库里那几行**还没被取走**的排队条目怎么处置。
 *
 * 只有一格，因为要分的只有一件事 ——「这些 InboxEntry 作废」到底是不是这一拆的意思：
 * - 不给（用户按「关掉这一段」、`session.close`、删会话、换定义重装）：**作废**（ACCEPTANCE 2.10）。
 *   内存队列随执行体一起丢，库里那几行排队也一并删掉；
 * - `keepQueue`（**停机**，`Sessions.closeAll()` 这一条路）：**一条都不作废**。关掉宿主再打开，
 *   记忆与还没被取走的排队条目都还要在（ACCEPTANCE 1.18），下一次唤醒照 `Session.restore()`
 *   把它们放回队列。
 *
 * 旧版把这一格开关摆在上层（`reference/agents/packages/host/src/modules/agent/observer.ts:73` 的
 * `goingDown`，`reference/agents/packages/host/src/app.ts:770` 在 `runtime.close()` 之前拨它）：
 * `kill` 照旧清空队列、照旧报 `inboxCleared`，只是那个事实**不落库**。本仓摆在这一层，因为「清库」
 * 这个动作本身就在会话这一层 —— 旧版那一个 `if` 与这里这一个是同一件事，只是从「听见消息的那一处」
 * 挪到了「动手的那一处」。
 */
export interface KillOptions {
  /**
   * 保留排队区：拆的时候库里那几行排队条目一条都不删。**只有停机给这一格** —— 那几行一条都没作废，
   * 下次打开还要接着等。不给就是 `kill()` 本来的那一条语义：用户放弃的那几句从账上消失。
   */
  readonly keepQueue?: boolean;
}

export class Session {
  /** 唤醒时造一次，之后一直是同一个：会话还没结束，它手里的历史与订阅都指着它 */
  readonly agent: Agent;

  private readonly turnListeners = new Set<(failure: unknown) => void>();
  private readonly closeListeners = new Set<() => void>();
  private readonly updateListeners = new Set<(update: SessionUpdate) => void>();
  /**
   * 本批出错没有：`outer-loop-start` 时归零、`failed` 时记下、`outer-loop-end` 时交出去。
   * 这三条内核事件只在这一处消费，别外溢 —— 外溢之后「批」这件事就有了第二个读者。
   */
  private batchFailure: unknown;
  /** 「已终结」报过没有：`stop` / `kill` 两条事件合计只报一条，挂在它上面的流收一次尾 */
  private dead = false;
  /**
   * 库里那一行已经删掉、而线上那一片还没发出去的那几条。
   * 片说是一段（`updates.ts` 里那个变体：「从这一条起往后都没了、一共几条」），而内核是**逐条**报
   * `message-removed`（`Agent.ts:1299` 的 `repair()`、`:1448` 的 `rewind()`），所以同一个同步调用栈里
   * 挨着删掉的那几条攒成一段、一次报一片。`at` 是它在**这一批开删那一刻**历史里的下标：段内相邻
   * 就是下标连号（见 `flushRemovals`）。
   */
  private pendingRemovals: { messageId: string; at: number }[] = [];
  /** 这一批开删那一刻的历史次序（`id → 下标`）：一个同步 burst 只建一次，那几片发完就丢 */
  private removalOrder: Map<string, number> | undefined;
  /** 这一批的片已经排上 flush 了没有：一个 burst 只排一次 */
  private removalFlushQueued = false;

  constructor(
    private readonly app: SessionDeps,
    readonly id: string,
    model: Model,
    /**
     * 这一次唤醒解析出来的请求参数（`resolveModel` 交回的那一份：模型那一行的 `defaultParams`
     * 叠上会话行上的思考档）。
     * 内核每一轮请求现读 `agent.params`，所以换档位只换这一格，不重建执行体。
     */
    params: ChatParams,
    /** 这一次唤醒现算出来的那几把工具（装配的结果），不是根上的一份全局名单 */
    tools: readonly Tool[],
    /**
     * 这一段会话**发出去的那一份**工具声明（`Sessions.bootstrap` 从库里那一格读回来）。
     *
     * 它与 `tools` 分开是为了历史不可篡改：请求里 `tools` 那一格是这一段开头定下的那一份，
     * 重装只换派发（`agent.tools`），变了的靠一条追加的消息说（`session/tools.ts`）。
     */
    sentTools: readonly ToolDeclaration[],
  ) {
    // 中断策略三项从设置现读一次（读的是**这一段会话所属那个项目**那一层的合成结果：项目那一份 →
    // 数据根那一份 → 登记里的默认，见 `TRD.md` §18）：
    // 不传的话内核停在它自己的缺省上 —— `drop` / `fill`（`AgentContext.ts:88`、`:91`），
    // 而出厂值是 `keep` / `fill`，于是「配置写着保留、跑起来把那半截丢掉」，这一片修的就是它。
    // 之后改配置不必重建执行体：`Sessions.applyInterruptStrategies()` 就地改这三格，
    // 内核每一批取件的开头现读它们（`Agent.ts:1386` 那一次 `repair()`，读在 `:1443-1446`）。
    // 项目那一层在 `Sessions.bootstrap` 那一趟先读过（`forWorkspace`），这里按目录取的就是那一份。
    const cwd = this.workspaceCwd();
    const strategies = app.settings.scoped({ cwd }).interruptStrategies();
    this.agent = new Agent({
      model,
      params,
      /*
       * 记忆从**空的一份**开始，整个历史（包括头部那几条）由 `restoreHistory()` 从库里逐条装进来 ——
       * 这一段记得什么只有历史一处说了算（仓主 2026-12-17：必须严格以历史为准，不得篡改任何已发出去
       * 的历史）。在这里现铺一份模板就是那个被拆掉的形状：头部于是属于「那份定义文件此刻的内容」，
       * 改一条定义就把正开着的这一段换了头。
       *
       * 不交现成的数组也顺带把那件旧事一并了了：`AgentContext` 把交进去的数组**原样存下**
       *（`AgentContext.ts:86` 的 `this.messages = options.messages ?? []`），此后 `append()` 就往它里推 ——
       * 以前得靠一次拷贝（旧版 `runtime/createAgent.ts:186-193`）才不让整段历史长在定义文档上。
       */
      messages: [],
      // 装配交回来的是一份只读名单，执行体手里那一份归它自己
      tools: [...tools],
      // 发出去的那一份：这一段开头定下的，此后逐字节不变（与 `tools` 同一份是开头那一次的实情）
      sentTools: [...sentTools],
      lifetime: "resident",
      // 工具调用那一刻的现场由内核现读这两格：身份是这一段会话，目录是它挂的那个项目
      sessionId: id,
      cwd,
      abortedMessageStrategy: strategies.message,
      abortedToolRoundStrategy: strategies.toolRound,
      abortedToolRoundReason: strategies.toolRoundReason,
    });
    /**
     * 这一行改了就发一片 `_session`（整行，与 `session.list` 那一行逐格同形）。
     *
     * 行的写口只有 `Sessions.patch` 一处，它在写完之后叫一声；片只能在这一段自己的流上走，而流挂在
     * 活物身上 —— 所以是活物在这里挂上那条听众，而不是 `Sessions` 自己拼一份片（它不知道片长什么样，
     * 也不知道这一条流上有没有人在听）。
     *
     * 摘掉那个函数不在这里留：`Sessions.forget()` 把这一段名下的听众一起摘掉 —— 活物没了，它那一条
     * 流也收尾了，此后行再变不必再往一条没有谁听的流上发。
     */
    app.sessions.onRowChanged(id, (row) => {
      this.emitUpdate({ sessionUpdate: "_session", session: sessionViewOf(this.app.rows.claims("session"), row, this) });
    });
  }

  /**
   * 拆掉这一段会话：进行中的那一轮中止、外循环收工，这一条从活物表里删掉，**没被取走的那几句作废**
   * （内存队列随执行体一起丢，库里那几行排队也一并删掉）。行与历史留在原处：下一次唤醒照那一份装回来。
   * `agent.kill()` 一处做全：中止在途、作废存量、关门（`stop()` 是「存量走完才终结」，这里要的是
   * 硬着陆）。
   *
   * **唯一的例外是停机**（`options.keepQueue`，见 {@link KillOptions}）：拆法一个字都不变 ——
   * 在途那一轮照样落成 `abort`、照样进库 —— 只有「作废排队区」这一步让开。关掉宿主不是杀死这一段：
   * 那几句还在等下一轮，下次打开要接着等（ACCEPTANCE 1.18）。
   *
   * **「作废排队区」只有这里一处实现**：作废与留着是同一个判断的两支（`keepQueue` 那一格），
   * 不在第二条路上再写一遍 `clear`、也不在第二条路上再写一遍「不 clear」—— 两处各写一遍，迟早一处
   * 改了另一处没改，于是「关掉宿主」与「杀死这一段」在某些路上又混成了一个意思。
   *
   * 这里会出什么错：只删活物表里那一条而不叫停外循环，那一趟执行永远等在下一件投递上，
   * 它握着的订阅、请求与历史也没有谁解得开；只叫停不删，`get` 还会交回一个已经拆掉的活物；
   * 不划掉排队账，下一次唤醒会把「用户已经放弃的那几句」接着跑一遍。
   */
  kill(options?: KillOptions): void {
    this.agent.kill();
    // 排队区作废只有这一行：两支都在这一句里，别处不再写 clear（也不写「不 clear」）
    if (options?.keepQueue !== true) this.store.sessionInbox.clear(this.id);
    this.app.sessions.forget(this.id);
  }

  /**
   * 拆掉这一段，并等到它**真的拆干净**：外循环收工、在途那一轮已经落成消息并写进库里。
   *
   * 动作与 {@link kill} 一模一样（连同「排队区作废」那一条语义，以及 `keepQueue` 那一格开关 ——
   * 停机走的正是这一条并给它 `keepQueue`），差别只在**等**：`kill()` 是同步的，
   * 它把中止挂出去就返回；那一轮真正收尾要等它自己的 promise 落地 —— 内核在那一刻把中断落到那条
   * 回答上（状态 `abort`）、发 `message-finished`，`attach()` 里那条订阅才把它写进库（记忆与库里
   * 那一行是同一份内容）。
   *
   * 为什么要等：换定义那一件事（`Sessions.restart`）是「先拆、后造」，而造出来的执行体照库装历史
   *（`restore()`）。抢在收尾之前造，新执行体装到的历史里就没有那半截回答；过一会儿旧会话那条订阅
   * 又把它写进库 —— 内存里没有、库里有，这一段此后每一轮请求体都少一句它自己说过的话。
   *
   * 已经在收尾路上（`dead`）的那一段没有第二次「已终结」可等（`markDead()` 对一段会话只报一次，
   * 它早报过了），那一支因此直接拆、直接交回。
   *
   * 这里会出什么错：不等就往下走（上面那一段）；或者拿一个定时器等它 —— 那一轮什么时候收尾由请求
   * 与工具决定，猜一个数早晚会错。
   */
  async killAndWait(options?: KillOptions): Promise<void> {
    if (this.dead) {
      this.kill(options);
      return;
    }
    const settled = new Promise<void>((resolve) => {
      const off = this.onClosed(() => {
        off();
        resolve();
      });
    });
    this.kill(options);
    await settled;
  }

  private get store() {
    return this.app.store;
  }

  /** 行每次现取，不存第二份 */
  row(): SessionRow | undefined {
    return this.app.sessions.row(this.id);
  }

  /**
   * 这一段此刻在不在交接。
   *
   * 问的是会话域那一格（`Sessions.isHandingOff`），不在这里另存一份：交接态在一段会话上只该有一个
   * 读法，而写它的是 `Sessions.beginHandoff` / `endHandoff` / `cancelHandoff` 三处（同一份账）。
   */
  isHandingOff(): boolean {
    return this.app.sessions.isHandingOff(this.id);
  }

  /**
   * 把这段会话装回内存：历史按 id 整段装进去，账上那几行按 id 清干净，然后按历史的**末尾**判还
   * 欠不欠一轮。
   *
   * **为什么不欠一轮由协议末尾说了算、不是由一张映射表说了算**：`messages` 与 `inbox` 两张表都以
   * 同一个 id 为键（投递那一刻消息与排队行是同一个 id，见 `push`），同一句话在两张表里是同一条 ——
   * 重复天然被吸收。旧版为此在 `MessageRow` 上留了一格 `answers`（「这一条回答答了哪几句」），
   * 判的是一个不存在的问题：两张表一按 id 对上，那一格就只是把 id 又抄了一遍。
   *
   * 三件事，次序固定：历史整段装（{@link restoreHistory}）→ 账上正文已经在 `messages` 里的行直接删
   * （那已经是留言本上的一条，不需要再排）→ 剩下的全部原样放回队列（不分类、不猜、不丢）。
   * 队列空着而历史末尾还欠一轮时，再在内存里叫一轮 —— **不写任何账行**：那一行账永远销不掉（取件
   * 不销、正文又在历史里），是这套装载的另一个病根。
   *
   * 装完以后权威份就是内存那一份，库退回账的位置。历史与队列都空着时照常装（装出来就是一段空的），
   * 不报错。
   * 历史只有一条装法：内核没有「把历史一次交进去」的口，`agent.append()` 是唯一的那一个（它同时
   * 报 `message-added` 与定稿那一条，库那两格写的是同一份内容，写第二遍也是同一个值）。
   * 接的位置是记忆那一份（构造时是空的一份）的**末尾**，于是这一段发出去的第一条请求就是「库里那段
   * 历史」原样 —— 头部那几条提示词也在它里面（它们是建会话那一刻落进库的，`Sessions.create`）。
   * 这里只搬历史，一个字节都不改：改写历史就是破掉前缀缓存。
   *
   * 这里会出什么错：只装历史不装队列，重启之后那几句话还在账上等着、却永远没有一轮去取；只装队列
   * 不装历史，回来的那一轮请求体里没有前言，模型把接话当成一个新话题；把正文已经在历史里的行放回
   * 队列，取件时 `inboxEntryMessage()` 会 append 出第二条同 id 的 user 消息（请求体里那句话出现
   * 两次）；按时刻先后或行序猜「这一句答过没有」，猜错的那一次是**静默丢话**。
   */
  restore(): void {
    const history = this.restoreHistory();
    this.restoreQueued(this.store.sessionInbox.listBySession(this.id), history);
  }

  /**
   * `restore()` 的「历史那半」：库里那一份历史整段按序放进执行体（头部那几条就是它开头那几条），
   * 并把它们引用到的素材装进内存。
   * 交回装进去的那一份，给「末尾还欠不欠一轮」那一判现用 —— 历史只读一次，不为了分两半而重读一遍。
   *
   * 为什么它可以单独用：重装那一条路（`Sessions.restart`）的排队区不走库里的账，它手里就有那一份，
   * 所以那一条路只要历史（见 `restoreQueued` 的注释）。
   * 这里会出什么错：只装历史不装队列（平常唤醒那样）—— 那几句话还在账上等着、却永远没有一轮去取。
   */
  restoreHistory(): AgentNS.Message[] {
    const history = this.store.sessionMessages.listBySession(this.id);
    for (const message of history) this.agent.append(message);
    // 历史里引用到的素材一并装进内存：之后拼请求体那一拍不碰盘，同一段历史重发一次也逐字节相同。
    // 当前端点一并交过去：一段会话只问 `agent.model.endpointId` 那一台（一条查询），已经有结论的
    // 回抄进内存 —— **不补传**（传不传是产出那一刻的事，见 `Assets.put`）
    for (const message of history) {
      for (const assetId of assetIdsOf(blocksOf(message.content)))
        this.app.assets.remember(assetId, this.agent.model.endpointId);
    }
    return history;
  }

  /**
   * 装载的「队列那半」：账上这几行按 id 清一遍，剩下的放回队列，然后看末尾要不要开一轮。
   * 历史一个字节不动。两个调用方给的 `entries` 来路不同，规则同一条：
   * - `restore()` 给的是库里那几行（平常唤醒）；
   * - `Sessions.restart()` 给的是**拆之前那一刻队列里还没被取走的那几条**（它手里就有那一份，
   *   所以不必再从账上推一遍）。
   *
   * 判据只有一句：`store.sessionMessages.get(entry.id) !== undefined` —— 那一句的正文已经在留言本上了，
   * 账上这一行就该销（它不需要再排一次，也不需要第二份映射去证明这件事）。**剩下的全部放回队列**：
   * 不分类、不猜、不丢，因为「这一条还欠不欠一轮」不由账上这几行说了算。
   *
   * 放回去的每一条都带正文（`queuedEntry`）：正文已在历史里那几条上面已经销掉了，留下的就是不重
   * 的。旧版在这里还有一支「只按唤醒放回队列」（`wakingEntry`）：那一条目带着一个 `messageId`，
   * 只为让「哪条回答答了它」落得下来 —— 那是上面那一格的另一半，一并没了。
   *
   * 队列空着时问 {@link owesRound}：欠一轮就在内存里叫一轮（`agent.send()`，只唤醒、不落消息、
   * 也不写任何账行）。这一段之所以不写账：唤醒那一行账取件不销（它没有正文可销）、正文又在历史里，
   * 于是它永远留在账上，而它记的那件事（「这一句还欠一轮」）本来就是由历史末尾回答的。
   *
   * 这里会出什么错：把带正文、正文又已在历史里的条目放回队列（那一句落两遍）；队列空着却不再叫那
   * 一轮（用户压在队列里的那句话重启之后没有人答）；或者空着也一律叫一轮（每次唤醒都白跑一趟，
   * 模型请求数无端多一次）。
   */
  restoreQueued(
    entries: readonly InboxEntry[],
    history: readonly AgentNS.Message[] = this.store.sessionMessages.listBySession(this.id),
  ): void {
    // 正文已经在留言本上：那一句不必再排，账上这一行跟着销掉
    const queued: InboxEntry[] = [];
    for (const entry of entries) {
      if (this.store.sessionMessages.get(entry.id) === undefined) queued.push(entry);
      else this.store.sessionInbox.delete(entry.id);
    }
    if (queued.length > 0) {
      // `createdAt` 要的是 ISO 串：库里存的是 epoch 毫秒（见 `queuedEntry`）
      this.agent.restore(queued.map(queuedEntry));
      return;
    }
    if (owesRound(history, this.agent.abortedMessageStrategy)) this.agent.send();
  }

  /**
   * 挂上这一段的订阅：只观察，不驱动 —— 取件与收口全由内核那一趟外循环跑。
   * `Sessions.bootstrap` 在「插件装上、历史装回、队列放回」之后、`agent.start()` 之前调它。
   * 这里会出什么错：把订阅排在装历史之前，装载那几条会对着还没有客户端的状态推一遍 `user_message`；
   * 或者订阅里动手取件、跑轮，那就成了第二趟外循环。
   */
  attach(): void {
    // 取件那一拍队列里已经少了一条，库里那一行跟着删：账与队列说的是同一件事
    this.agent.on("inbox-taken", ({ entries }) => {
      // 销账失败只记一句、不抛：这个回调跑在内核的事件派发里，抛出去那一条派发栈就断在这里 ——
      // 一次写库失手换来的是「这一拍之后再没有人听见内核说什么」。旧版同一处也是这个边界
      // （`reference/agents/packages/host/src/modules/agent/observer.ts:337-341`：整批删除包在一个
      // try 里，失败走 `onError(error, "inbox-delete")`）。
      // 代价照说：这一批里排在失败那一条后面的几行这一拍销不掉，库里它们还是「还没被取走」的样子 ——
      // 下一次装载按 id 把这几行销掉（它们的正文早就在 `messages` 里，见 `restoreQueued`），不会重跑。
      try {
        for (const entry of entries) {
          // 不带正文的条目（只用来唤醒）账上一行都没有：它不领任何一句话（`AgentNS.InboxKey` 没有
          // `messageId`），也没有正文可落
          if (entry.content === undefined) continue;
          if (entry.messageId === undefined) continue;
          // 那一条消息在库里吗：写消息那一次失败时（`push` 那两行在一个事务里，整批没落下来）
          // 这一条还没进任何一处，删掉排队行就是那句话凭空消失 —— 留着，重启时放回队列再落一次
          //（旧版同一道判据，`reference/agents/packages/host/src/modules/agent/observer.ts:331-341`
          // 的 `landed`）
          if (this.store.sessionMessages.get(entry.messageId) === undefined) continue;
          this.store.sessionInbox.delete(entry.messageId);
        }
      } catch (cause) {
        this.app.log.error(
          `Cannot drop the taken inbox rows of session "${this.id}" from the ledger: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
        );
      }
      // 排着几条那一格跟着变（视图上的 `queued`）：取走几条就从几降到几。它与下面那两条订阅说的是
      // 同一格，三处都在「队列真的动了」那一刻叫一声（`Sessions.noteRuntime`：只叫给看整张表的人，
      // 订这一段的人在同一条流上已经有 `_inbox` 那一片）
      this.app.sessions.noteRuntime(this.id);
    });
    /**
     * 队列里多了 / 少了 / 被清空：`queued` 那一格的另两处来路（取走那一处见上面那条订阅）。
     * 三处各叫一声而不是一处扫一遍：队列动的地方只有这三个事件（内核 `Agent.ts` 的
     * `inbox-added` / `inbox-taken` / `inbox-cleared`，`:1119` / `:1273` / `:1394`），漏订一个，
     * 「压着几条」就在那一种动法上永远不动。
     *
     * 不清 `_inbox` 那一套片：它们是订了这一段的人看的那一份（`updates.ts`），与这里这一声各管一边。
     */
    this.agent.on("inbox-added", () => {
      this.app.sessions.noteRuntime(this.id);
    });
    this.agent.on("inbox-cleared", () => {
      this.app.sessions.noteRuntime(this.id);
    });
    // 回话那条在定稿那一拍整条落库：此刻正文不再变，此后再写都是同一份
    //
    // **哪些消息落库**归 {@link landsInLedger} 一处：助手那条以及工具结果（`tool` / `function`）。
    // 工具结果以前一条都不落（这一拍只放行 `assistant`），后果是会话关掉或重启之后 `session.history`
    // 读库时那一条没了 —— 界面上工具调用只剩「要调什么」、没有「回来什么」，模型自己也读不到上一次
    // 工具的结果，只能靠 `repair()` 按「丢 / 填」处置残局（旧版三处都写，工具结果在库里：
    // `reference/agents/packages/host/src/modules/agent/observer.ts:147`、`:185`、`:495`）。
    //
    // **换手那一档在交接期间一条都不落库**（`Sessions.suppressesPersist`）：那一份记忆马上要换成
    // 新的一份，这一回合的指令、工具结果、回执落进去就成了「原会话有、新记忆里没有」的孤儿行，
    // 下一次装载照库里那一份装回来，它们又跑一遍。问的是会话域那一格（单一写口在那里）；只写文档
    // 那一档那一格永远是 false，照旧落库。
    this.agent.on("message-finished", ({ message }) => {
      if (!landsInLedger(message)) return;
      if (this.app.sessions.suppressesPersist(this.id)) return;
      // 库里已经有这一条就不再写一遍：装载历史时内核会给每一条历史补一条定稿事件，那几条已经落过库
      if (this.store.sessionMessages.get(message.id) !== undefined) return;
      this.store.sessionMessages.upsert(this.id, ledgerRowOf(message, undefined));
    });
    /**
     * 内核就地改判一条已经落过库的消息：`repair()` 在每一批开头按「保留」把那条被中断的 assistant
     * 从 `abort` 改回 `completed`（`Agent.ts:1452` 那一次 `touch()`），报的是 `message-changed`。
     * 它与 `message-finished` 说的不是同一件事：那一条是「到此为止」（定稿），这一条是「现在变成了
     * 这样」（改判），所以只订前者的话，库里那一行永远停在被改判之前。
     *
     * 不跟的后果：`session.history` 读的是库，于是「这段会话记得什么」（内存）与「库里那一行」分成
     * 两份 —— 重启之后模型看到的是 `abort` 那半截（在 `formatHistory` 里根本不进上下文），而上一轮
     * 它明明已经算答过。客户端推的那一片（已经按 `message-changed` 整条替换过）也与库对不上。
     *
     * 判据照上面那一条同一份：该落库的那几类由 `landsInLedger` 一处定，库里没行就先插一条 ——
     * 「库里没行」不等于「这一条不落库」：工具结果先落定稿那一拍，而它的状态与正文在定型那一刻再改
     * 一次（工具回来之后那条 `message-changed`）；装载时内核又给每条终版消息补报一轮，那几条本来就
     * 已落过库，插进去也是同一个值。
     * `user` 那一条（由 `push()` 自己写，带着幂等键）与 `system` 那几句（每次唤醒现铺）不在这条路上
     * 写：它们库里没有行时也不会由这一处插进去，判据不为它们开另一个分支。
     * 派出去的那个 agent 的消息会被转发到父身上（`AgentToolLazy.forward`）：它们一条都不该进这一段的库
     * （既不属这一段，也不会被装载回来），所以 `subAgent` 那一条先滤掉。
     * 整条覆盖（同一个 id、upsert），与定稿那一处同一个口径；写库失败只记一句、不抛 —— 改不动的
     * 那一行还是原来那条事实，下一次装载按库里那份装回来，不该让一条流的订阅在这里炸掉
     *（同 `message-removed` 那一处）。
     * 这一格不发线上帧：客户端看的那几片（`updates.ts`）各有各的定稿时刻，改判不是其中任何一种，
     * 在这儿再造一片等于让同一件事有第二个出口。
     */
    this.agent.on("message-changed", ({ message, subAgent }) => {
      // 子代理那一条不属于这一段（`AgentToolLazy.forward` 把它转发到父身上），库里也不该有它
      if (subAgent !== undefined) return;
      const landing = this.store.sessionMessages.get(message.id);
      // 库里还没这一行：该落库的那几类在这里先插一条，与定稿那一处同一个判据（见 {@link landsInLedger}）
      if (landing === undefined && !landsInLedger(message)) return;
      // 换手那一档同一条规矩：交接回合里的那几条一条都不进库
      if (this.app.sessions.suppressesPersist(this.id)) return;
      try {
        // 幂等键那一格是库这一层的（`MessageRow.key`），内核那条消息上没有它：整条覆盖照着内核
        // 那一份写，会把「这一句已经收下过」那个事实抹掉
        this.store.sessionMessages.upsert(this.id, ledgerRowOf(message, landing));
      } catch (cause) {
        this.app.log.error(
          `Cannot rewrite message "${message.id}" of session "${this.id}" in the ledger: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
        );
      }
    });
    /**
     * 内核把那一条从记忆里删掉（每一批开头的 `repair()` 丢残局、`rewind()` 截断），库里那一行跟着
     * 消失 —— **删消息行只有这一处**（撤回也走这里，`Sessions.rewind()` 自己不再碰库）。
     * 留着那一行的后果不只是「历史多条已经不存在的话」：`restore()` 装历史时按库整段 `append`，
     * 那半截已经作废的回话下一轮唤醒就复活了，模型接着它答。
     * 工具结果与助手那几条都有行（`landsInLedger` 放行的两类），所以这里的 `at` 也认得它们 ——
     * 记忆里丢了而库里还留着的话，下一次装载就会把一条已经作废的工具结果装回来。
     * `at === undefined` 的那几条（`system` 那几句、子代理转发的消息）库里本来就没有行：没有可删的，
     * 也不发片。
     */
    this.agent.on("message-removed", ({ message }) => {
      // 「这一段的历史里有没有它、排第几」问的是一张现建的次序表（一个 burst 一张，`orderOf`）
      const at = this.orderOf(message.id);
      if (at === undefined) return;
      try {
        this.store.sessionMessages.delete(message.id);
      } catch (cause) {
        // 删库失败：库里那一行留着，而记忆里已经没了。记一句，这一片也不发 —— 发了客户端会更少一行，
        // 三处（记忆、库、界面）就对不上了；下一步由重放那一次装载把它救回来
        this.app.log.error(
          `Cannot delete message "${message.id}" of session "${this.id}" from the ledger: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
        );
        return;
      }
      this.noteRemoval(message.id, at);
    });
    /**
     * 状态三档与批边界是同一件事：内核每取到一批就 `setState("working")`（`Agent.ts:1383`），一批跑
     * 完再按队列空不空落成 `idle` 或 `pending`（`:1411`）。`setState` 只在真的换格时发事件
     * （`:1829-1834`），于是这三条订阅恰好是「`state` 那一格变了」的全部时刻，不必再看批边界。
     *
     * 为什么要单独叫一声：`alive` / `state` / `queued` / `handingOff` 这四格一个都不经过行写口
     * （行上没有它们，它们是活物现算的，`records.ts` 的 `sessionViewOf`），而列表页要看的正是「这一段
     * 在跑 / 压着几条 / 已经闲了」。订了这一段的人不用它 —— 同一条流上已经有 `state_update`；看整张表
     * 的人没有那条流，只能靠 `Sessions.noteRuntime` 这一声（那里写着为什么只叫给全局听众）。
     *
     * 开跑那一档同时把行上 `updatedAt` 推到此刻（`touch()`）：列表按它回答「哪一段最近动过」，只在建行
     * 那一刻写一次的话，重启之后列表还按建会话那天的先后排。那一格**不顶替**这一声：`patch()` 只在行上
     * 真的有一格变了时才叫一声（`Sessions.patch` 末尾那一句），而 `working → idle` 一行都不改行。
     */
    this.agent.on("working", () => {
      this.touch();
      this.app.sessions.noteRuntime(this.id);
    });
    this.agent.on("pending", () => {
      this.app.sessions.noteRuntime(this.id);
    });
    this.agent.on("idle", () => {
      this.app.sessions.noteRuntime(this.id);
    });
    /**
     * 两道闸（视图上的 `inputPaused` / `outputPaused`）：关、开各一档，四档各叫一声。
     *
     * 这两格与上面那三档同一个处境 —— 它们长在内核的队列上（`Agent.isInboxInputPaused` /
     * `isInboxOutputPaused` 现读），行上一个字都没有，`patch()` 那一处永远不知道它们翻了。
     * 看整张表的人要看见「这一段按了暂停」「这一段又接着跑了」，只能由翻的那一刻自己叫一声。
     *
     * 为什么挂在这四档内核事件上、而不是挂在过程那几条（`session.gates` / `session.continue` /
     * `session.cancel`）里：闸的翻转有几条来路 —— 那三条过程之外，还有内核自己（出错收场、
     * `stop()` / `kill()` 关门先关输入闸）与重装那一条（`restart()` 把拆之前关着的闸关回去，
     * `Sessions.bootstrap` 里那一步）。四档事件是「开关真的翻了」那一刻唯一的出口（`Agent.ts` 那四处在
     * 翻完开关之后才发），挂在过程那一侧就只盖住其中一条来路，别的几条翻完了这一条流上什么都不发生。
     *
     * 订了这一段的人不用这一声：同一条流上已经有 `_paused` 那一片（`updates.ts`，同一个事件的另一个
     * 出口，一片只带一道闸）。两处各说各的读者，`noteRuntime` 那一侧只叫给看整张表的人。
     */
    this.agent.on("inbox-input-paused", () => {
      this.app.sessions.noteRuntime(this.id);
    });
    this.agent.on("inbox-input-resumed", () => {
      this.app.sessions.noteRuntime(this.id);
    });
    this.agent.on("inbox-output-paused", () => {
      this.app.sessions.noteRuntime(this.id);
    });
    this.agent.on("inbox-output-resumed", () => {
      this.app.sessions.noteRuntime(this.id);
    });
    // 轮边界 = 批边界：内核批量取件，一批跑完才收口，`outer-loop-end` 就是那一条
    this.agent.on("outer-loop-start", () => {
      this.batchFailure = undefined;
    });
    this.agent.on("failed", ({ error }) => {
      this.batchFailure = error;
    });
    this.agent.on("outer-loop-end", () => {
      const failure = this.batchFailure;
      this.batchFailure = undefined;
      for (const listener of this.turnListeners) listener(failure);
      // 每跑完一批就试一次自动起名（在后台，不等它）：名字该在第一轮答完之后就换掉，
      // 而这件事不该括进那一批的回话里
      if (failure === undefined) this.app.sessions.titleInBackground(this.id);
    });
    // 活物没了：`stop` / `kill` 是「已终结」的唯一出口，两条合计只报一次
    const buried = (): void => {
      if (this.dead) return;
      this.dead = true;
      // 一条事实：这一段没有执行体了（`stop` / `kill` 两条内核事件合成这一条，与下面的听众同一份判据）
      emitFact(this.app.events, { name: "agent.removed", sessionId: this.id });
      for (const listener of this.closeListeners) listener();
      // 死活这一格（视图上的 `alive`）跟着上一声一起变：活物从表里摘掉那一刻，看整张表的那几位要
      // 看见这一行变成「没在跑」。摘表在 `Session.kill()` 里（`Sessions.forget`），而这一声跑在它
      // 之前 —— 没有关系：那一片的行是发片之前现读的（`session/watch.ts`），读到的是摘掉之后的表
      this.app.sessions.noteRuntime(this.id);
    };
    this.agent.on("stop", buried);
    this.agent.on("kill", buried);

    /*
     * 总线那一折（`TRD.md` §6.1 与 §6.4）：内核把「发生了什么」已经说全了，这里只把它翻成根上的
     * 名字。同一个内核事件因此有两个订阅 —— 上面那几折写账、发片，这一折只报事实；混进同一个回调，
     * 「那一行写进去了没有」与「有没有谁听见」就搅成一件事。
     *
     * 载荷只放 id 与那几格标量：正文不搬上总线。线上那一份带的是整条消息（`updates.ts`），总线上
     * 再来一份就是同一件事的第二个形状（§1.2）；要正文的订阅方按 id 现取（`agent.messages` 或库）。
     *
     * 每一次都过 `emitFact`：这几条跑在内核的派发栈上，订阅者是观察者，它抛错不许改已发生的事实。
     */
    // 执行体出现 / 消失：`start` 那一条与「已终结」那一条各一次。换定义重装（`Sessions.restart`）
    // 造的是新执行体，所以同一段会话上这两个名字可以来回出现，它们说的是执行体，不是会话
    this.agent.on("start", () => {
      emitFact(this.app.events, { name: "agent.created", sessionId: this.id });
    });
    // 状态三格：内核 `setState` 只在真的换格时发一条，这三条合起来就是 `agent.state` 的全部时刻
    for (const state of ["working", "pending", "idle"] as const) {
      this.agent.on(state, () => {
        emitFact(this.app.events, { name: "agent.state", sessionId: this.id, state });
      });
    }
    /**
     * 两道闸各翻一次。`side` / `paused` 两格与线上 `_paused` 那一片同名（`updates.ts`）：同一组词
     * 在两处说同一件事，读的人不必先翻译一次。
     * 翻成什么现读执行体（内核在翻完开关之后才发这四条），不在这里替它记一份。
     */
    const notePaused = (side: "input" | "output"): void => {
      emitFact(this.app.events, {
        name: "agent.paused",
        sessionId: this.id,
        side,
        paused: side === "input" ? this.agent.isInboxInputPaused : this.agent.isInboxOutputPaused,
      });
    };
    this.agent.on("inbox-input-paused", () => notePaused("input"));
    this.agent.on("inbox-input-resumed", () => notePaused("input"));
    this.agent.on("inbox-output-paused", () => notePaused("output"));
    this.agent.on("inbox-output-resumed", () => notePaused("output"));
    /**
     * 这一次请求 / 这一次工具失败。载荷是错误那几格：码取内核的 `AgentError.code`（不是
     * `AgentError` 的错误没有那一格，落 `null`），原文原样带上。错的那条消息如果存在，id 一并给 ——
     * 它身上挂着同一个错误实例，要更多细节的人按 id 去取。
     */
    this.agent.on("failed", ({ error, message }) => {
      emitFact(this.app.events, {
        name: "agent.failed",
        sessionId: this.id,
        messageId: message?.id ?? null,
        code: error instanceof AgentError ? error.code : null,
        reason: error.message,
      });
    });
    /**
     * 子代理说的话走它自己的名字：那些消息不进这段会话的主转录（`AgentToolLazy.forward` 把子代理的
     * 消息事件转发到父身上，多带 `subAgent` / `via` 两格），混进 `message.created` 会让人以为主转录
     * 里多了一句。`toolCallId` 是它挂在哪一次委派上（`via` 那一格，线上 `_subagent` 那片同名）。
     */
    const noteSubAgentMessage = (message: AgentNS.Message, via?: AgentNS.ToolCall): void => {
      emitFact(this.app.events, {
        name: "agent.subagent.message",
        sessionId: this.id,
        messageId: message.id,
        role: message.role,
        toolCallId: via?.id ?? null,
      });
    };
    this.agent.on("message-added", ({ message, subAgent, via }) => {
      if (subAgent !== undefined) {
        noteSubAgentMessage(message, via);
        return;
      }
      emitFact(this.app.events, {
        name: "message.created",
        sessionId: this.id,
        messageId: message.id,
        role: message.role,
      });
    });
    // 「现在变成了这样」：定稿之后不再发，所以这一条与下面的 `message.finished` 不重复
    this.agent.on("message-changed", ({ message, subAgent, via }) => {
      if (subAgent !== undefined) {
        noteSubAgentMessage(message, via);
        return;
      }
      emitFact(this.app.events, {
        name: "message.changed",
        sessionId: this.id,
        messageId: message.id,
        status: message.status,
      });
    });
    // 「到此为止」：它与 `message.changed` 说的是两件事（§6.4 那一段话），名字因此不合并
    this.agent.on("message-finished", ({ message }) => {
      emitFact(this.app.events, {
        name: "message.finished",
        sessionId: this.id,
        messageId: message.id,
        status: message.status,
      });
    });
    this.agent.on("message-removed", ({ message, subAgent }) => {
      // 子代理那几条本来就不在这段会话的账上，它们没了不是这一段的事
      if (subAgent !== undefined) return;
      emitFact(this.app.events, {
        name: "message.removed",
        sessionId: this.id,
        messageId: message.id,
      });
    });
    /**
     * 原始片：只说「哪条消息又在写」。`chunk` 是厂商的原件（`unknown`，可能很大），不搬上总线 ——
     * 拼好的正文由 `message.changed` / `message.finished` 兜，拼装规则只有一份（`TRD.md` §11），
     * 总线这一侧再拼一遍就是第二条。
     * 委派上来的片 `source` 是 `{ subAgent }`：那是子代理的正文，归 `agent.subagent.message`。
     */
    this.agent.on("delta", ({ source }) => {
      if (!("message" in source)) return;
      emitFact(this.app.events, {
        name: "message.delta",
        sessionId: this.id,
        messageId: source.message.id,
      });
    });
    // 排队区变了：三档动法（多一条 / 被取走 / 被清空）报同一个名字同一份形状，「现在压着几条」
    // 在发的那一刻现读执行体 —— 它就是那个数，不在这里替它记一份
    const noteInbox = (): void => {
      emitFact(this.app.events, {
        name: "inbox.changed",
        sessionId: this.id,
        queued: this.agent.inboxSize,
      });
    };
    this.agent.on("inbox-added", noteInbox);
    this.agent.on("inbox-taken", noteInbox);
    this.agent.on("inbox-cleared", noteInbox);
    /**
     * 有人把一次动作拒了。名字说的是请求，所以只认内循环开始那一档（`onInnerLoopStart`）：守卫撞线
     * 拦下的正是「这一次请求没有发出去」（`shared/hardLine.ts` 的 `blockedSentence()`）。
     * 拦工具调用、拦未知工具、拦起子代理那三档拦的不是请求，名字表里没有它们的位置（§6.4）。
     */
    this.agent.on("denied", ({ hook, reason }) => {
      if (hook !== "onInnerLoopStart") return;
      emitFact(this.app.events, { name: "request.blocked", sessionId: this.id, reason });
    });
  }

  /**
   * 投递一条话：一句话，或者一组内容块（文字与素材引用混排）；交回那条用户消息的 id，账先落、
   * 排队后落。
   * 正文只有一条路：`content` 原样落成消息、原样进内核，`messageId` 由这一处生成 —— 块数组与
   * 一句话的差别只在 `content` 那一格的值，别的步骤一步都不分岔。
   * 「空正文」与「素材张数超了」都判在写账之前（`assertDeliverable`）：拒的时候库里一行都没有。
   * 幂等键先看队列账（那几条而已），再看消息账：取件会把 inbox 那一行删掉，而键要说的是「这一句
   * 还在」，所以它跟着消息那一行活到最后。
   * 两行账先写、写成了才进内存：库写失败时客户端收到失败，而这一句也没有留在历史与队列里 ——
   * 反过来先写内存，失败的那一句照样会被跑掉，客户端却以为没发出去，于是重投一次就成了两遍。
   * 换手那一档是唯一的例外：交接期间这两行**故意**一起不写（那一份记忆马上要被换掉，见下面事务
   * 那一段）。那不是「写失败」，是「这一句不属于下一份记忆」。
   * 这里会出什么错：只在队列里记一把键，同一条消息重投就多出一条用户消息、端点再为它跑一轮；
   * 或者键记在一张不随消息删的表里，消息删了重投还交回一个已经不存在的 id。
   */
  push(input: {
    /** 一段话，或者一组内容块（多模态：文字与素材引用混排），与内核 `MessageContent` 同形 */
    content: AgentNS.MessageContent;
    idempotencyKey?: string;
    /** 急档能在两次请求之间被取走，缓档等手上这一批跑完；不给就是急档 */
    priority?: "high" | "low";
    /** 不给就是用户自己说的：别人寄来的那几类才在正文顶上留一行注释 */
    source?: AgentNS.MessageSource;
  }): { messageId: string } {
    // 正文本身先判掉：空正文、素材张数超了，都还没写一个字节
    assertDeliverable(this.id, input.content);
    // 输入闸关着：不入队、也不写账。先问再写 —— 账写成了才被核心拒掉的话，这一句在库里、
    // 却不在队列里，下一次唤醒会把它接着跑一遍
    if (this.agent.isInboxInputPaused) {
      throw new HostError(
        "busy",
        "input-paused",
        `消息投不进会话「${this.id}」：输入闸关着，它此刻不收新话`,
        { entity: "session", sessionId: this.id, reason: "input-paused" },
      );
    }
    const key = input.idempotencyKey;
    if (key !== undefined) {
      const seen = this.keyed(key);
      if (seen !== undefined) {
        if (!isSameContent(seen.content, input.content)) {
          throw new HostError(
            "invalid-params",
            "idempotency-key-mismatch",
            `消息投不进会话「${this.id}」：idempotencyKey「${key}」已经收下的是另一句话`,
            { entity: "session", sessionId: this.id, field: "idempotencyKey" },
          );
        }
        return { messageId: seen.id };
      }
    }

    // 一条投递就一个 id：内存里那一条与账上那一行是同一个，取件时按它销账
    const messageId = this.app.ids.next();
    const at = this.app.clock.now();
    const entry: AgentNS.InboxEntryWithContent = {
      messageId,
      // 内核那一格是 ISO 串，库里那一行数的是 epoch 毫秒：两个数说的是同一个时刻
      createdAt: new Date(at).toISOString(),
      priority: input.priority ?? "high",
      source: input.source ?? { kind: "user" },
      content: input.content,
    };
    // 消息由内核那一份实现造出来：落账与进历史是同一份内容（那一行来源注释只加一次）
    const message = inboxEntryMessage(entry);
    if (message === undefined) {
      // 带正文的投递一定落成一条消息；走到这里说明上面那个形状写错了
      throw new Error(`投不进会话「${this.id}」：这条排队条目里没有能落账的正文`);
    }
    // 两行账在同一个事务里走：只落下一行的时候，重启之后要么那一句在队列里没人取、
    // 要么队列里那一条在历史里找不到它自己。
    //
    // **换手那一档在交接期间不落这两行**（`Sessions.suppressesPersist`）：那两行都指着即将被换掉的
    // 那一份记忆。消息行落下去、记忆一换，它就成了孤儿行；排队行落下去更坏 —— 它不是孤儿，它是
    // 一句话：下一次装载照库里那几行推「哪几句还欠一轮」（`restore()`），那条几 KB 的交接指令于是
    // 被放回队列自己再跑一遍，文档被重写、一次全量输入白费。所以两行一起不写，而投递照旧
    // （`agent.send` 在闸外）—— 用户要看得见它在写，只是那几句话不属于新的一份记忆。
    // 代价认在这里：这一段换手期间重投同一把幂等键不会被 `keyed` 认出来（它读的正是这两行），
    // 而交接指令不带幂等键，冲不冲突都轮不到它。
    if (!this.app.sessions.suppressesPersist(this.id)) {
      this.store.batch(() => {
        this.store.sessionMessages.upsert(this.id, key === undefined ? message : { ...message, key });
        this.store.sessionInbox.insert(this.id, {
          id: messageId,
          // 正文原样入账（不过 `blocksOf`）：这一行接下来要原样交回线上（排队条目的 `content`），
          // 先收窄一次的话，出网形状那几段（`image_url` / `file`）在排队那一刻就不在账上了。
          content: entry.content,
          createdAt: at,
          priority: entry.priority,
          source: entry.source,
          ...(key === undefined ? {} : { key }),
        });
      });
    }
    // 账成之后才进内存：内存里这一条与账上那一行是同一个 id、同一档、同一个来源
    this.agent.send({
      messageId,
      priority: entry.priority,
      source: entry.source,
      content: entry.content,
    });
    return { messageId };
  }

  /**
   * 清掉这段会话里还没被取走的那几条，交回条数。
   * 内存队列与库里的账一起清：只清一处会分叉 —— 只清账，这一趟照样把它们跑掉；只清内存，重启
   * 之后那几行又回来了。清完之后状态跟着变（没人排着了就是 `idle`）。
   * 条数报的是库里那一份：会话没有活物时走的就是那一份，两处说的是同一个数。
   * 这里会出什么错：用 `kill()` 顶替这一件事 —— 关掉之后这一段再也投不进话，而用户要的只是
   * 丢下排着的那几句。
   */
  clearInbox(): number {
    this.agent.clearInbox();
    return this.store.sessionInbox.clear(this.id);
  }

  /**
   * 排队区此刻的那一份：库里那几行，入队次序，与 `session.inbox` 出参同一个换算（`inboxEntriesOf`）。
   * 订阅那一侧 `_inbox` 那一片读的就是它 —— 客户端手上那张排队区按这一份整份换掉。
   *
   * 为什么不读内核的 `agent.inboxPending`：那一份是内存队列，而用户看到的排队区是库里那几行
   * （会话死了也读得到，重启之后还在排）。两处各读一个来源，界面上的条数会与重开一次之后的条数
   * 不一样，而 `session.inbox` 与 `_inbox` 也就成了两件同名的东西。
   * 这里会出什么错：在这一处顺手把「活物还在不在」也判一遍 —— 这段会话没有活物时库里那几行正是
   * 唯一的那一份，判完就交回空数组，用户排着的那几句凭空消失。
   */
  inboxEntries(): WireInboxEntry[] {
    return inboxEntriesOf(this.store.sessionInbox.listBySession(this.id));
  }

  /**
   * 一批（内核一次取件）跑完了：正常收工给 undefined，这一批里出过错就给那个错误。交回的函数把这一处
   * 订阅摘掉。
   * 这个事实由三条内核事件拼出来（`outer-loop-start` 归零、`failed` 记下、`outer-loop-end` 交出去），
   * 拼在 `attach()` 那一处。
   * 这里会出什么错：不报这一个事实，订阅方只能在状态变化里猜批与批的分界，而两个批连着跑时
   * 中间根本没有一次状态变化。
   */
  onTurnEnded(listener: (failure: unknown) => void): () => void {
    this.turnListeners.add(listener);
    return () => {
      this.turnListeners.delete(listener);
    };
  }

  /** 活物没了：挂在它上面的流到这里收尾。交回的函数把这一处订阅摘掉 */
  onClosed(listener: () => void): () => void {
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }

  /**
   * 不是执行体产生的那些片（今天有撤回，以及这一段的行变了那一类）：会话自己发，订阅方只管收。
   * 它不走 `Agent` 的钩子，因为那一套讲的是执行体身上发生的事，而「几行消息没了」「这一行改成了
   * 这样」不是一件事的一次阶段，是一条要发出去的事实。
   */
  onUpdate(listener: (update: SessionUpdate) => void): () => void {
    this.updateListeners.add(listener);
    return () => {
      this.updateListeners.delete(listener);
    };
  }

  /** 把一片交给挂在它上面的每一条流 */
  emitUpdate(update: SessionUpdate): void {
    for (const listener of this.updateListeners) listener(update);
  }

  /**
   * 这一条在「这一批开删那一刻」的历史里排第几；不在这一段的账上就是 `undefined`（没有行可删）。
   * 次序表一个 burst 只建一张：内核在一次调用里挨着删，下标全按同一张快照算，才看得出谁跟谁相邻。
   * 这里会出什么错：每删一条都重新读一遍历史，`at` 是删完之后的下标，段内相邻判不出来（重读一次
   * 长历史的整段 JSON 也是平方级的，撤回一条长会话的第一句就能看出来）。
   */
  private orderOf(messageId: string): number | undefined {
    const order =
      this.removalOrder ??
      new Map(this.store.sessionMessages.listBySession(this.id).map((row, at) => [row.id, at]));
    this.removalOrder = order;
    return order.get(messageId);
  }

  /**
   * 记下一条已经删掉的记忆，并把「发那几片」排到这一趟同步调用之后：内核在一个 `for` 里逐条报，
   * 而线上那一片说的是一整段。
   *
   * 排的是宏任务（`setImmediate`），与排队区那一片（`updates.ts` 的 `noteInboxChange`）同一档：
   * 两片撞在同一趟时，相对次序于是等于两件事实发生的先后（同一个 check 阶段按登记次序跑），
   * 而不是「一个微任务对上一个宏任务」这种与事实无关的次序。
   * 这里会出什么错：在事件里直接发一片，次数是每条一片（客户端按跨度摘行就摘错）；
   * 或者两片用不同的调度（一片微任务、一片宏任务），同一次撤回带着排队变化时，客户端看到
   * 「消息没了」排在「排队区变了」前面，而那两件事在宿主这边是反过来的。代价认在这里：撤回
   * 的回执有可能比这一片先到（回执那一路只有微任务）—— 那一片是幂等的「从这条起往后 N 条不要了」，
   * 晚一拍不会摘错行。
   */
  private noteRemoval(messageId: string, at: number): void {
    this.pendingRemovals.push({ messageId, at });
    if (this.removalFlushQueued) return;
    this.removalFlushQueued = true;
    setImmediate(() => {
      this.removalFlushQueued = false;
      this.removalOrder = undefined;
      this.flushRemovals();
    });
  }

  /**
   * 把攒下的那几条按「这一批开删时下标连号」分段，一段一片：`messageId` 是这一段的头一条、
   * `removed` 是这一段的条数（`updates.ts` 那个变体的口径）。
   * 连号是客户端不摘错行的全部依据：它手上那几行就是库里这几行，而这一段在库里是挨着删的，
   * 于是「从这一条起往后 N 条不要了」这句话在它那儿落的是同样那几行。
   * 不连号的另起一段：宁可多发一片，也不让客户端按一个只对了一半的跨度去摘行。
   */
  private flushRemovals(): void {
    const pending = this.pendingRemovals;
    this.pendingRemovals = [];
    let head: { messageId: string; at: number } | undefined;
    let count = 0;
    for (const item of pending) {
      // 段内相邻：下一跳就是头一条往后 `count` 格（删掉的那几条在这一格里已经不占了）
      if (head !== undefined && item.at === head.at + count) {
        count += 1;
        continue;
      }
      if (head !== undefined) this.sendRemoval(head.messageId, count);
      head = item;
      count = 1;
    }
    if (head !== undefined) this.sendRemoval(head.messageId, count);
  }

  /** 一片 `_message_removed`：从 `messageId` 那一条起、往后 `removed` 条不要了 */
  private sendRemoval(messageId: string, removed: number): void {
    this.emitUpdate({ sessionUpdate: "_message_removed", messageId, removed });
  }

  /** 这一把键已经收下的那一句：队列里的先看，取走之后的靠消息那一行 */
  private keyed(
    key: string,
  ): { id: string; content: AgentNS.MessageContent | undefined } | undefined {
    for (const entry of this.store.sessionInbox.listBySession(this.id)) {
      if (entry.key === key) return { id: entry.id, content: entry.content };
    }
    const row = this.store.sessionMessages.byKey(this.id, key);
    return row === undefined ? undefined : { id: row.id, content: row.content };
  }

  /**
   * 工具在哪个目录里干活：这一段会话挂的那个项目行现取，造执行体那一刻读一次交给内核。
   * 项目行认不出来时退回宿主进程的工作目录并记一句 —— 工具因为这一格失败的话，模型看到的是
   * 「读不到文件」，方向就错了。
   * 这里会出什么错：从会话名或进程目录去推，工具在一台同时开着好几个项目的宿主里读到别人的文件。
   */
  private workspaceCwd(): string {
    const row = this.row();
    const workspace = row === undefined ? undefined : this.store.workspaces.get(row.workspaceId);
    if (workspace === undefined) {
      this.app.log.warn(
        `Cannot resolve the workspace directory of session "${this.id}": its row points at no workspace, tools run in "${process.cwd()}"`,
      );
      return process.cwd();
    }
    return resolve(workspace.cwd);
  }

  /** 把这一行的时间推到此刻：一批开跑写一次。行写回只有 `Sessions.patch` 这一条路 */
  private touch(): void {
    this.app.sessions.touch(this.id);
  }
}

/**
 * 这一条消息该不该进库。
 *
 * 进的是两类：助手那一条，与工具结果（`tool`，以及老形状的 `function` —— 内核今天只造 `tool`，
 * 它们是同一件事的两档，`AbortedToolRounds.ts` 判「这一轮是工具回合」时也是两条一起判）。
 *
 * 不进的两类各有各的理由：
 * - `user`：那一句由 `push()` 自己写（它带着幂等键那一格，是账不是转录），从这一条路上再写一次，
 *   同一句话就有两个写入口，而幂等键只在其中一个上；
 * - `system`：那几条各有各的写口 —— 头部那几条提示词与用户级记忆那一句在建会话那一刻写（`Sessions.create`），
 *   交接的断点与换手之后那一句在 `commitSwap` 里写。这一条路再放行一次，它们就各有两个写入口，
 *   而装载历史那一趟内核会给每一条历史补一条定稿事件，那一遍从这里再写一次。
 *
 * 唯一的读者是 `attach()` 里那两处（定稿与改判）—— 两处问同一格，才不会一处放行、一处漏。
 */
function landsInLedger(message: AgentNS.Message): boolean {
  return message.role === "assistant" || message.role === "tool" || message.role === "function";
}

/**
 * 库里那一行排队换回一条投递。档位与来源原样带回来：重启之后那一句仍是原本的那一档。
 * 时间要换形状：库里存的是 epoch 毫秒，内核的 `createdAt` 是 ISO 串（`restore()` 会当场校验它）。
 */
function queuedEntry(entry: InboxEntry): AgentNS.InboxEntryWithContent {
  return {
    // 库里这一行的 id 就是那条用户消息的 id：取件落成消息时用的仍是它
    messageId: entry.id,
    createdAt: new Date(entry.createdAt).toISOString(),
    priority: entry.priority,
    // 库里那一行没有来源就是投递的缺省档：用户自己说的
    source: entry.source ?? { kind: "user" },
    content: entry.content,
  };
}

/**
 * 写进库的那一行：内核那条消息，加上账上那一格（`MessageRow.key`）。
 *
 * 那一格不是消息的一部分（消息的形状归内核 `AgentNS.Message`），所以它只能在这里补。这里只服务
 * 「回话落库」那一头（定稿与改判两处）：投递那一头自己写那一行（`push`，它带的是幂等键）。
 * 三处各摆一份的话，总有一处会把那一格抹掉 —— 抹掉幂等键那一格的代价是同一把键重投就多出第二条。
 *
 * 旧版这里还有第二格（`answers`：「这一条回答答了哪几句」）。它已经删掉：装载判「还欠不欠一轮」
 * 看的是历史末尾那一条（{@link owesRound}），而「同一句话会不会落两遍」由两张表共用的那个 id
 * 回答 —— 那一格解决的是一个不存在的问题。
 */
function ledgerRowOf(message: AgentNS.Message, landing: MessageRow | undefined): MessageRow {
  return {
    ...message,
    ...(landing?.key === undefined ? {} : { key: landing.key }),
  };
}

/**
 * 这一段历史的**末尾**还欠不欠一轮：欠 = 有一句话还没有人答。
 *
 * 判据是协议自带的，不是这一层发明的：请求体停在最后一条「说完了」的消息上（内核
 * `visibleMessages()` 只放行 `completed` 与状态缺着的那两条、且没被 `omit`），于是末尾那一条是
 * 什么，就决定了模型接下来该不该开口。
 *
 * | 末尾 | 判 |
 * |---|---|
 * | 空历史 | 不欠 |
 * | `user` / `tool` / `function` | 欠 —— 一句提问、一份工具结果都在等模型开口 |
 * | `user` 而 `hidden`（宿主注入的那一句，如「工具变更」） | 不欠 —— 不画给人看的那一条不是谁说的话，没人欠它一个回答；而它又在请求体里（`hidden` 不遮模型），于是它会搭着下一句人话一起发出去 |
 * | `system` | 不欠 —— 提示是前言，不是提问 |
 * | assistant `completed` | 不欠 —— 这一轮答完了 |
 * | assistant `abort` | 按「中断处置」那一格（`Agent.abortedMessageStrategy`，就是内核 `repair()` 读的同一格），问内核那一句 `keepsAbortedAnswer`：那半截留得下来就是这一问的回答 → 不欠（出厂 `keep` 且确有内容的那一档）；留不下来（`drop`，或者 `keep` 但一个字都没吐出来）末尾回到那句还没人答的用户话 → 欠 |
 * | assistant `writing` / `pending` / `error` / `unknown` | 欠 —— 这四档都不进请求体，请求会停在前一句用户话上 |
 * | assistant 状态缺着 | 欠 —— 读不出「答完了」的证明，宁可再跑一轮（用户看得见、能取消），不可把话丢了不响 |
 * | 认不出的角色（今天没有哪一处会写它） | 欠 —— 同上，宁可再跑一轮 |
 *
 * 不看的几样：「这一句有没有一条回答指名答过它」（那要一张映射表，而 `messages` 与 `inbox` 以同一
 * 个 id 为键，重复天然被吸收）、`createdAt` 的先后、行的位置、队列里排着几条（队列空不空是
 * {@link Session.restoreQueued} 那一处判的：欠一轮**且**队列空着才由内存叫一轮）。
 *
 * 这里会出什么错：把「读不出来」当成欠（每次唤醒都白跑一轮 —— 旧版那个「只唤醒」的账行永远销不掉，
 * 每次重启都自己醒一次、没人说话）；或者当成不欠（用户压在队列里的那句话重启之后没了，而库里每
 * 一条看着都正常）。
 */
function owesRound(
  history: readonly AgentNS.Message[],
  messageStrategy: AbortedMessageStrategy,
): boolean {
  const tail = history.at(-1);
  if (tail === undefined) return false;
  switch (tail.role) {
    // 一句提问、一份工具结果：都在等模型开口
    case AgentNS.Role.User:
      // 注入的一句话（`hidden`：不画给人看）不是提问 —— 它与 `system` 那几句同一个身份，只是
      // 得用 `user` 才不被 messages 面抬到头部（见 `session/tools.ts` 那一段）。押着它当一句
      // 「用户在等回答」，每一次重启后的唤醒都会白跑一轮，答的还是宿主自己写的那段话
      return tail.hidden !== true;
    case AgentNS.Role.Tool:
    case AgentNS.Role.Function:
      return true;
    // 提示是前言、不是提问：末尾一句系统提示没有人欠它一个回答
    case AgentNS.Role.System:
      return false;
    case AgentNS.Role.Assistant:
      if (tail.status === AgentNS.MessageStatus.Completed) return false;
      // 被中断的那半截按「中断处置」那一格定，判据问内核那一句（`keepsAbortedAnswer`）：留得下来
      // 它就是这一问的回答；留不下来（`drop`，或者 `keep` 但一个字都没吐出来）末尾就回到那句用户话
      if (tail.status === AgentNS.MessageStatus.Aborted) {
        return !keepsAbortedAnswer(tail, messageStrategy);
      }
      // `writing` / `pending` / `error` / `unknown` 四档都不进请求体，请求会停在前一句用户话上；
      // 状态缺着那一档读不出「答完了」的证明 —— 两条都在这里，是这张表的一部分，不是兜底
      return true;
    // 认不出的角色：宁可再跑一轮，不可把话丢了不响
    case AgentNS.Role.Unknown:
      return true;
  }
}

/**
 * 一条消息最多几张素材：与素材域那一条「一张最多 4MB」是同一句话的两半。
 *
 * 数值照旧版 `reference/agents/packages/host/src/modules/api/agent.ts:18`（`MAX_ASSETS_PER_MESSAGE`），
 * 判据照旧版同文件 `assertAssetCount`（271-292 行）：段数在孩子里数、超了在投递之前拒。
 * 放在投递口而不是线上那一层：线上过程与进程内的调用方（`Sessions.post` 那一类）投的是同一条消息，
 * 判据跟着消息走才不会有一边数、一边不数。
 */
const MAX_ASSETS_PER_MESSAGE = 4;

/**
 * 这一条能不能投：空正文不算一条消息，素材张数也有上限。两条都判在写账之前。
 *
 * 空正文判在这里而不是只判在线上的 schema 上：`Session.push` 也是别人直接调的（进程内的调用方
 * 不经过程表），一处判、两边同一个口径；句子是成品句，客户端拿到就能上屏。
 * 这里会出什么错：空串照投，库里多一条没有话的消息、端点还为空话跑一轮，用户看到的是「发出去了，
 * 它不回」。
 */
function assertDeliverable(sessionId: string, content: AgentNS.MessageContent): void {
  if (typeof content === "string" && content.trim() === "") {
    throw new HostError(
      "invalid-params",
      "input-invalid",
      `消息投不进会话「${sessionId}」：正文是空的，没有可投的东西`,
      { entity: "session", sessionId, field: "content" },
    );
  }
  assertAssetCount(sessionId, content);
}

/**
 * 一条消息最多 `MAX_ASSETS_PER_MESSAGE` 张素材。判在投递之前：投出去再拒，用户已经看见它发出去了
 * —— 那一条已经在队列里、也已经落进了历史，「拒」这件事就变成了一次事后报错。
 *
 * 数的是素材段、不是段总数：同一张图在一句话里被引用两次是两段，厂商那边也是两段。判据读的是
 * `blocksOf`（`updates.ts`）：图片块的写法只在那里收窄过一次，这里再认一遍就会有两个「什么算一张图」。
 * 一句话不是段数组，一张都不带，直接过。
 */
function assertAssetCount(sessionId: string, content: AgentNS.MessageContent): void {
  const count = blocksOf(content).filter((block) => block.type === "image").length;
  if (count <= MAX_ASSETS_PER_MESSAGE) return;
  throw new HostError(
    "invalid-params",
    "asset-count-exceeded",
    `消息投不进会话「${sessionId}」：一条消息最多带 ${MAX_ASSETS_PER_MESSAGE} 张图，这一条带了 ${count} 张`,
    { entity: "session", sessionId, field: "content", max: MAX_ASSETS_PER_MESSAGE, count },
  );
}

/**
 * 这一把键已经收下的那一条是不是这一次要投的这一条：两边都收窄成本机块再逐段比。
 * 一句话就是一段文本，所以「同一句话的字符串写法」与「只有一个文本段的写法」在这里是同一件事；
 * 段数组按原序比，文本比文字、素材比那一个 `assetId`（`mimeType` 是登记时抄过来的描述，不是这条
 * 消息说了什么）。
 * 这里会出什么错：只比字符串那一支，同一个键换了一张图的段数组被当成同一句、交回上一回的 id；
 * 或者只比段数不比内容，键被复用在两条不同的话上也没有人报。
 */
function isSameContent(
  landed: AgentNS.MessageContent | undefined,
  asked: AgentNS.MessageContent,
): boolean {
  const before = blocksOf(landed);
  const after = blocksOf(asked);
  if (before.length !== after.length) return false;
  for (let at = 0; at < before.length; at += 1) {
    const landedBlock = before[at];
    const askedBlock = after[at];
    if (landedBlock.type === "text") {
      if (askedBlock.type !== "text" || askedBlock.text !== landedBlock.text) return false;
      continue;
    }
    if (askedBlock.type !== "image" || askedBlock.assetId !== landedBlock.assetId) return false;
  }
  return true;
}
