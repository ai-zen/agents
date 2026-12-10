import { newMessageId } from "@ai-zen/agents-core";

import type { App } from "../app/App.js";
import { resolveModel, type ModelRequest, type ResolvedModel } from "../models/resolveModel.js";
import { HostError } from "../shared/hostError.js";
import type { SessionNameSource, SessionRow } from "./records.js";
import { Session } from "./Session.js";
import { autoTitle, type TitleDeps } from "./title.js";

/**
 * 会话那一对表：行永远在，活物有 agent 才有。
 *
 * 这里会出什么错：建行之前不解析模型，行上会留下一个指不到任何模型的 `modelId`，这一段会话
 * 此后既唤不醒也看不出为什么 —— 半成品行比一次失败更难查。
 */
export type SessionsDeps = Pick<App, "store" | "model" | "config" | "definitions">;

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
   * 这里会出什么错：只改行不换活物里那一台，这一段活着的会话仍旧按旧模型跑；
   * 或者拆了重建，队列里还没被取走的那几句随内存队列一起没了。
   */
  async setModel(
    id: string,
    input: { modelId?: string; thinkingLevel?: string | null },
  ): Promise<SessionRow> {
    // 先认这一段在不在：认不出来时说「模型用不了」会把人引到配置上去改一个没坏的文件
    this.mustRow(id);
    const resolved =
      input.modelId === undefined
        ? undefined
        : resolveModel(this.app, { sessionModelId: input.modelId });
    const row = this.patch(id, {
      ...(resolved === undefined ? {} : { modelId: resolved.modelId }),
      ...(input.thinkingLevel === undefined ? {} : { thinkingLevel: input.thinkingLevel }),
    });
    const live = this.live.get(id);
    if (resolved !== undefined && live !== undefined) {
      (await live).agent.setModel(resolved.model);
    }
    return row;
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
      id: newMessageId(),
      workspaceId: input.workspaceId,
      name: new Date(at).toISOString(),
      nameSource: "default",
      pinned: false,
      // 没指名定义时这一格仍是一个占位 id：定义那一层还没有「默认助手」这一个概念
      agentId: agentId ?? newMessageId(),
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

    const resolved = this.pickModel({ sessionModelId: row.modelId });

    const session = new Session({ sessions: this, store: this.app.store }, id, resolved.model);
    // 装填在造出执行体之后、登记进 live 之前：别处还拿不到这一段，装到一半的状态不会被谁看见
    session.restore();
    const created = Promise.resolve(session);
    this.live.set(id, created);
    return created;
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
