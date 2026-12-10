import { resolve } from "node:path";

import { Agent, inboxMessage, textEntry } from "@ai-zen/agents-core";
import type { AgentNS, Model, Tool } from "@ai-zen/agents-core";

import type { App } from "../app/App.js";
import { assetIdsOf } from "../asset/Assets.js";
import { HostError } from "../shared/hostError.js";
import type { InboxEntry, MessageRow } from "../store/Store.js";
import type { SessionRow } from "./records.js";
import type { SessionUpdate } from "./updates.js";

/**
 * 一段会话的活物：身份、它身上那个 agent，以及把 agent 一条一条跑下去的那一趟外循环。
 * 消息与队列的账由它写：它同时握着 agent（真身）与 store（账）。
 * 这里会出什么错：行每次现取，谁想让会话出现在某处却只把行递过去，那一处就永远看不到 agent 的
 * 状态与正在拼的那条消息。
 */
export type SessionDeps = Pick<App, "sessions" | "store" | "assets">;

export class Session {
  /** 唤醒时造一次，之后一直是同一个：会话还没结束，它手里的历史与订阅都指着它 */
  readonly agent: Agent;

  private readonly turnListeners = new Set<(failure: unknown) => void>();
  private readonly closeListeners = new Set<() => void>();
  private readonly updateListeners = new Set<(update: SessionUpdate) => void>();

  constructor(
    private readonly app: SessionDeps,
    readonly id: string,
    model: Model,
    /** 这一次唤醒现算出来的那几把工具（装配的结果），不是根上的一份全局名单 */
    tools: readonly Tool[],
  ) {
    // 工具调用那一刻的现场从这一段会话现取：目录是它挂的那个项目的行，身份是它自己
    this.agent = new Agent({
      model,
      tools,
      lifetime: "resident",
      context: () => this.toolContext(),
    });
    // 取件那一拍队列里已经少了一条，库里那一行跟着删：账与队列说的是同一件事
    this.agent.onTake((messageId) => {
      this.store.inbox.delete(messageId);
    });
    // 回话那条在定稿那一拍整条落库：此刻正文不再变，此后再写都是同一份
    this.agent.onMessage((message, phase) => {
      if (message.role !== "assistant" || phase !== "finished") return;
      this.store.messages.upsert(this.id, message);
    });
    // 每一轮真的开跑在这一拍把行的时刻推到当下：列表按 `updatedAt` 回答「哪一段最近动过」，
    // 只在建行那一刻写一次的话，重启之后列表还按建会话那天的先后排
    this.agent.onState((state) => {
      if (state === "working") this.touch();
    });
    void this.pump();
  }

  /**
   * 拆掉这一段会话：进行中的那一轮中止、外循环收工，这一条从活物表里删掉，**没被取走的那几句作废**
   * （内存队列随执行体一起丢，库里那几行排队也一并删掉）。行与历史留在原处：下一次唤醒照那一份装回来。
   * 这里会出什么错：只删活物表里那一条而不叫停外循环，那一趟执行永远等在下一件投递上，
   * 它握着的订阅、请求与历史也没有谁解得开；只叫停不删，`get` 还会交回一个已经拆掉的活物；
   * 不划掉排队账，下一次唤醒会把「用户已经放弃的那几句」接着跑一遍。
   */
  kill(): void {
    // 先掐断进行中的那一轮：不掐的话，这一条从活物表里消失之后那个请求还挂在端点上
    this.agent.abort();
    this.agent.close();
    this.store.inbox.clear(this.id);
    this.app.sessions.forget(this.id);
  }

  private get store() {
    return this.app.store;
  }

  /** 行每次现取，不存第二份 */
  row(): SessionRow | undefined {
    return this.app.sessions.row(this.id);
  }

  /**
   * 把这段会话装回内存：库里那一份历史整段按序放进执行体，还没被取走的那几条重新排队。
   * 装完以后权威份就是内存那一份，库退回账的位置。历史与队列都空着时照常装（装出来的就是一段空的），
   * 不报错。
   * 队列账里已经跑过的那几条不入队，并从账上删掉：同一句话第二次跑一遍，用户看见的是回话出现两条。
   * 这里会出什么错：只装历史不装队列，重启之后那几句话还在账上等着、却永远没有一轮去取；
   * 只装队列不装历史，回来的那一轮请求体里没有前言，模型把接话当成一个新话题。
   */
  restore(): void {
    const history = this.store.messages.listBySession(this.id);
    const entries = this.store.inbox.listBySession(this.id);
    const pending = entries.filter((entry) => !answeredAlready(history, entry.id));
    const stale = entries.filter((entry) => !pending.includes(entry));
    if (stale.length > 0) {
      // 一段会话的队列账整段都过期了就一次清空；还剩着要跑的就只划掉过期那几行
      if (pending.length === 0) this.store.inbox.clear(this.id);
      else for (const entry of stale) this.store.inbox.delete(entry.id);
    }
    this.agent.restore(history, pending.map(queuedEntry));
    // 历史里引用到的素材一并装进内存：之后拼请求体那一拍不碰盘，同一段历史重发一次也逐字节相同
    for (const message of history) {
      for (const assetId of assetIdsOf(message.content)) this.app.assets.remember(assetId);
    }
  }

  /**
   * 投递一句话：交回那条用户消息的 id，账先落、排队后落。
   * 幂等键先看队列账（那几条而已），再看消息账：取件会把 inbox 那一行删掉，而键要说的是「这一句
   * 还在」，所以它跟着消息那一行活到最后。
   * 两行账先写、写成了才进内存：库写失败时客户端收到失败，而这一句也没有留在历史与队列里 ——
   * 反过来先写内存，失败的那一句照样会被跑掉，客户端却以为没发出去，于是重投一次就成了两遍。
   * 这里会出什么错：只在队列里记一把键，同一条消息重投就多出一条用户消息、端点再为它跑一轮；
   * 或者键记在一张不随消息删的表里，消息删了重投还交回一个已经不存在的 id。
   */
  push(input: {
    text: string;
    idempotencyKey?: string;
    /** 急档能在两次请求之间被取走，缓档等手上这一批跑完；不给就是急档 */
    priority?: AgentNS.InboxPriority;
    /** 不给就是用户自己说的：别人寄来的那几类才在正文顶上留一行注释 */
    source?: AgentNS.InboxSource;
  }): { messageId: string } {
    // 输入闸关着：不入队、也不写账。先问再写 —— 账写成了才被核心拒掉的话，这一句在库里、
    // 却不在队列里，下一次唤醒会把它接着跑一遍
    if (this.agent.inputPaused) {
      throw new HostError(
        "busy",
        "input-paused",
        `Cannot deliver to session "${this.id}": it is not taking new messages (its input gate is closed)`,
        { entity: "session", sessionId: this.id, reason: "input-paused" },
      );
    }
    const key = input.idempotencyKey;
    if (key !== undefined) {
      const seen = this.keyed(key);
      if (seen !== undefined) {
        if (!isThatSentence(seen.content, input.text)) {
          throw new HostError(
            "invalid-params",
            "idempotency-key-mismatch",
            `Cannot deliver to session "${this.id}": idempotency key "${key}" already carries a different sentence`,
            { entity: "session", sessionId: this.id, field: "idempotencyKey" },
          );
        }
        return { messageId: seen.id };
      }
    }

    const entry = textEntry({
      text: input.text,
      ...(input.priority === undefined ? {} : { priority: input.priority }),
      ...(input.source === undefined ? {} : { source: input.source }),
    });
    // 消息从投递那一行造出来：落账与进历史是同一份内容（那一行来源注释只加一次）
    const message = inboxMessage(entry);
    // 两行账在同一个事务里走：只落下一行的时候，重启之后要么那一句在队列里没人取、
    // 要么队列里那一条在历史里找不到它自己
    this.store.batch(() => {
      this.store.messages.upsert(this.id, key === undefined ? message : { ...message, key });
      this.store.inbox.insert(this.id, {
        id: entry.id,
        content: [...entry.content],
        createdAt: entry.createdAt,
        priority: entry.priority,
        ...(entry.source === undefined ? {} : { source: entry.source }),
        ...(key === undefined ? {} : { key }),
      });
    });
    // 账成之后才进内存：内存里这一条与账上那一行是同一个 id、同一个 createdAt
    this.agent.push(entry);
    return { messageId: entry.messageId };
  }

  /**
   * 清掉这段会话里还没被取走的那几条，交回条数。
   * 内存队列与库里的账一起清：只清一处会分叉 —— 只清账，这一趟照样把它们跑掉；只清内存，重启
   * 之后那几行又回来了。清完之后状态跟着变（没人排着了就是 `idle`）。
   * 这里会出什么错：用 `kill()` 顶替这一件事 —— 关掉之后这一段再也投不进话，而用户要的只是
   * 丢下排着的那几句。
   */
  clearInbox(): number {
    this.agent.clearInbox();
    return this.store.inbox.clear(this.id);
  }

  /**
   * 一条排队条目跑完了：正常收工给 undefined，抛错给那个错误。交回的函数把这一处订阅摘掉。
   * 这里会出什么错：不报这一个事实，订阅方只能在状态变化里猜轮与轮的分界，而两条排队条目
   * 连着跑时中间根本没有一次状态变化。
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
   * 不是执行体产生的那些片（今天只有撤回）：会话自己发，订阅方只管收。
   * 它不走 `Agent` 的钩子，因为那一套讲的是执行体身上发生的事，而「几行消息没了」不是一件事的
   * 一次阶段，是一条要发出去的事实。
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
   * 外循环：一条一条跑到队列空，然后等下一件投递 —— 跑空了也不收工，这一趟要活到会话结束。
   * 每跑完一条就试一次自动起名（在后台，不等它）：名字该在第一轮答完之后就换掉，而这件事
   * 不该括进那一轮的回话里。
   * 这里会出什么错：一条抛错就退出循环，这一段会话从此不再取件，下一句话投得进去却永远没人跑。
   */
  private async pump(): Promise<void> {
    for (;;) {
      let failure: unknown;
      try {
        if (!(await this.agent.step())) break;
      } catch (cause) {
        failure = cause;
      }
      for (const listener of this.turnListeners) listener(failure);
      if (failure === undefined) this.app.sessions.titleInBackground(this.id);
    }
    for (const listener of this.closeListeners) listener();
  }

  /** 这一把键已经收下的那一句：队列里的先看，取走之后的靠消息那一行 */
  private keyed(key: string): { id: string; content: AgentNS.ContentBlock[] } | undefined {
    for (const entry of this.store.inbox.listBySession(this.id)) {
      if (entry.key === key) return entry;
    }
    return this.store.messages.byKey(this.id, key);
  }

  /**
   * 工具调用那一刻的现场：目录从这一段会话挂的那个项目行现取，身份就是这一段会话。
   * 每次调用现取而不是造执行体时算一次：调用点只有这一处，也就不必维护第二份缓存。
   * 项目行认不出来时退回宿主进程的工作目录并记一句 —— 工具因为这一格失败的话，模型看到的是
   * 「读不到文件」，方向就错了。
   * 这里会出什么错：从会话名或进程目录去推，工具在一台同时开着好几个项目的宿主里读到别人的文件。
   */
  private toolContext(): { cwd: string; sessionId: string } {
    const row = this.row();
    const workspace = row === undefined ? undefined : this.store.workspaces.get(row.workspaceId);
    if (workspace === undefined) {
      process.stderr.write(
        `Cannot resolve the workspace directory of session "${this.id}": its row points at no workspace, tools run in "${process.cwd()}"\n`,
      );
      return { cwd: process.cwd(), sessionId: this.id };
    }
    return { cwd: resolve(workspace.cwd), sessionId: this.id };
  }

  /** 把这一行的时间推到此刻：一轮开跑写一次。行写回只有 `Sessions.patch` 这一条路 */
  private touch(): void {
    this.app.sessions.touch(this.id);
  }
}

/**
 * 队列账里的那一行换回一条消息。历史里缺了它时按这一份补回最末：
 * 投递的两行账只落下一半时，队里这一句就没有自己的历史可依。
 */
/**
 * 库里那一行排队换回一条投递。档位与来源原样带回来：重启之后那一句仍是原本的那一档。
 */
function queuedEntry(entry: InboxEntry): AgentNS.InboxEntry {
  return {
    id: entry.id,
    messageId: entry.id,
    priority: entry.priority,
    ...(entry.source === undefined ? {} : { source: entry.source }),
    content: entry.content,
    createdAt: entry.createdAt,
  };
}

/**
 * 这一问是不是已经跑过了：它后面、下一条用户消息之前已经有一条 assistant。
 * 只按「id 在不在历史里」判不行 —— 投递那一刻这一问就进了_queue 账，而重启之后历史里也可能
 * 已经有它（投递先落账那一半），照那个判据，队列账里每一条都会被当成已经落地而扔掉。
 */
function answeredAlready(history: readonly MessageRow[], id: string): boolean {
  const at = history.findIndex((message) => message.id === id);
  if (at < 0) return false;
  for (let next = at + 1; next < history.length; next += 1) {
    const role = history[next].role;
    if (role === "user") return false;
    if (role === "assistant") return true;
  }
  return false;
}

/** 这条消息的正文是不是那一句话：一块文本，逐字相等 */
function isThatSentence(content: readonly AgentNS.ContentBlock[], text: string): boolean {
  if (content.length !== 1) return false;
  const [block] = content;
  return block.type === "text" && block.text === text;
}
