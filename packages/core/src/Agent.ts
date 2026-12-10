import { AgentError } from "./AgentError.js";
import type { AgentNS } from "./AgentNS.js";
import { Message } from "./Message.js";
import type { AgentContext, ToolCallContext } from "./ToolCallContext.js";
import type { ChatRequest, Model } from "./Model.js";
import type { Tool } from "./Tool.js";
import { applyChunk } from "./applyChunk.js";
import { DENIABLE_HOOKS } from "./Hooks.js";
import type { AgentHooks, HookContext, HookDenial, HookName, HookResult } from "./Hooks.js";
import { inboxMessage } from "./Inbox.js";

export interface AgentDeps {
  readonly model: Model;
  /** 这一段执行体手上那几把工具；缺省一把没有 */
  readonly tools?: readonly Tool[];
  /**
   * 工具调用那一刻的现场从哪儿来：目录与会话身份。缺省时按进程的工作目录兜底。
   * 这里会出什么错：把它当成一个值在造执行体时算一次，换目录的那一天要重建执行体，
   * 而重建会把队列与历史一起丢掉。
   */
  readonly context?: () => AgentContext;
  /** 缺省 one-shot */
  readonly lifetime?: AgentNS.AgentLifetime;
}

/**
 * 执行体：外循环取件，一次请求把回来的增量一面交给订阅方、一面拼进一条 assistant 消息。
 * 每一处接缝上都挂着钩子：`use` 之后按挂上的顺序问一遍，能拒的那四档有判决权。
 *
 * 队列在内存里，里面放的是消息 id：投递那一刻那条用户消息就进了历史，队列只是排着等它轮到。
 * 投递不唤醒也不等它跑，什么时候跑由调用方决定：常驻的那一个由会话里的泵一条一条调 `step`，
 * 只用一次的那一个由 `runOnce` 跑空队列。
 */
export class Agent {
  private model: Model;
  private readonly tools: readonly Tool[];
  private readonly context: (() => AgentContext) | undefined;
  private readonly lifetime: AgentNS.AgentLifetime;
  private readonly inbox: AgentNS.InboxEntry[] = [];
  private readonly history: AgentNS.Message[] = [];
  private readonly deltaListeners = new Set<(messageId: string, delta: AgentNS.Delta) => void>();
  private readonly messageListeners = new Set<
    (message: AgentNS.Message, phase: AgentNS.MessagePhase) => void
  >();
  private readonly takeListeners = new Set<(messageId: string) => void>();
  private readonly stateListeners = new Set<(state: AgentNS.AgentState) => void>();
  private readonly hooks: AgentHooks[] = [];
  private readonly denialListeners = new Set<(denial: HookDenial) => void>();
  /** `onStart` 只报一次：第一次开跑之前 */
  private reportedStart = false;
  /** 上一次发出去的那个状态：只在值真的变了时才通知订阅方 */
  private reportedState: AgentNS.AgentState = "idle";
  /** 输入闸：关着时不再收新话（投递被拒，队列一个字节不动） */
  private inputPausedValue = false;
  /** 输出闸：关着时不从队列里取新活（手上那一批照常跑完） */
  private outputPausedValue = false;
  private closed = false;
  /** 空队列时等着下一件投递的那一处；投递、关门都从这一格叫醒它 */
  private arrival: (() => void) | undefined;
  /** 正在进行的那一轮的中止开关；没有进行中的那一轮时为空 */
  private turn: AbortController | undefined;

  constructor(deps: AgentDeps) {
    this.model = deps.model;
    this.tools = deps.tools ?? [];
    this.context = deps.context;
    this.lifetime = deps.lifetime ?? "one-shot";
  }

  /**
   * 挂一组钩子：按挂上的顺序跑，能拒的那四档里第一个拒绝就短路。
   * 同一组挂两次就是跑两遍 —— 这里不去重，钩子归谁管由挂它的那一方负责。
   * 挂上之前已经过去的那几档不补问，`onStart` 尤其：那一段执行已经开跑，再问一次「开跑了没有」
   * 没有意义。
   */
  use(hooks: AgentHooks): void {
    this.hooks.push(hooks);
  }

  /**
   * 此刻在干什么：派生出来的，不是另有一个人置位。
   * 一条回话正在跑时它就是 `working`（队列里压着几句也一样：那几句还没轮到，正是「在跑」这个
   * 事实的一部分）；跑完了才按队列分 `pending` / `idle`。
   * 输出闸关着时一律是 `idle`：那时队列里压着几条也 **不叫待取** —— 没有人会来取它们，取的人
   * 在闸上等。闸关着而状态写成待取，界面上就分不出「一会儿就跑」与「等你按继续」。
   * 这里会出什么错：让投递去置位 —— 一轮跑到一半时投一句，状态会从 `working` 被盖成 `pending`，
   * 界面上正在出字的那一段显示成「没在跑」，而那正是投递最常发生的一刻。
   */
  get state(): AgentNS.AgentState {
    if (this.turn !== undefined) return "working";
    if (this.outputPausedValue) return "idle";
    return this.inbox.length > 0 ? "pending" : "idle";
  }

  /** 输入闸关着没有：关着时 `push` 交回一句拒收的句子，不入队 */
  get inputPaused(): boolean {
    return this.inputPausedValue;
  }

  /** 输出闸关着没有：关着时 `take` 不从队列里取，在闸上等 */
  get outputPaused(): boolean {
    return this.outputPausedValue;
  }

  /**
   * 两道闸一次设定，给到的才动。
   *
   * 只翻开关：输出闸关着时不取新活，已经取在手上的那一批照常跑完（账 2.7）；输入闸关着时不收
   * 新话。开闸只是叫醒等在闸上的取件，替它取走是另一件事 —— 两处同时取会一起写 `messages`。
   * 这里会出什么错：把「关闸」做成「清空队列」或「掐掉在途那一轮」—— 前者丢了用户说的话，
   * 后者把暂停变成了中断；中断是另一件事（`abort`）。
   */
  setGates(gates: { readonly inputPaused?: boolean; readonly outputPaused?: boolean }): void {
    if (gates.inputPaused !== undefined) this.inputPausedValue = gates.inputPaused;
    if (gates.outputPaused !== undefined) this.outputPausedValue = gates.outputPaused;
    this.wakeArrival();
    this.syncState();
  }

  /** 还排在队列里、没被取走的条数：界面靠它回答「这一句什么时候轮到我」 */
  get queued(): number {
    return this.inbox.length;
  }

  /**
   * 换一台模型：只换下一轮请求要用的那一台，队列、历史、进行中的那一轮一个字不动。
   * 已经在跑的那一轮在用开跑那一刻抓住的那一台 —— 换模型不该把一条已经发出去的请求掐掉重发，
   * 那半截回话会跟着作废，用户看到的是同一句问话答了两遍。
   */
  setModel(model: Model): void {
    this.model = model;
  }

  get messages(): readonly AgentNS.Message[] {
    return this.history;
  }

  /**
   * 投递一条，交回那条消息的 id。
   * 投递只排队：这一句要等到被取走那一刻才进历史，订阅方也到那一拍才收到它。中间隔着的是「排在
   * 前头的那几步」——队列里排着的话，历史里还没有它，这一点让急档能在两次请求之间插进来
   * 而不把上一轮的工具结果撞散（那些结果必须紧跟在请求它们的那条回话后面）。
   * 这里会出什么错：投递那一刻就插进历史，它落在工具结果之前，下一次请求里一次工具调用与它的
   * 结果中间夹了一句别人的话，端点会把整段请求拒掉。
   */
  push(entry: AgentNS.InboxEntry): string {
    if (this.closed) {
      throw new AgentError("agent-closed", "Cannot accept input: the agent is closed");
    }
    if (this.inputPausedValue) {
      throw new AgentError(
        "input-paused",
        "Cannot accept input: this agent is not taking new messages (its input gate is closed)",
      );
    }
    this.inbox.push(entry);
    // 投递这一刻就报一次：用户按下回车时客户端要看见自己那句，而不是等轮到它跑
    // （排队区里排着的时候它还没进历史，所以这一条报的是「说了」，不是「落地了」）
    const message = inboxMessage(entry);
    for (const listener of this.messageListeners) listener(message, "finished");
    // 投递只让状态「可能」变：这一轮在跑时它仍是 working，什么都不会发出去
    this.syncState();
    this.wakeArrival();
    return entry.messageId;
  }

  /**
   * 清掉还没被取走的那几条，交回条数。清的是内存队列，库里的账由调用方跟着划。
   * 只清一处会分叉：只清账，这一趟照样把它们跑掉；只清内存，重启之后那几行又回来了。
   * 这里会出什么错：把清队列做成「关门」——关掉之后这一段再也投不进话，而用户要的只是丢掉
   * 排着的那几句。
   */
  clearInbox(): number {
    const cleared = this.inbox.length;
    this.inbox.length = 0;
    this.syncState();
    return cleared;
  }

  /**
   * 唤醒时一次性装填：库里那一份历史整段按序放进来，还没被取走的那几条紧接着排进队列。
   * 装填只在这一刻做一次，装完状态落在队列非空就是 `pending`、空了就是 `idle`。
   * `pending` 交上来的是整条消息而不是只有 id：队列那一行带着正文，历史里缺了那一条时按它补回最末，
   * 取件那一拍才找得到这一句。
   * 这里会出什么错：装完不叫醒等在那里的取件，队列里那几条要等下一句投递才动；或者状态停在
   * `idle`，订阅挂上来先报一句「没在跑、也没有在等」，客户端把还压着的那几句当成已经跑完了。
   */
  restore(history: readonly AgentNS.Message[], pending: readonly AgentNS.InboxEntry[]): void {
    if (this.history.length > 0 || this.inbox.length > 0) {
      throw new AgentError(
        "agent-restored",
        `Cannot restore: the agent already holds ${this.history.length} messages and ${this.inbox.length} queued entries`,
      );
    }
    for (const message of history) this.history.push(message);
    const known = new Set(this.history.map((message) => message.id));
    for (const entry of pending) {
      if (!known.has(entry.messageId)) {
        this.history.push(inboxMessage(entry));
        known.add(entry.messageId);
      }
      // 档位跟着那一行一起装回来：重启之后急档还是急档
      this.inbox.push(entry);
    }
    this.syncState();
    this.wakeArrival();
  }

  /**
   * 撤回到某一条之前：这一条与它之后的全部消息都从历史里去掉（含它自己），交回去掉的条数。
   * 队列与状态一概不动 —— 调用它的那一处已经核过「既没在跑、也没压着条目」，所以这里没有第二条
   * 线索要收拾。
   * 这里会出什么错：只去掉这一条而留着它后面的，被撤那一问之前的话还在，下一轮请求会把一段已经
   * 作废的对话接下去答；或者把这条留在账上，重启之后装回来的还是整段。
   */
  rewind(messageId: string): number {
    const at = this.history.findIndex((message) => message.id === messageId);
    if (at < 0) {
      throw new AgentError(
        "message-missing",
        `Cannot rewind to message "${messageId}": it is not in the history`,
      );
    }
    const removed = this.history.length - at;
    this.history.length = at;
    return removed;
  }

  /**
   * 中止进行中的那一轮：请求带着这个信号发出去，`fetch` 与流的读取都在它上面停。
   * 那一轮的 assistant 消息留在历史里，`finish_reason` 标成 `cancelled`；这一轮照常收尾，
   * 状态按队列空不空落回 `idle` / `pending`，门没有关，下一句照样投得进来。
   * 同时关上输出闸（账 2.4：中断 = 掐在途 + 关输出闸）：掐掉这一轮之后不自动往下取，
   * 队列里压着的那几句等人按继续。
   * 没有进行中的那一轮时只是关上输出闸。
   * 这里会出什么错：把中止当成一次失败抛给调用方，那一轮在线上就成了 `error` —— 用户点的是停止，
   * 客户端会把一次主动的停止显示成一次事故；或者顺手把门关上，停了之后这一段会话就再也投不进话。
   */
  abort(): void {
    this.turn?.abort();
    this.setGates({ outputPaused: true });
  }

  /**
   * 关门：不再取件。正等着下一件的那一处在这一拍醒来，`step` 交回 false，外循环于是收工；
   * 队列里还压着的那几条留在队列里，之后由装填它的那一方按账交回来。
   * 关掉之后 `push` 报 `agent-closed`：这一段执行已经没有谁接着跑它。
   * 这里会出什么错：只置一个标记而不叫醒等在那里的取件，那一趟执行就永远等在下一件投递上，
   * 它握住的历史与订阅也没有谁解得开。
   */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.wakeArrival();
  }

  /**
   * 跑一条：队列空就等着下一件，关门了交回 false。
   *
   * 一条跑完把状态收回（排队区还有人就是 `pending`，没人就是 `idle`）；这一条抛了错也照样收，
   * 不然状态停在 `working`，之后每一片都被当成「还在跑」。
   * 这里会出什么错：把「队列空」当收工返回，常驻执行体的外循环要一轮一轮重起，
   * 一段会话于是变成一串互不相干的执行，两条订阅会各跑一趟抢同一个队列。
   */
  async step(): Promise<boolean> {
    const entry = await this.take();
    if (entry === undefined) return false;
    try {
      await this.runTurn(entry);
    } finally {
      // 这一条跑完了（成或败）都按队列重新算一遍：不然状态停在 working，之后每一片都被当成「还在跑」
      this.syncState();
    }
    await this.reportIdle();
    return true;
  }

  /**
   * 跑空队列：等来第一件、一件一件跑，队列空了收工。给只用一次的执行体用。
   * 第一件要等，是因为投递与订阅是线上两条独立的过程，谁先到不由这里决定 —— 订阅先到时队列
   * 还是空的，直接收工会让随后那句话没人取。
   */
  async runOnce(): Promise<readonly AgentNS.Message[]> {
    try {
      await this.step();
      while (this.inbox.length > 0) await this.step();
    } finally {
      if (this.lifetime === "one-shot") this.close();
      this.syncState();
    }
    return this.history;
  }

  /**
   * 每片增量交给订阅方，连同它要拼进去的那条消息的 id；交回的那个函数把这一处订阅摘掉。
   * 这里会出什么错：只给增量不给 id，订阅方在多轮对话里分不出哪几片属于同一条消息，只能自己按
   * 「换了一轮」去猜，猜错就把上一轮的片拼进这一条消息。
   */
  onDelta(listener: (messageId: string, delta: AgentNS.Delta) => void): () => void {
    this.deltaListeners.add(listener);
    return () => {
      this.deltaListeners.delete(listener);
    };
  }

  /**
   * 一条 assistant 消息报两次：新建时一次、定稿时一次，两次给的是同一个对象，靠 `phase` 分开。
   * 定稿是这一轮 `model.run` 收完那一刻，此时 `applyChunk` 已经把 `finish_reason` 与 `usage` 落在
   * 这条消息上；这一轮抛了错就没有定稿这一次。用户那条只报一次，相位是 `finished`。
   * 这里会出什么错：只在定稿时报，订阅方在流走完之前一个字都看不到；只报新建，收到的那条正文永远是空的。
   */
  onMessage(listener: (message: AgentNS.Message, phase: AgentNS.MessagePhase) => void): () => void {
    this.messageListeners.add(listener);
    return () => {
      this.messageListeners.delete(listener);
    };
  }

  /**
   * 一条排队条目被取走的那一刻报到这一处，给的是那条用户消息的 id；交回的那个函数把这一处订阅摘掉。
   * 取走之后它就不再排队了 —— 队列的账要在这一拍划掉，而不是等到这一轮跑完。
   * 这里会出什么错：等到跑完再报，中途崩掉的那一轮回来时队列里已经没有它、账上却还有，
   * 库里那一行就成了永远删不掉的一条。
   */
  onTake(listener: (messageId: string) => void): () => void {
    this.takeListeners.add(listener);
    return () => {
      this.takeListeners.delete(listener);
    };
  }

  /**
   * 钩子拒了一次请求或一次调用时报到这一处，交回的那个函数把这一处订阅摘掉。
   * 被拒的调用那句理由还会交给模型当正文；被拒的请求什么痕迹都不留，所以这一处是它唯一能被
   * 看见的地方。
   */
  onDenied(listener: (denial: HookDenial) => void): () => void {
    this.denialListeners.add(listener);
    return () => {
      this.denialListeners.delete(listener);
    };
  }

  /**
   * 状态真的变了才发，同一个值连着两次不发；交回的那个函数把这一处订阅摘掉。
   * 这里会出什么错：每次赋值都发，订阅方按状态变化计数的地方会把一次收工记成两次。
   */
  onState(listener: (state: AgentNS.AgentState) => void): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  /**
   * 把此刻的派生状态报出去，值真变了才报。
   *
   * 状态由 `get state` 算，写入口只有这一处：投递、装填、一轮开跑与收尾各叫它一次。
   * 这里会出什么错：每次赋值都发，订阅方按状态变化计数的地方会把一次收工记成两次。
   */
  private syncState(): void {
    const state = this.state;
    if (state === this.reportedState) return;
    this.reportedState = state;
    for (const listener of this.stateListeners) listener(state);
  }

  private wakeArrival(): void {
    const notify = this.arrival;
    this.arrival = undefined;
    notify?.();
  }

  /**
   * 手上没活、队列也空的那一拍：报一次闲。
   * 只在一条真的跑完之后问，所以连投几句只在最后一句之后报一次；队列里还压着的属于下一轮，
   * 不并进这一拍。抛错收场的那一轮不问：那一轮没有收口，这时报闲等于把一个失败盖成一个可以
   * 交接的时点。
   * 这里会出什么错：每跑完一条就报，连投三句报三次，挂在闲上的交接会连着发起三次。
   */
  private async reportIdle(): Promise<void> {
    if (this.closed || this.turn !== undefined || this.inbox.length > 0) return;
    await this.dispatch("onIdle", { agent: this });
  }

  /**
   * 一档钩子问一遍：按挂上的顺序，前一个收完再问下一个。
   * 能拒的那四档里，第一句字符串就是判决 —— 交回去，后面的钩子不再问；其余档位交回什么都丢掉，
   * 让它们短路等于「一个只是返回了字符串的钩子把后面所有钩子都跳过」。
   * 这里会出什么错：判决排到循环外面才看，后面的钩子已经跑过一遍；或者把不能拒的那几档也短路了，
   * 而它们的返回值本来就没有读者。
   */
  private async dispatch(name: HookName, ctx: HookContext): Promise<string | undefined> {
    const deniable = DENIABLE_HOOKS.has(name);
    for (const hooks of this.hooks) {
      const hook = hooks[name] as ((ctx: HookContext) => HookResult) | undefined;
      if (typeof hook !== "function") continue;
      const result = await hook.call(hooks, ctx);
      // 判决只认一句字符串：函数体写了 `() => list.push(…)` 的地方交回的是数组长度，那不是拒绝
      if (typeof result !== "string" || !deniable) continue;
      this.reportDenial({ hook: name, reason: result });
      return result;
    }
    return undefined;
  }

  private reportDenial(denial: HookDenial): void {
    for (const listener of this.denialListeners) listener(denial);
  }

  private async take(): Promise<AgentNS.InboxEntry | undefined> {
    for (;;) {
      // 关门的判据在取件之前：关掉之后队列里还压着的那几条不再开跑，它们留在账上等下一次装填
      if (this.closed) return undefined;
      // 输出闸关着：不从队列里取，在闸上等。已经取在手上的那一批不受影响（账 2.7）
      if (this.outputPausedValue) {
        await this.waitFor(() => !this.outputPausedValue || this.closed);
        continue;
      }
      const entry = this.inbox.shift();
      if (entry !== undefined) {
        for (const listener of this.takeListeners) listener(entry.messageId);
        return entry;
      }
      await this.waitFor(() => this.inbox.length > 0 || this.closed);
    }
  }

  /**
   * 一条投递落地：那一句进历史（已经在里面的不重复插）。
   * 队列那一行带着正文，历史里本来就有的那一份算数：重启之后库里两份都在，再插一次会多出一条
   * 一模一样的话。
   */
  private settle(entry: AgentNS.InboxEntry): AgentNS.Message {
    const known = this.history.find((message) => message.id === entry.messageId);
    if (known !== undefined) return known;
    const message = inboxMessage(entry);
    this.history.push(message);
    // 这一拍不再报一次：投递那一刻已经报过，同一条消息报两次客户端会画成两条
    return message;
  }

  /**
   * 两次请求之间那一拍：队列里有急档就取走。
   * 只看急档：缓档属于下一批，等外循环取件（那一头按队列次序取，急档被留在后面，正是「缓」
   * 该有的样子）。落地的那几句接在这一次请求的最后，下一次请求带着它们。
   * 这里会出什么错：把这一拍放到请求之前——那几句就与本轮的开场话扤进同一次请求，模型在一条
   * 回话里答两个问题。
   */
  private landHigh(): AgentNS.Message[] {
    const landed: AgentNS.Message[] = [];
    for (let at = 0; at < this.inbox.length;) {
      const entry = this.inbox[at];
      if (entry === undefined || entry.priority !== "high") {
        at += 1;
        continue;
      }
      this.inbox.splice(at, 1);
      landed.push(this.settle(entry));
      for (const listener of this.takeListeners) listener(entry.messageId);
    }
    if (landed.length > 0) this.syncState();
    return landed;
  }

  /**
   * 等人叫醒，醒来先看一眼条件成不成立。
   * 这里会出什么错：只在挂等待之前查一次，事情落在检查与挂等待之间时它叫醒的那个人还不存在，
   * 这一次等待就永远没人来叫；反过来不做这一查就挂上，条件已经成立时同样等不到。
   */
  private async waitFor(ready: () => boolean): Promise<void> {
    if (ready()) return;
    await new Promise<void>((resolve) => {
      this.arrival = resolve;
      if (ready()) this.wakeArrival();
    });
  }

  /**
   * 一轮：请求、看回来的那条带不带工具调用，带就逐把执行、把结果接进这一轮的请求体再问一次。
   * 续行判据只有一条 —— 刚才那条回话带了工具调用；没有就收尾。
   * 请求体从「取走的那一句」开始且只接这一轮自己追加的那几条：开跑之后新投进来的几句属于
   * 后面那一轮，混进这次请求会让模型在一条回话里答两个问题。
   * 内循环开跑那一格是门：拒了就是这一次请求根本不发生，这一轮就此收尾，一条 assistant 都不留。
   * 这里会出什么错：把工具调用当成收尾，模型说要调的那几把没人跑，用户在界面上只看到一条空回话；
   * 或者把工具的结果插在别的消息后面，下一轮请求变成一条对不上号的工具消息。
   */
  private async runTurn(entry: AgentNS.InboxEntry): Promise<void> {
    const message = this.settle(entry);
    const at = this.history.findIndex((candidate) => candidate.id === message.id);
    if (at < 0) {
      throw new AgentError(
        "message-missing",
        `Cannot run the turn: message "${message.id}" is not in the history`,
      );
    }
    // 出网的那一份是拷贝：钩子改它、工具结果接在它后面，都不落在历史里
    const body: AgentNS.Message[] = this.history.slice(0, at + 1);
    // 开关先挂上再报状态：报状态会同步叫到订阅方，那一拍里来的中止要能落在一个已经挂上的开关上
    const turn = new AbortController();
    this.turn = turn;
    this.syncState();
    try {
      if (!this.reportedStart) {
        this.reportedStart = true;
        await this.dispatch("onStart", { agent: this });
      }
      await this.dispatch("outerLoopStart", { agent: this });
      try {
        for (;;) {
          const request: ChatRequest & { messages: AgentNS.Message[] } = {
            messages: body,
            tools: this.toolDefs(),
          };
          // 门排在造回话之前：被拒的那一趟连一条空的 assistant 都不留
          if ((await this.dispatch("onInnerLoopStart", { agent: this, request })) !== undefined) {
            return;
          }
          const reply = await this.requestOne(request, turn);
          const calls = turn.signal.aborted ? [] : (reply.tool_calls ?? []);
          body.push(reply, ...(await this.runTools(calls, turn.signal)));
          await this.dispatch("onInnerLoopEnd", { agent: this, request });
          if (turn.signal.aborted || calls.length === 0) break;
          // 这一次请求与它带来的工具都跑完了，下一次请求还没开始：急档就在这一拍插进来
          body.push(...this.landHigh());
        }
      } finally {
        await this.dispatch("outerLoopEnd", { agent: this });
      }
    } finally {
      if (this.turn === turn) this.turn = undefined;
    }
  }

  /**
   * 一条 assistant 消息的完整一生：进历史、逐片拼、定稿，交回拼好的那一条。
   * 请求体由调用方递进来（钩子可能已经改过它），这里只管发出去。
   * 中止不是失败：请求是这一侧掐掉的，`fetch` 与流的读取会以各自的样子抛，所以判据是信号本身，
   * 不是抛出来的那个错误的形状；那一轮的回话标成 `cancelled` 照常定稿。
   */
  private async requestOne(request: ChatRequest, turn: AbortController): Promise<AgentNS.Message> {
    const reply = new Message({ role: "assistant", content: [] });
    this.history.push(reply);
    // 新建：此刻正文还是空的，要等定稿那一次才有内容
    for (const listener of this.messageListeners) listener(reply, "created");
    try {
      for await (const delta of this.model.run(request, turn.signal)) {
        // 订阅方先拿到这一片原件，再有人把它拼进消息：反过来，订阅方看到的是拼过之后的拷贝，
        // 与 `applyChunk` 的规则脱钩
        for (const listener of this.deltaListeners) listener(reply.id, delta);
        applyChunk(reply, delta);
      }
    } catch (cause) {
      if (!turn.signal.aborted) throw cause;
      reply.finish_reason = "cancelled";
    }
    // 定稿：这一条消息的流收完了，上面那条循环已经把每一片拼进了同一条消息
    for (const listener of this.messageListeners) listener(reply, "finished");
    return reply;
  }

  /**
   * 一条回话里的几把工具：一起发出去（它们互不依赖），写回历史按 `tool_calls` 的顺序。
   * 「跑完了」报在整批写回之后：报在写回之前，钩子抛错会在历史里留下一次没有回答的调用，下一轮
   * 请求带着它出去，端点会整段拒掉。
   * 这里会出什么错：按完成先后写回，模型拿到的几段参数与它说出口的顺序对不上，
   * 下一轮请求里 `tool_call_id` 与内容各自错位。
   */
  private async runTools(
    calls: readonly AgentNS.ToolCall[],
    signal: AbortSignal,
  ): Promise<AgentNS.Message[]> {
    const outcomes = await Promise.all(calls.map((call) => this.runTool(call, signal)));
    for (const outcome of outcomes) this.history.push(outcome.message);
    for (const outcome of outcomes) {
      if (outcome.ran) await this.dispatch("onToolEnd", { agent: this, call: outcome.call });
    }
    return outcomes.map((outcome) => outcome.message);
  }

  /** 一次调用交回的那条消息、那次调用本身，以及它是不是真的碰上了工具 */
  private async runTool(
    call: AgentNS.ToolCall,
    signal: AbortSignal,
  ): Promise<{ call: AgentNS.ToolCall; message: AgentNS.Message; ran: boolean }> {
    const { output, ran } = await this.invokeTool(call, signal);
    // 一段文字折成一个文本块；工具交回来的块（看图的图片块）原样摆进正文
    const content =
      typeof output === "string" ? [{ type: "text" as const, text: output }] : [...output];
    const message = new Message({ role: "tool", content });
    if (call.id !== undefined) message.tool_call_id = call.id;
    return { call, message, ran };
  }

  /**
   * 一次调用的结果：名字不认识、被钩子拒了、参数不是 JSON、工具自己抛了，都折成一句话交回去。
   * 工具的错误不该停这一轮 —— 模型要能看见它错了，并且自己决定是换一个参数还是换一条路。
   * `ran` 说的是这一次真的碰上了工具：被拒的与不认识的那两种都没有跑过，`onToolEnd` 因此不发。
   * 这里会出什么错：把拒绝也当成跑过了往下问，收尾那一头拿到一次没有开头的结束。
   */
  private async invokeTool(
    call: AgentNS.ToolCall,
    signal: AbortSignal,
  ): Promise<{ output: string | readonly AgentNS.ContentBlock[]; ran: boolean }> {
    const name = call.function?.name ?? "";
    const tool = this.tools.find((candidate) => candidate.name === name);
    try {
      if (tool === undefined) {
        // 拒绝句就是给模型的那条正文：点名了一个手上没有的工具，回什么话由钩子说
        const refused = await this.dispatch("onUnknownTool", { agent: this, call });
        return { output: refused ?? `Cannot call "${name}": no such tool`, ran: false };
      }
      const refused = await this.dispatch("onToolStart", { agent: this, call });
      if (refused !== undefined) return { output: refused, ran: false };
      const raw = call.function?.arguments;
      let input: unknown = {};
      if (raw !== undefined && raw !== "") {
        try {
          input = JSON.parse(raw) as unknown;
        } catch (cause) {
          return {
            output: `Cannot call "${name}": the arguments are not JSON (${describe(cause)})`,
            ran: false,
          };
        }
      }
      // 现场在调用那一刻现取：同一段执行体换了目录之后，下一把工具拿到的是新目录
      return { output: await tool.call(input, this.callContext(signal)), ran: true };
    } catch (cause) {
      // 钩子抛了也走这里：那一次调用少一条回答，下一轮请求里它就没有配对的结果
      return { output: `Cannot call "${name}": ${describe(cause)}`, ran: false };
    }
  }

  /**
   * 工具调用那一刻的现场：有来源就现取，没有就按进程工作目录兜底。
   * 不经会话造出来的执行体（测试、一次性调用）走的就是兜底那一条。
   */
  private callContext(signal: AbortSignal): ToolCallContext {
    const context = this.context?.();
    if (context === undefined) return { cwd: process.cwd(), signal };
    return { cwd: context.cwd, signal, sessionId: context.sessionId };
  }

  /** 交给方言的工具声明：名字、一句说明、一份参数 schema */
  private toolDefs(): readonly AgentNS.ToolDefine[] {
    return this.tools.map((tool) => ({
      type: "function",
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    }));
  }
}

/** 一句话说清一个来路不明的失败；不是 `Error` 时按字面转，交回给模型的那一条因此不会空着 */
function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
