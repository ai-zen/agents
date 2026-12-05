import { AgentNS, type Agent, type AgentEvents, type AgentPlugin } from "@ai-zen/agents-core";
import type { ChatParams } from "@ai-zen/agents-core";
import type { Scope } from "../scope/Scope.js";
import type {
  PeerSessionCreated,
  PeerSessionPort,
  PeerSessionPosted,
  PeerSessionStatus,
} from "../scope/plugins/peers/peerSessionTools.js";
import { SILENT_LOG, type LogSink } from "../shared/logger.js";

import { createAgent } from "./createAgent.js";
import { RuntimePeerSessions } from "./RuntimePeerSessions.js";
import { Scopes } from "./Scopes.js";
import type { ScopeCapabilities } from "./Scopes.js";
import type { SdkAgent } from "./SdkAgent.js";

/**
 * 装出一个 Agent 需要的全部事实 —— 材料从上往下给。
 *
 * 这里没有一样是运行时自己去取的：历史与没取走的 InboxEntry 在库里的那一份只有宿主认得，模型解析的
 * 三级链只有 `createAgent` 一处实现，运行时只负责把它们拼成一个活着的对象。
 */
export interface WakeMaterials {
  /** 在哪一个目录上干活：Scope 按它取（同一个目录上的几段会话共用一个） */
  cwd: string;
  agentId: string;
  /** 这一段会话的模型覆盖（三级解析的第一级） */
  modelId?: string;
  /** 与 `modelId` 同一级的模型参数覆盖（档位补丁就叠在这一份上） */
  modelParams?: ChatParams;
  /**
   * 谁开的这一段：`null` = 人建的，否则是开出它的那一段会话的身份。
   *
   * 运行时只拿它判一件事：这一段自己能不能再开一段（「防俄罗斯套娃」）。
   * 血缘本身是会话行上的事实，展示归宿主。
   */
  lineage: string | null;
  /** 已经落库的历史，按原顺序。不含 AgentDefinition 里的模板消息 —— 那些由 `createAgent` 装 */
  history: AgentNS.Message[];
  /** 还没被取走的 InboxEntry（上次没来得及处理的那几句），按入队顺序 */
  waiting: AgentNS.InboxEntryWithContent[];
  /**
   * 这一段上要装的插件（比如越线自动交接）。
   *
   * 插件是这一段会话的政策：阈值与开关长在会话行上、配置在宿主的配置里，只有宿主说得清。
   * 而「装」这一步是运行时的事 —— 材料从上往下给，装配由做装配的那一层做。
   */
  plugins?: AgentPlugin[];
}

/** 开一段新会话要的事实：运行时发身份，行由宿主写 */
export interface NewPeerSession {
  /** 哪一段会话开的 */
  lineage: string;
  /** 交给新会话的第一句话（它从空上下文开始，只能用这一句话知道要干什么） */
  prompt: string;
  agentId: string;
  /** 模型覆盖（不给就按该定义走三级解析） */
  modelId?: string;
  /** 模型给的可读名字；不给则由宿主按 `prompt` 起一个 */
  label?: string;
}

/** `open` 的答案：开成了就把材料交回来，开不成给原因（运行时不替宿主编理由） */
export type OpenPeerSession =
  | { ok: true; sessionId: string; materials: WakeMaterials }
  | { ok: false; reason: "model_unresolved" };

/**
 * 库里的一段会话（宿主现读）：内存里没有它的 Agent 时，名字与「最近说了什么」只能从这里来。
 *
 * `undefined` = 库里没有这一段（会话行被删了），不是「有这一行但没有 Agent」。
 */
export interface StoredSession {
  /** 会话行上那个名字 */
  name: string;
  /** 最近一条 assistant 消息的正文摘要（已按 300 字截断）；它还没说过话就是 `null` */
  lastMessage: string | null;
}

/**
 * 运行时向宿主借的四件事。
 *
 * 它们全是「读写文件、写库」那一类：运行时自己不做这些，但必须有地方做。
 */
export interface RuntimePorts {
  /** 造一个 Scope（怎么发现能力、装哪些插件归宿主） */
  openScope(cwd: string, peers: PeerSessionPort): Promise<Scope>;
  /** 开一段会话：写行、定身份、把装它的材料交回来 */
  open(input: NewPeerSession): Promise<OpenPeerSession>;
  /**
   * 库里的一段会话：宿主从会话行现读，`undefined` = 库里没有这一段。
   *
   * 这一格是「内存里没有它的 Agent」那支的唯一去处。宿主重启之后登记表全空，而会话行还在库里
   * —— 那时这一段仍然在，只是没人取它的话（`alive: false`），不是「没有这一段」。
   *
   * 可选：只用 SDK 跑（背后没有库）时不注入，那时查不到就照旧回「没有这一段」。
   */
  stored?(sessionId: string): Promise<StoredSession | undefined>;
  /** 日志口（可选）：不注入就什么都不记 */
  log?: LogSink;
}

/** 登记项：一段会话与它此刻活着的 Agent。一个身份一条，全仓只有这一份表 */
interface Resident {
  readonly sessionId: string;
  /** 唤醒时定下的目录：换项目是换会话，不是把 Agent 搬走 */
  readonly cwd: string;
  readonly lineage: string | null;
  readonly agent: SdkAgent;
}

/**
 * 运行时交出去的事实。
 *
 * 三种来源，按 `type` 判别：
 * - 运行时自己知道的两格：一段会话出现了（`resident:appeared`）、没了（`resident:gone`）。
 *   这两件事只有运行时知道 —— Agent 自己说不出「我在这张登记表里」；
 * - Scope 的三格（`scope:` 前缀，与上面那一对并列）：这个目录的容器造起来了（`scope:appeared`）、
 *   按新配置刷新完了（`scope:refreshed`）、拆掉了（`scope:gone`）。前两格带一份能力快照（四个
 *   维度的候选名），于是第三方不必再摸容器就能说「现在能用什么能力」；
 * - 每个 Agent 的内核事件：名字与载荷原样转出（`started`、`messageAdded`、`state:idle` 等），
 *   只额外带上它属于哪一段会话。
 *
 * 内核那一支为什么用映射类型拼、而不是手抄一份成员：手抄的那一份与内核的事件表迟早漂开，而漂开
 * 的后果是订阅者按 `fact.type === "message-added"` 收窄不出载荷的形状。映射之后，每一个成员都是
 * 「事件名 + 同一个名字的载荷 + 会话身份」的交叉，订阅者按名字判别就取得到那一格。
 *
 * 载荷里带出去的是活对象本身（内核原样），不是拷贝：收到事实的人手里攥着的就是那条消息。
 */
export type RuntimeFact =
  | {
      type: "resident:appeared";
      sessionId: string;
      cwd: string;
      lineage: string | null;
      agent: SdkAgent;
    }
  | { type: "resident:gone"; sessionId: string }
  | { type: "scope:appeared"; cwd: string; capabilities: ScopeCapabilities }
  | { type: "scope:refreshed"; cwd: string; capabilities: ScopeCapabilities }
  | { type: "scope:gone"; cwd: string }
  | {
      [K in keyof AgentEvents]: { type: K; sessionId: string } & AgentEvents[K];
    }[keyof AgentEvents];

/**
 * 内核事件表的一份穷尽清单：键与值是同一个字。
 *
 * 它只为一件事存在 —— 防漂移。`keyof AgentEvents` 上加了新事件而这张表没补，TypeScript 直接
 * 报缺属性；表里多写一个内核没有的名字同样过不了编译。转发那一处从这张表取名字，不另抄第二份。
 */
const AGENT_EVENT_NAMES: { readonly [K in keyof AgentEvents]: K } = {
  start: "start",
  stop: "stop",
  kill: "kill",
  abort: "abort",
  idle: "idle",
  queued: "queued",
  working: "working",
  "inbox-output-paused": "inbox-output-paused",
  "inbox-output-resumed": "inbox-output-resumed",
  "inbox-input-paused": "inbox-input-paused",
  "inbox-input-resumed": "inbox-input-resumed",
  "outer-loop-start": "outer-loop-start",
  "outer-loop-end": "outer-loop-end",
  "inner-loop-start": "inner-loop-start",
  "inner-loop-end": "inner-loop-end",
  "tool-start": "tool-start",
  "tool-end": "tool-end",
  "unknown-tool": "unknown-tool",
  "sub-agent-start": "sub-agent-start",
  "sub-agent-end": "sub-agent-end",
  "inbox-added": "inbox-added",
  "inbox-taken": "inbox-taken",
  "inbox-cleared": "inbox-cleared",
  "message-added": "message-added",
  "message-changed": "message-changed",
  "message-removed": "message-removed",
  "message-finished": "message-finished",
  delta: "delta",
  "request-ready": "request-ready",
  "request-open": "request-open",
  "response-finished": "response-finished",
  denied: "denied",
  failed: "failed",
  "observer-failed": "observer-failed",
};

/** 上面那张表的值：挂转发要按名字逐个挂，键与值是同一个字，取哪一边都一样 */
const AGENT_EVENT_LIST: ReadonlyArray<keyof AgentEvents> = Object.values(AGENT_EVENT_NAMES);

/** `send` 的答案与工具那一侧同一个形状（`ok` / 两条拒绝原因） */
export type PostResult = PeerSessionPosted;

/** 摘要的截断长度：模型看的是「最近一句说了什么」，不是把对方的记忆搬过来 */
const EXCERPT_LIMIT = 300;

/**
 * 子会话没了时那条通知的来源标签。
 *
 * 用 `system` 而不是 `agent`：那一段会话已经写不出话了，这条是运行时观察到的"它不在了"，
 * 不是它说的最后一句。署名给错，上级会把它读成对方发来的一条消息。
 */
const SESSION_GONE_SOURCE_LABEL = "session-gone";

/**
 * 运行时 —— 让 Agent 活着，并让它们互相说话。
 *
 * 三件事，共用同一份登记：
 * - 常驻：`wake` 装起来、登记、开跑；`kill` 收掉。一段会话最多一个 Agent。
 * - 事件驱动：没有人 `await` 也照样跑 —— 一条投递把它从闲推到忙，跑完自己回到闲。
 *   运行时不给「等它跑完」这种口，常驻会话也没有「跑完了」这个对象。
 * - 发话：`post` 把一句话寄给另一段会话（模型那一侧对应的工具是 `post_message`）。
 *
 * 它还管 Scope 的生死（见 `Scopes`）：容器按目录存活，「这个目录上还有几段会话活着」由登记表
 * 自己答得出，不必问谁。
 *
 * 它自己没有库、连接、凭证、语言与用户可见文案，也不认识会话行：身份是不透明的字符串，
 * 名字与「最近说了什么」要问 `ports.stored`。
 */
export class AgentRuntime {
  /**
   * 活着的那些。只有活着的：杀死与删会话都把登记项去掉，于是「这一段在我这儿还在不在」
   * 与「它有没有 Agent」是同一个问题。
   */
  private readonly residents = new Map<string, Resident>();
  /**
   * 正在装的那几次。记的是那次调用的 Promise：记「正在装」的布尔标志会在两次并发唤醒里一起
   * 看到 false，于是装出两个 Agent，而登记表只留得下一个。
   */
  private readonly waking = new Map<string, Promise<SdkAgent>>();
  /** 订了这份事实的那些人。只收，不参与任何判断 */
  private readonly listeners = new Set<(fact: RuntimeFact) => void>();
  /**
   * 每个活着的 Agent 那一组转发订阅，按会话收好。
   *
   * 与登记表分开的理由：登记表答的是「谁活着」，这张表答的是「谁的转发还没解」。杀一段会话只解
   * 它自己那一组，别的 Agent 一个字都不动。
   */
  private readonly forwarders = new Map<string, Array<() => void>>();
  /**
   * 每一段子会话「已经报给上级的那一条回答」的消息 id。
   *
   * 记账只为一件：`idle` 是一次状态转移，不是一句话 —— 一段会话连着回两次 `idle` 而中间没再
   * 说话（消息被清空、被中断、被外人叫醒又立刻没活），没有这本账就会把同一段回答报两遍。
   *
   * 按会话 id 记，`kill` 时不清：那一段再被叫醒时历史接着用，上次报过的还是同一条消息。
   */
  private readonly reported = new Map<string, string>();
  /**
   * 正在收工（`close()`）。收工里每一段都会走一遍 `kill()`，那不是「它没了」——
   * 上层也正要一起停下，往它那儿再报一条死亡通知只是噪音。
   */
  private closing = false;

  /**
   * 记日志的地方。缺省 {@link SILENT_LOG}（不注入就什么都不写）。
   *
   * 收成字段而不是在每个方法里现算 `ports.log ?? SILENT_LOG`：缺省值只在一处定，「不注入日志
   * 时会发生什么」才答得上来。
   */
  private readonly log: LogSink;

  /** Scope：按目录一份，什么时候造、什么时候拆归它 */
  readonly scopes: Scopes;

  /** PeerSession 的三方法端口：插件拿它造那三个工具，宿主这里一个字节都不必知道 */
  readonly peerSessions: PeerSessionPort;

  constructor(private readonly ports: RuntimePorts) {
    this.log = ports.log ?? SILENT_LOG;
    this.peerSessions = new RuntimePeerSessions(this);
    // 子会话的上行挂在自己的事实流上：回答报给创建它的那段会话。挂在这里而不是挂在每个
    // Agent 上，因为要报的东西是「这一段回到 idle」——那是运行时与内核交界处的事实，
    // 只有这一处同时看得到会话身份与它的血缘。
    this.observe((fact) => this.route(fact));
    this.scopes = new Scopes({
      openScope: (cwd, peers) => this.ports.openScope(cwd, peers),
      aliveSessions: (cwd) => this.aliveOn(cwd),
      peers: this.peerSessions,
      log: this.log,
      // 容器那一侧的三格事实原样翻成对外的事实流，一一对应（判别名加 `scope:` 前缀，与
      // `resident:` 那一对并列）。这里不加、不减、不合并：容器说什么就是什么
      onChange: (event) => {
        switch (event.type) {
          case "appeared":
            this.broadcast({
              type: "scope:appeared",
              cwd: event.cwd,
              capabilities: event.capabilities,
            });
            return;
          case "refreshed":
            this.broadcast({
              type: "scope:refreshed",
              cwd: event.cwd,
              capabilities: event.capabilities,
            });
            return;
          case "gone":
            this.broadcast({ type: "scope:gone", cwd: event.cwd });
        }
      },
    });
  }

  /**
   * 订阅运行时交出去的事实；返回退订函数（幂等：连着调两次不抛错）。
   *
   * 这是旁路：订阅者不改任何决定，也不参与任何判断。晚到的订阅者拿不到过去的事实 ——
   * 事实只报变化，快照那一侧由 `get` / `aliveOn` 对齐，两者合起来才说得清「此刻」与「怎么走到
   * 这一刻」。
   */
  observe(listener: (fact: RuntimeFact) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 这一段此刻活着的 Agent；没有就是 `undefined` */
  get(sessionId: string): SdkAgent | undefined {
    return this.residents.get(sessionId)?.agent;
  }

  /** 这个 Agent 属于哪一段会话；查不到 = 它不属于任何一段（被派出去的那个） */
  sessionOf(agent: Agent): string | undefined {
    for (const [sessionId, resident] of this.residents) {
      if (resident.agent === agent) return sessionId;
    }
    return undefined;
  }

  /** 这个目录上还活着哪几段会话（拆容器之前问的就是它） */
  aliveOn(cwd: string): readonly string[] {
    const sessionIds: string[] = [];
    for (const [sessionId, resident] of this.residents) {
      if (resident.cwd === cwd) sessionIds.push(sessionId);
    }
    return sessionIds;
  }

  /**
   * 唤醒：装起来、登记、开跑。
   *
   * 幂等：已经活着就把它交回去；正在装的话，等的是同一次装。两个触发方同时叫醒同一段
   * （客户端连点两下发送）不该装出两个 Agent —— 那条会话的记忆只有一个，两个 Agent 会同时写它。
   *
   * 装不出来就抛（模型解析不出来、定义文件读不出来、历史形状不对），并且不留登记项：
   * 一个装了一半的会话在登记表里，等于告诉外面「它活着」，而它连件都收不了。
   */
  async wake(sessionId: string, materials: WakeMaterials): Promise<SdkAgent> {
    const running = this.residents.get(sessionId);
    if (running !== undefined) return running.agent;

    const inflight = this.waking.get(sessionId);
    if (inflight !== undefined) return inflight;

    const assembling = this.assemble(sessionId, materials).finally(() =>
      this.waking.delete(sessionId),
    );
    this.waking.set(sessionId, assembling);
    return assembling;
  }

  /**
   * 发话：把一句话寄给另一段会话。
   *
   * 投递不创建、也不复活会话：目标没有 Agent 就是没投出去，由发起方自己
   * 决定怎么跟用户说。两条拒绝原因要分得开 —— `gone` 是这段会话不在了（行都没了），`dead`
   * 是行还在、只是没人取走。判据只有宿主答得出，所以问 `stored`。
   *
   * 优先级取高：这是「另一段会话对我说的话」，与用户敲的一句同属一类 —— 内循环在工具跑完
   * 那个边界就会取它（`Agent.landHigh`，只认 high），于是对方在等我这边干活时不会被我这一批
   * 工具调用拖住（低优先级只在外循环取件那一刻才被看见：我这一批不结束，它就一直递不进来）。
   *
   * 只有将来的外部通知（QQ、Email 这类真正的「来信」，回不回、什么时候回都无所谓）才该用
   * `low`：安静地排在队尾，等这一批干完再说。宿主与 SDK 内部现在没有一处用 `low` 投递给模型看
   * 的话 —— 唯一的例外是交接那条指令，理由写在 `HandoffService.pushAndWatch` 上。
   */
  async post(input: {
    from: string;
    to: string;
    content: AgentNS.MessageContent;
  }): Promise<PostResult> {
    const target = this.residents.get(input.to);
    if (target === undefined) {
      const stored = await this.ports.stored?.(input.to);
      return { ok: false, reason: stored === undefined ? "gone" : "dead" };
    }

    // 署名按发起方现读的名字走：名字长在会话行上，这里存一份就等着它过期
    const label = await this.labelOf(input.from);
    target.agent.send({
      content: input.content,
      priority: "high",
      source: { kind: "agent", label },
    });
    // `owned` 说的是「这一段是不是我开的」：是我开的，它的回答就会自动回来；不是我开的，
    // 它的回答回的是它自己的上级，这一句话投到了也不会把回音带到我这里
    return { ok: true, owned: target.lineage === input.from };
  }

  /**
   * 子会话那两条上行的分派：这一段回到 `idle` 就把它的回答报给创建它的那段会话。
   *
   * 「没了」不走这里：那条事实不带血缘（血缘长在登记项上，而报「没了」的时候登记项已经删掉了），
   * 所以那一条在 {@link kill} 里报。
   */
  private route(fact: RuntimeFact): void {
    if (fact.type === "idle") this.reportAnswer(fact.sessionId);
  }

  /**
   * 把一段子会话刚说完的那段话，报给创建它的那段会话。
   *
   * 这是整个模型里唯一一处上行，而它不看这条回答是回谁的：一段会话的每一句话都是对它上级
   * 说的。于是「记得汇报」不再是加在对方身上的要求 —— 它记不记得，都不影响这一句送不送得到。
   *
   * 四种不报：这一段的登记项已经没了；它不是子会话（`lineage === null`，它的收件人是人，
   * 也就是屏幕）；这一轮没有文本回答（只调了工具）；这条已经报过。
   *
   * 转发的是原文，不截断、不加壳：上级要的就是它说了什么，而「谁说的」已经在来源那
   * （`source: { kind: "agent", label }`）说清了。
   */
  private reportAnswer(sessionId: string): void {
    const resident = this.residents.get(sessionId);
    if (resident === undefined) return;
    const owner = resident.lineage;
    if (owner === null) return;

    const answer = latestAnswer(resident.agent.messages);
    if (answer === null) return;
    if (this.reported.get(sessionId) === answer.id) return;
    // 先记账再投：投是异步的，记在后面会给「两条 idle 挨得很近」留一个报两遍的窗口
    this.reported.set(sessionId, answer.id);

    void this.post({ from: sessionId, to: owner, content: answer.text })
      .then((sent) => {
        if (sent.ok) return;
        // 投不出去只有一种可能：上级不在（没被叫醒、或者已经没了）。这是全仓唯一允许丢掉
        // 一条回答的一格 —— 读的人不存在。
        this.log.warn(
          `[runtime] an answer of ${sessionId} was not delivered to its owner ${owner}: ${sent.reason}`,
        );
      })
      // 投递本身炸了（例如读名字时库出错）：这一条路没有人等它的结果，不接住就是一个
      // 未处理的 rejection —— 那是会把进程带走的
      .catch((error: unknown) => {
        this.log.warn(`[runtime] an answer of ${sessionId} could not be posted`, error);
      });
  }

  /**
   * 「它没了」报给创建它的那段会话。
   *
   * 与回答走同一条上行，但这一条不是回答：那一段再也写不出话了。少了这一条，上级会永远等一
   * 个不会来的回答 —— 那是「谁创建的会话就回给谁」这个模型自己的缺口，补它的就是这一条。
   *
   * 三种不报：正在收工（`close()` 里每一段都会死，上层也正要停下）；它不是子会话；上级不在
   * （没被叫醒、或者已经没了）—— 与回答那一格同一条规矩，没人可报。
   */
  private announceGone(sessionId: string, lineage: string | null): void {
    if (this.closing || lineage === null) return;
    const owner = this.residents.get(lineage);
    if (owner === undefined) return;

    // 名字要现读（会话行可能已经被删掉了，那就退回身份本身）；读完再投，投的时候上级可能
    // 已经跟着被收掉了，`send` 会抛 —— 那一种在这里接住，报不进去就是报不进去
    void this.labelOf(sessionId)
      .then((label) => {
        try {
          owner.agent.send({
            content:
              `Peer session "${label}" is gone: it was closed or deleted, so no further ` +
              "answers will arrive from it.",
            // 高：与用户说的一句话同类 —— 它决定了上级要不要把活重做一遍，等不起
            priority: "high",
            source: { kind: "system", label: SESSION_GONE_SOURCE_LABEL },
          });
        } catch (error) {
          this.log.warn(
            `[runtime] the death of ${sessionId} could not be delivered to its owner ${lineage}`,
            error,
          );
        }
      })
      // 读名字那一步也可能炸：这条路没有人等结果，同样得接住
      .catch((error: unknown) => {
        this.log.warn(`[runtime] the death of ${sessionId} could not be announced`, error);
      });
  }

  /**
   * 一段会话此刻什么样：忙不忙、名字、最近说了什么。
   *
   * 不给全量消息、不给历史：这个答案唯一的读者是另一段会话的模型，给了原文它就会把对方的
   * 记忆当上下文搬运。
   *
   * `found: false` 说的是「我这儿没有它的 Agent」：会话行被删了，或者进程重启之后还没人叫醒
   * 它，都落在这一格。
   */
  async status(sessionId: string): Promise<PeerSessionStatus> {
    const resident = this.residents.get(sessionId);
    if (resident !== undefined) {
      return {
        found: true,
        status: resident.agent.state,
        // 登记表里只有活着的 Agent（杀死与删会话都会去掉登记项），所以找到就是活着
        alive: true,
        label: await this.labelOf(sessionId),
        lastMessage: lastAssistantExcerpt(resident.agent.messages),
      };
    }

    // 内存里没有它的 Agent：问库。宿主重启之后登记表全空，而会话行还在 ——
    // 那是「这一段在，但没人取它的话」，而不是「没有这一段」。
    const stored = await this.ports.stored?.(sessionId);
    if (stored === undefined) return { found: false, status: null };

    return {
      found: true,
      // 没有 Agent 就没有忙闲这个读数：不拿 idle 充数
      status: null,
      alive: false,
      label: stored.name,
      lastMessage: stored.lastMessage,
    };
  }

  /**
   * 开一段 PeerSession：写行、装起来、把 `prompt` 递进去，建完即回。
   *
   * 只许开一层：一段会话本身是别人开出来的话，它开不出第二层；被派出去的
   * 那个 Agent（subagent）不属于任何一段会话，同样开不出来。判据是登记表里的血缘 —— 这一格
   * 只有运行时知道，所以这条规矩落在这里，而不是落在一道谁也查不动的校验里。
   *
   * 不等那边的答复：它收下这句话之后怎么干、什么时候干，都不是这一句能定下的。
   */
  async openPeer(input: {
    from: string;
    prompt: string;
    agentId?: string;
    modelId?: string;
    label?: string;
  }): Promise<PeerSessionCreated> {
    const opener = this.residents.get(input.from);
    if (opener === undefined || opener.lineage !== null) {
      return { ok: false, reason: "depth_exceeded" };
    }

    const opened = await this.ports.open({
      lineage: input.from,
      prompt: input.prompt,
      agentId: input.agentId ?? opener.agent.definition.id,
      modelId: input.modelId,
      label: input.label,
    });
    // 模型解析不出来是结构化的拒绝：模型读得懂，可以换个 AgentDefinition 或自己干
    if (!opened.ok) return { ok: false, reason: opened.reason };

    await this.wake(opened.sessionId, opened.materials);
    await this.post({ from: input.from, to: opened.sessionId, content: input.prompt });

    return {
      ok: true,
      sessionId: opened.sessionId,
      label: await this.labelOf(opened.sessionId),
    };
  }

  /**
   * 杀死：Agent 销毁，登记项去掉。会话行与历史留着。
   *
   * 四步的先后不能换：
   * - 先去掉登记项再杀：杀死会发最后几条事件，那时这一段不该还能被别人查到活着的 Agent，
   *   也不该有人趁这一刻往里投话；
   * - 杀完再报「没了」：它最后那几条事实要排在这一条之前转出去；
   * - 报完再解这一组转发订阅：先解再报的话，订阅者永远不知道自己漏了什么。
   */
  kill(sessionId: string): void {
    const resident = this.residents.get(sessionId);
    if (resident === undefined) return;

    this.residents.delete(sessionId);
    resident.agent.kill();
    this.broadcast({ type: "resident:gone", sessionId });
    this.detach(sessionId);
    // 报「没了」排在解订阅之后：那一条要先走完它自己的转发，才轮到与它有关的收尾。
    // 血缘只能在这一刻读 —— 登记项已经删了，而「它是不是我开的」这件事只有登记项知道。
    this.announceGone(sessionId, resident.lineage);
  }

  /** 收工：杀掉全部 Agent、拆掉全部 Scope。进程退出前那一步；此后再叫醒就要重新给材料 */
  async close(): Promise<void> {
    this.closing = true;
    for (const sessionId of [...this.residents.keys()]) this.kill(sessionId);
    await this.scopes.disposeAll();
  }

  /**
   * 装配：取容器、造 Agent、装材料里带的插件、把历史接在模板后面、把没取走的 InboxEntry 放回队列。
   *
   * 两处次序不是随手定的：
   * - 历史一条一条 `append`，不给 `agent.messages` 整体赋值：那个数组是记忆的唯一真相，
   *   换掉它会让已经拿到引用的地方继续指着旧的那一份；
   * - 放回队列排在装历史之后：一条 InboxEntry 落过地没有，判据是它那条消息在不在已经装好的历史里。
   *   反过来排，这个判据就得另找一份账。
   *
   * 插件与「报出现」都排在 `start()` 之前，理由各自写在那两处。
   */
  private async assemble(sessionId: string, materials: WakeMaterials): Promise<SdkAgent> {
    const scope = await this.scopes.for(materials.cwd);

    const agent = await createAgent(scope, materials.agentId, {
      modelId: materials.modelId,
      modelParams: materials.modelParams,
      // 出网标识用会话 id：服务方拿它做路由与 prompt 前缀缓存，重启后仍是同一段上下文
      providerSessionId: sessionId,
      // 这一段是不是别人开出来的，只有运行时知道（材料里的血缘）：是的话它手上就没有
      // `create_session`，于是套娃这件事在它那一侧无从发起 —— 判据是工具在不在，不是拦一次调用。
      // 投递与问状态那两个照旧留着，平级之间双向说话。
      canOpenPeers: materials.lineage === null,
    });

    // 插件必须排在 `start()` 之前装上：装晚了的代价不是「晚一点生效」—— 第一批取走可能已经
    // 发生，那一段就有一段活在「插件还没装」的状态里跑完了（越线自动交接这种看用量做决定的
    // 插件，漏掉的那一批就没人判）。材料从上往下给，「装」由做装配的这一层做。
    for (const plugin of materials.plugins ?? []) agent.use(plugin);

    const { history, normalized } = recovered(materials.history);
    for (const message of history) agent.append(message);

    const landed = new Set(history.map((message) => message.id));
    const waiting = materials.waiting.filter(
      (entry) => entry.messageId === undefined || !landed.has(entry.messageId),
    );
    agent.restore(waiting);

    // 三项次序：
    // - 先挂转发再登记：「出现」之后这一段会话发出来的每一条事实都要转出去，一条不落；
    // - 报「出现」排在开跑之前：一跑起来就可能被别的 Agent `post` 到，那些事实必须排在「出现」
    //   后面，否则订阅者会先收到一条关于它还不认识的会话的事实；
    // - 报「出现」排在写登记表之后：报完那一刻，`get` / `aliveOn` 这两份快照立刻查得到它，
    //   订阅者拿着「出现」去问不会被回一句「没这一段」。
    this.forwarders.set(sessionId, this.forward(sessionId, agent));
    this.residents.set(sessionId, {
      sessionId,
      cwd: materials.cwd,
      lineage: materials.lineage,
      agent,
    });
    this.broadcast({
      type: "resident:appeared",
      sessionId,
      cwd: materials.cwd,
      lineage: materials.lineage,
      agent,
    });

    // 装载时归一过的那几条，补报一条「变了」。转发订阅挂在这一步之前（上面那一组），所以这条
    // 事实走的是和内核自己发的一模一样的那条路 —— 宿主那份唯一的观察者照旧只听事实写库。
    //
    // - 报的是变了而不是出现：这几条本来就存在，装载不是新增；
    // - 为什么必须报：宿主是这个库唯一的写者，它靠事实写库 —— 不报，那一行就停在上一个进程
    //   写它的那一刻（`writing`），而这一段其实已经归成 `aborted`；
    // - 为什么排在 `resident:appeared` 之后：先有「这一段回来了」，才有「它里面有一条变了」。
    for (const message of normalized) agent.emit("message-changed", { agent, message });

    void agent.start();

    return agent;
  }

  /**
   * 给一个 Agent 挂上转发：它的每一条内核事件都变成一条运行时事实（名字与载荷原样，只多一个
   * 会话身份）。交回来的是这一组退订函数，由调用方按会话收好。
   */
  private forward(sessionId: string, agent: SdkAgent): Array<() => void> {
    const offs: Array<() => void> = [];
    for (const name of AGENT_EVENT_LIST) {
      offs.push(
        agent.on(name, (payload) =>
          // 全文件唯一一处类型断言，理由是表与载荷同源：`name` 取自上面那张穷尽表，`payload` 由
          // `agent.on` 按同一个名字给出，拼出来的就是 `RuntimeFact` 里对应的那一支。编译器推不出
          // 「名字与载荷一一对应」这件事实，所以由这里说一次。
          this.broadcast({ type: name, sessionId, ...payload } as RuntimeFact),
        ),
      );
    }
    return offs;
  }

  /**
   * 把一条事实交给每一个订阅者。
   *
   * 这是「把事实交给每个订阅者」的唯一循环：运行时的每一格事实（`resident:` 那两格、
   * `scope:` 那三格、每个 Agent 转发上来的内核事件）都从这里出去，没有第二条路。所以隔离只需要
   * 兜在这一处 —— 漏不出第二个循环去。
   *
   * 一个订阅者抛错：记一句日志，接着交给下一个。抛错既不该连累别的订阅者，也不该打断被观察的
   * Agent（更没有打断这一趟叫醒的道理）。
   *
   * 与内核那条 `observerFailed` 的分工：内核报的是「某个 Agent 的订阅者抛了错」，它有一个
   * Agent 可以挂在上面（那条事实的 `agent` 一格）。这里没有「被观察的活物」可挂 ——
   * `broadcast` 交出去的正是事实本身，来源可能只是一个目录。替它另造一种事实，就得回答
   * 「这条事实的订阅者又抛了错怎么办」，而那是一个死循环。
   *
   * 为什么必须兜：`broadcast` 就在 `assemble()` 里（报「这一段出现了」那一下）。订阅者一
   * 抛，`wake` 会以一个旁路者的错误失败 —— 而那时登记项已经写进 `residents`、`start()` 还没
   * 调用，等于留下一段「登记着却永远不跑」的会话：`get` / `aliveOn` 都说它活着，它却一件事都
   * 不会做。
   */
  private broadcast(fact: RuntimeFact): void {
    for (const listener of this.listeners) {
      try {
        listener(fact);
      } catch (error) {
        this.log.warn(`[runtime] a listener of "${fact.type}" threw; ignored`, error);
      }
    }
  }

  /** 解掉一段会话的转发订阅（整组解，只解这一段会话） */
  private detach(sessionId: string): void {
    const offs = this.forwarders.get(sessionId);
    if (offs === undefined) return;
    this.forwarders.delete(sessionId);
    for (const off of offs) off();
  }

  /** 这一段此刻叫什么；库里已经没有这一段时退回身份本身（说得出是哪一段，不编一个名字） */
  private async labelOf(sessionId: string): Promise<string> {
    return (await this.ports.stored?.(sessionId))?.name ?? sessionId;
  }
}

/**
 * 装载这一刻唯一要修的一件：上个进程没写完的那几条。
 *
 * `pending` / `writing` 是「正在写」的中间态，写它们的那一次请求已经不在了；落到 `aborted`
 * 才归内核开头那两套归一策略管（保留半截还是丢掉）。其余一个字都不动 —— 修尾本来就是外循环
 * 开头那一步的事，这里再修一遍就是两份实现。
 *
 * 给的是新对象：交进来的那一批是别人的（宿主从库里读出来的），就地改它等于替它改库。
 *
 * `normalized` 是状态真的被改过的那几条（还是那一批里的同一批对象，改完之后装进历史的就是
 * 它们）。交回来是因为归一这件事在事实流上本来是无声的：`agent.append` 排在挂转发之前，那几条
 * 的 `messageAdded` / `messageFinished` 谁也听不到。
 */
function recovered(history: readonly AgentNS.Message[]): {
  history: AgentNS.Message[];
  normalized: AgentNS.Message[];
} {
  const normalized: AgentNS.Message[] = [];
  const repaired = history.map((message) => {
    if (
      message.status !== AgentNS.MessageStatus.Pending &&
      message.status !== AgentNS.MessageStatus.Writing
    ) {
      return message;
    }

    const fixed = { ...message, status: AgentNS.MessageStatus.Aborted };
    normalized.push(fixed);
    return fixed;
  });

  return { history: repaired, normalized };
}

/**
 * 最近一条 assistant 消息的正文摘要（截到 300 字，超出以省略号收尾；它还没说过话就是 `null`）。
 *
 * 纯工具调用与纯图片的那几条跳过：它们没有「说了什么」可言。
 *
 * 导出的理由：内存里那一支与库里那一支用同一条口径 —— 宿主读「没有 Agent 的那一段」时直接用
 * 这一个函数，两处各写一遍迟早在截断与跳过规则上漂开。
 */
export function lastAssistantExcerpt(messages: readonly AgentNS.Message[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role !== AgentNS.Role.Assistant) continue;
    const text = plainText(message.content);
    if (text === undefined) continue;
    return text.length > EXCERPT_LIMIT ? `${text.slice(0, EXCERPT_LIMIT)}…` : text;
  }
  return null;
}

/**
 * 最近一条 assistant 消息的正文与它的 id（`null` = 它还一句话都没说过）。
 *
 * 与 {@link lastAssistantExcerpt} 的差别只有两处：不截断（这一条要整段转给它的上级，截断等于替它
 * 改口），并且要 id（报告是靠 id 对账的，靠正文去重会在两次回答内容相同时失效）。
 */
function latestAnswer(messages: readonly AgentNS.Message[]): { id: string; text: string } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role !== AgentNS.Role.Assistant) continue;
    const text = plainText(message.content);
    if (text === undefined) continue;
    return { id: message.id, text };
  }
  return null;
}

/** 一条内容的文字部分：字符串原样，段数组只取 `text` 段（图片与文件没有「说了什么」可言） */
function plainText(content: AgentNS.MessageContent | undefined): string | undefined {
  if (typeof content === "string") return content.trim() === "" ? undefined : content;
  if (content === undefined) return undefined;

  const text = content
    .filter((section): section is AgentNS.TextContentSection => section.type === "text")
    .map((section) => section.text)
    .join("\n");
  return text.trim() === "" ? undefined : text;
}
