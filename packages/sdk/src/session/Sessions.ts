import { generateMessageId } from "@ai-zen/agents-core";
import type { AgentNS, Model } from "@ai-zen/agents-core";

import type { App } from "../app/App.js";
import { DENY_ALL } from "../definition/Permissions.js";
import { guardHooks } from "../guard/Guard.js";
import { resolveModel, type ModelRequest, type ResolvedModel } from "../models/resolveModel.js";
import { describe } from "../shared/document.js";
import { HostError } from "../shared/hostError.js";
import type { Assembly, AssemblyRequest, Rejection } from "../workspace/Assembly.js";
import type { MessageRow } from "../store/Store.js";
import type { SessionNameSource, SessionRow } from "./records.js";
import { Session } from "./Session.js";
import { autoTitle, type TitleDeps } from "./title.js";

/**
 * 会话那一对表：行永远在，活物有 agent 才有。
 *
 * 这里会出什么错：建行之前不解析模型，行上会留下一个指不到任何模型的 `modelId`，这一段会话
 * 此后既唤不醒也看不出为什么 —— 半成品行比一次失败更难查。
 */
export type SessionsDeps = Pick<
  App,
  "store" | "model" | "workspaces" | "config" | "definitions" | "assets" | "notices"
>;

/**
 * 一次改写要动的那几格。只收用户能改的：项目与助手创建即定，改它们等于新开一段。
 * `nameSource` 与 `name` 同进同出：改完名字之后自动起名不该再碰这一段。
 */
export interface SessionPatch {
  readonly name?: string;
  readonly nameSource?: SessionNameSource;
  readonly pinned?: boolean;
  readonly modelId?: string;
  readonly thinkingLevel?: string | null;
}

/**
 * 撤回交回的那一份：被撤那条的正文块（原样，图也在内），与一起没掉的条数。
 * 这两个数各自有用：正文拿去回填输入框，条数拿去把那几行从界面上抹掉。
 */
export interface Rewound {
  readonly content: AgentNS.ContentBlock[];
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
  readonly inbox: number;
  readonly sessions: number;
}

/**
 * 这几条消息引用到的素材 id（去重）。`cost` 数的、删会话时扫的是同一份判据。
 * 只看正文：图片块是历史里唯一的素材引用处，附件与工具结果都落在这一格上。
 */
function assetIdsIn(
  messages: readonly { content: readonly AgentNS.ContentBlock[] }[],
): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    for (const block of message.content) {
      if (block.type === "image") ids.add(block.assetId);
    }
  }
  return ids;
}

export class Sessions {
  private readonly live = new Map<string, Promise<Session>>();

  constructor(private readonly app: SessionsDeps) {}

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
   * 把这一条从活物表里清掉：之后 `get` 拿不到，`wake` 会照着行与账重新造一个。
   * 只由活物自己拆自己的那一趟（`Session.kill`）调用，行与历史一律不动。
   * 这里会出什么错：顺手把行也删了，那一段的历史与队列账跟着成了查不到的孤儿；
   * 或者不删而只叫停，`get` 还会交回一个已经没有谁在跑它的活物。
   */
  forget(id: string): void {
    this.live.delete(id);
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
      updatedAt: Date.now(),
    };
    this.app.store.sessions.put(next);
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
   * 行改成了才动活物：活物在就把执行体手里那台换成新的，不在就只改行，不叫醒它。
   * 不重建执行体 —— 队列、历史、闸位一个字不动，压着的那几句接着在原来那一趟外循环里跑。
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
        : resolveModel(this.app, { sessionModelId: input.modelId });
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
    if (resolved !== undefined && live !== undefined) {
      (await live).agent.setModel(resolved.model);
    }
    return next;
  }

  /**
   * 一个思考档位能不能落在这台模型上：`null` 是「清掉」，任何字符都要在那台模型声明的表里。
   * 表是空的（模型没声明过档位）就一个都不收 —— 收下就是给界面留一个永远不生效的档位。
   * 这里会出什么错：不核就写，用户选了一个这个模型没有的档，请求照发，而那个档位在出网那一层
   * 早就被丢掉了，前端按行上的值画出来的东西与真正跑的不是一回事。
   */
  private checkedLevel(
    sessionId: string,
    modelId: string | null,
    level: string | null,
  ): string | null {
    if (level === null) return null;
    // 行上没有模型（schema 允许）时与「模型没声明档位」同一条路：一个都不收
    const levels =
      modelId === null ? [] : (this.app.config.model(modelId)?.model.reasoningLevels ?? []);
    if (levels.length === 0) {
      throw new HostError(
        "invalid-params",
        "thinking-level-unavailable",
        `Cannot set thinkingLevel "${level}" on session "${sessionId}": model "${modelId}" declares no thinking levels`,
        { entity: "session", sessionId, field: "thinkingLevel", value: level, modelId, levels },
      );
    }
    if (!levels.includes(level)) {
      throw new HostError(
        "invalid-params",
        "thinking-level-invalid",
        `Cannot set thinkingLevel "${level}" on session "${sessionId}": model "${modelId}" takes ${levels.join(", ")}`,
        { entity: "session", sessionId, field: "thinkingLevel", value: level, modelId, levels },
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
      definitions: this.app.definitions,
      assets: this.app.assets,
    };
  }

  /**
   * 建一行并落库。名字取当前时刻的 ISO 串：用户还没给它起名，这一格要有个能读的占位。
   * 模型先解析、后落行：解析不出就在这一步抛错，库里一行都不留 —— 建到一半的会话没有历史、
   * 没有活物，只会让列表多出一段点不开的东西。
   * 这里会出什么错：`updatedAt` 不给成 `createdAt`，列表的倒序会把这行排到别处去；
   * 先 `put` 再解析，失败之后那半行留在库里，重试一次就成了两段。
   */
  create(input: { workspaceId: string; agentId?: string }): SessionRow {
    const agentId = input.agentId;
    const resolved = this.pickModel({ sessionModelId: null, agentId: agentId ?? null });
    const at = Date.now();
    const row: SessionRow = {
      id: generateMessageId(),
      workspaceId: input.workspaceId,
      name: new Date(at).toISOString(),
      nameSource: "default",
      pinned: false,
      // 没指名定义时这一格仍是一个占位 id：定义那一层还没有「默认助手」这一个概念
      agentId: agentId ?? generateMessageId(),
      modelId: resolved.modelId,
      thinkingLevel: null,
      lineage: null,
      createdAt: at,
      updatedAt: at,
      ext: {},
    };
    this.app.store.sessions.put(row);
    return row;
  }

  /**
   * 唤醒：live 表只由这一处写；同一段会话两次唤醒拿到的是同一个 promise。
   * 行不在就认不出来：给一段不存在的会话造执行体，投递会成功、订阅会空转，客户端因此以为它还在。
   * 模型走行上那一格再解析一次：重启之后配置可能换了，会话该跟着行上那个 id 走，而不是跟着宿主
   * 起来那一刻的默认值走。解析不出就在这一处停下来，不把失败推到第一次投递。
   * 造出执行体之后把这段会话装回内存（历史整段、还没被取走的那几条排队）：库在那之前是它唯一的
   * 一份，装完就不再是 —— 重启之后打开还是上次的样子，靠的就是这一步。
   */
  wake(id: string): Promise<Session> {
    const row = this.row(id);
    if (row === undefined) {
      throw new HostError(
        "not-found",
        "session-missing",
        `Cannot wake session "${id}": no such session row`,
        { entity: "session", sessionId: id },
      );
    }

    const existing = this.live.get(id);
    if (existing !== undefined) return existing;

    // 先登记再等：装配要等一次发现，两个要同一段会话的地方在那段等待里都会走到这一行
    const created = this.bootstrap(id, row).catch((cause: unknown) => {
      // 这一段没造出来：把这一条从活物表里摘掉，下一次唤醒照行重来一次
      this.forget(id);
      throw cause;
    });
    this.live.set(id, created);
    return created;
  }

  /**
   * 造一个活物：解析模型、把这个目录装一遍、造执行体、装回历史。
   * 装配是每次唤醒现算的一个值：模型的事实、定义上那两列、形态看血缘。
   */
  private async bootstrap(id: string, row: SessionRow): Promise<Session> {
    const resolved = this.pickModel({ sessionModelId: row.modelId });
    const workspace = await this.app.workspaces.open(row.workspaceId);
    const assembly = workspace.assembly(this.assemblyRequest(row, resolved.model));
    const session = new Session(
      { sessions: this, store: this.app.store, assets: this.app.assets },
      id,
      resolved.model,
      assembly.tools,
    );
    // 装填在登记进 live 之前跑完：await 拿到这一段的地方看到的一定是装好的那一个
    // 硬线防护先挂上再装填：装填之后泵就开跑，而那第一轮就要判
    session.agent.use(guardHooks(this.app, { sessionId: id, agentId: row.agentId }));
    session.restore();
    return session;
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
        `Cannot read the capabilities of session "${id}": no such session row`,
        { entity: "session", sessionId: id },
      );
    }
    const model = this.pickModel({ sessionModelId: row.modelId }).model;
    const workspace = await this.app.workspaces.open(row.workspaceId);
    return workspace.assembly(this.assemblyRequest(row, model)).report;
  }

  /**
   * 撤回到某一条自己说过的话之前：那一条与它之后的全部消息硬删，交回那一条的正文与删掉的条数。
   *
   * 三道门先过：会话不在（或没唤醒）就没什么可撤的，这里不叫醒它；跑着的时候记忆正在被写，等这一轮
   * 跑完再说；队列里还压着话时那几句还没被取走，撤了之后它们会在一段已经作废的对话上开跑。
   * 两种忙各自报一个 `reason`：客户端对它们的下一步不一样 —— 一个等这一轮跑完，一个先决定压着的
   * 那几句要不要。
   * 内存那一份是权威：先截内存，再划库里的账；账划失败只记一句，绝不把内存回滚成半截 ——
   * 已经删掉的那几条回不来了，回滚只会让同一条消息在内存与库里各留一半。
   * 这里会出什么错：先删库再删内存，库删成功而内存抛错时，活着的这一段还在接着答一段库里
   * 已经没了的对话。
   */
  async rewind(id: string, messageId: string): Promise<Rewound> {
    const live = this.live.get(id);
    if (this.row(id) === undefined || live === undefined) {
      throw new HostError(
        "not-found",
        "session-missing",
        `Cannot rewind session "${id}": it is not running, wake it first`,
        { entity: "session", sessionId: id },
      );
    }
    const session = await live;
    const agent = session.agent;
    if (agent.queued > 0) {
      throw new HostError(
        "busy",
        "busy",
        `Cannot rewind session "${id}": ${agent.queued} queued messages are still waiting`,
        { entity: "session", sessionId: id, reason: "pending" },
      );
    }
    if (agent.state === "working") {
      throw new HostError(
        "busy",
        "busy",
        `Cannot rewind session "${id}": a turn is still running`,
        { entity: "session", sessionId: id, reason: "working" },
      );
    }

    // 要判「是不是用户说的」，得先在手边找到这一条：所以「不在历史里」这一支实际先发生
    const at = agent.messages.findIndex((message) => message.id === messageId);
    const target = at < 0 ? undefined : agent.messages[at];
    if (target === undefined) {
      throw new HostError(
        "not-found",
        "message-missing",
        `Cannot rewind session "${id}": message "${messageId}" is not in its history`,
        { entity: "message", sessionId: id, messageId },
      );
    }
    if (target.role !== "user") {
      throw new HostError(
        "invalid-params",
        "input-invalid",
        `Cannot rewind session "${id}": message "${messageId}" is a ${target.role} message, a rewind point must be a user message`,
        { entity: "message", sessionId: id, messageId, field: "messageId" },
      );
    }

    // 块数组拷一份：交回去的那一份接下来会被拿去填输入框，与历史里那一份不该是同一个数组
    const content = [...target.content];
    const removed = agent.rewind(messageId);
    try {
      const deleted = this.app.store.messages.deleteFrom(id, messageId);
      // 账上删掉的条数与内存里那一段对不上：库里那一份在这一次之前就已经不是内存的影子了
      if (deleted !== removed) {
        process.stderr.write(
          `Session "${id}" rewound ${removed} messages but ${deleted} rows were deleted: the message ledger was already behind\n`,
        );
      }
    } catch (cause) {
      process.stderr.write(
        `Cannot delete the messages of session "${id}" from "${messageId}": ${describe(cause)}\n`,
      );
    }
    session.emitUpdate({ sessionUpdate: "_message_removed", messageId, removed });
    return { content, removed };
  }

  /**
   * 删之前先读代价：几条消息、几份素材。会话不在就是 `not-found` —— 没有哪一段能算出代价。
   * 这里会出什么错：拿内存那一份算，正在跑的那一轮多一条还没定稿的回话；或者猜一个素材数，
   * 用户在确认框上看到的数字与删完对不上。
   */
  cost(id: string): Promise<SessionCost> {
    const row = this.row(id);
    if (row === undefined) {
      throw new HostError(
        "not-found",
        "session-missing",
        `Cannot read the cost of session "${id}": no such session row`,
        { entity: "session", sessionId: id },
      );
    }
    const rows = this.app.store.messages.listBySession(id);
    // 条数计的是账上那几行；素材要看活物身上那一份 —— 工具结果里的图不入库（见 referencedAssets）
    return this.referencedAssets(id, rows).then((assets) => ({
      messages: rows.length,
      assets: assets.size,
    }));
  }

  /**
   * 这一段引用到的素材 id。有活物时把它身上那一份也算进去：图片块通常落在一条工具结果上，
   * 而工具消息不入账 —— 只看库的话，「这一段用过哪些素材」永远数成 0。
   * 没有活物时只有库那一份（重启之后工具结果本来就没了）。
   */
  private async referencedAssets(id: string, rows: readonly MessageRow[]): Promise<Set<string>> {
    const ids = assetIdsIn(rows);
    const live = this.live.get(id);
    if (live === undefined) return ids;
    const session = await live;
    for (const message of session.agent.messages) {
      for (const block of message.content) {
        if (block.type === "image") ids.add(block.assetId);
      }
    }
    return ids;
  }

  /**
   * 硬删一段会话：先杀活物，再把三本账划掉。会话不存在也算成功，三个计数都是 0 —— 重试一次
   * 与真的删掉一次在调用方眼里是同一件事。
   * 计数在动手之前取：排队账一清就数不出来了。
   * 这里会出什么错：先删行再杀活物，那一段执行还在跑、库里已经没有它的行，投递与收尾都找不到
   * 自己；或者只删行不删账，那几行消息成了永远查不到的孤儿。删字节不在这里：素材引用归零之后
   * 由素材域自己扫，行与账先没了也不影响它。
   */
  async delete(id: string): Promise<DeletedSession> {
    const rows = this.app.store.messages.listBySession(id);
    const inbox = this.app.store.inbox.listBySession(id).length;
    // 素材要在杀活物之前数：工具结果只活在它身上，杀完就数不出来了
    const referenced = await this.referencedAssets(id, rows);
    const live = this.live.get(id);
    if (live !== undefined) (await live).kill();
    this.app.store.inbox.clear(id);
    this.app.store.messages.deleteBySession(id);
    // 通知跟行一起没：那几条挂在这一段名下，段没了就再没有谁读得到它们，也没法按会话清
    this.app.store.notices.clearBySession(id);
    const sessions = this.row(id) === undefined ? 0 : 1;
    this.app.store.sessions.delete(id);
    // 这一批消息引用过的素材：别处还有一条指着它就不能删 —— 同一张图可能被另一段会话用着
    this.releaseAssets(referenced);
    return { messages: rows.length, inbox, sessions };
  }

  /**
   * 引用归零的素材才真删（行、字节、两处内存）：这一处是全仓唯一的素材删除路径。
   * 扫的是所有会话的消息 —— 今天没有「谁引用了这份素材」的反向索引，而账上那几组也就这几个问题；
   * 真到了扫不动的规模再加索引，那时它有第二个消费者了。
   * 这里会出什么错：删一段会话就把它的素材全删，同一张图在另一段里还是那一条消息的全部内容。
   */
  private async releaseAssets(candidates: ReadonlySet<string>): Promise<void> {
    if (candidates.size === 0) return;
    const stillUsed = new Set<string>();
    for (const session of this.app.store.sessions.list()) {
      const referenced = await this.referencedAssets(
        session.id,
        this.app.store.messages.listBySession(session.id),
      );
      for (const assetId of referenced) stillUsed.add(assetId);
    }
    for (const assetId of candidates) {
      if (!stillUsed.has(assetId)) this.app.assets.forget(assetId);
    }
  }

  /** 改一段不存在的会话不该静默成功：客户端会以为它改的是另一段 */
  private mustRow(id: string): SessionRow {
    const row = this.row(id);
    if (row === undefined) {
      throw new HostError(
        "not-found",
        "session-missing",
        `Cannot change session "${id}": no such session row`,
        { entity: "session", sessionId: id },
      );
    }
    return row;
  }

  /**
   * 这一段该用哪台模型：行上的覆盖 > 定义 > 全局默认，那一处只有 `resolveModel`。
   * 唯一绕过它的情形是这台宿主的配置一个键都没读进来（数据根是空的），那时装配期注入的那台模型
   * 是唯一知道自己该连哪儿的东西；两者都没有就照 `resolveModel` 的方式报缺哪一级。
   * 这里会出什么错：配置空着就静默造一台没有地址的模型，失败会推迟到第一次请求，
   * 句子从「没有模型」变成「连接被拒」。
   */
  private pickModel(request: ModelRequest): ResolvedModel {
    const injected = this.app.model;
    if (this.app.config.empty && injected !== undefined) {
      return { modelId: injected.id, model: injected };
    }
    return resolveModel(this.app, request);
  }
}
