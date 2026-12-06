import { AgentNS, type Agent, type AgentEvents, type AgentPlugin } from "@ai-zen/agents-core";
import type { ChatParams } from "@ai-zen/agents-core";
import type { Scope } from "../scope/Scope.js";
import type {
  PeerSessionCreated,
  PeerSessionPort,
  PeerSessionPosted,
  PeerSessionStatus,
  PeerSessionWoken,
} from "../scope/plugins/peers/peerSessionTools.js";
import { SILENT_LOG, type LogSink } from "../shared/logger.js";

import { createAgent } from "./createAgent.js";
import { RuntimePeerSessions } from "./RuntimePeerSessions.js";
import { Scopes } from "./Scopes.js";
import type { ScopeCapabilities } from "./Scopes.js";
import type { SdkAgent } from "./SdkAgent.js";

/**
 * 装出一个 Agent 需要的全部材料，由上层传入。
 *
 * 运行时自己不获取其中任何一项：历史与未取走的 InboxEntry 只有宿主能读到，模型的三级解析只在
 * `createAgent` 中实现。运行时的职责是把这些材料装配成一个可用的对象。
 */
export interface WakeMaterials {
  /** 工作目录：Scope 按它获取（同一目录上的多段会话共用一个 Scope） */
  cwd: string;
  agentId: string;
  /** 这段会话的模型覆盖（三级解析的第一级） */
  modelId?: string;
  /** 与 `modelId` 同级的模型参数覆盖（档位补丁叠加在这份参数上） */
  modelParams?: ChatParams;
  /**
   * 创建这段会话的一方：`null` 表示由人创建，否则是创建它的那段会话的身份。
   *
   * 运行时只用它判断一件事：这段会话能不能再创建下一段会话（防止多层嵌套）。
   * 血缘是会话行上的事实，展示由宿主负责。
   */
  lineage: string | null;
  /** 已落库的历史，按原顺序排列。不包含 AgentDefinition 里的模板消息，那些由 `createAgent` 装入 */
  history: AgentNS.Message[];
  /** 尚未被取走的 InboxEntry（上次没来得及处理的消息），按入队顺序排列 */
  waiting: AgentNS.InboxEntryWithContent[];
  /**
   * 这段会话上要装的插件（例如越线自动交接）。
   *
   * 插件体现这段会话的策略：阈值与开关保存在会话行上，配置在宿主的配置里，只有宿主能确定。
   * 安装由运行时完成：材料由上层传入，装配由负责装配的这一层执行。
   */
  plugins?: AgentPlugin[];
}

/** 创建一段新会话所需的材料：身份由运行时生成，会话行由宿主写入 */
export interface NewPeerSession {
  /** 由哪一段会话创建 */
  lineage: string;
  /** 交给新会话的第一句话（它从空上下文开始，只能靠这句话判断要做什么） */
  prompt: string;
  agentId: string;
  /** 模型覆盖（不传时按该定义的模型走三级解析） */
  modelId?: string;
  /** 模型可读的名字；不传时由宿主根据 `prompt` 生成 */
  label?: string;
}

/** `open` 的结果：成功时交回材料，失败时给出原因（运行时不为宿主推断原因） */
export type OpenPeerSession =
  | { ok: true; sessionId: string; materials: WakeMaterials }
  | { ok: false; reason: "model_unresolved" };

/**
 * 数据库中的一段会话（由宿主现读）：内存里没有它的 Agent 时，名字与「最近说了什么」只能从这里取。
 *
 * `undefined` 表示数据库中没有这一段（会话行已删除），而不是「有这一行但没有 Agent」。
 */
export interface StoredSession {
  /** 会话行上的名字 */
  name: string;
  /** 最近一条 assistant 消息的摘要（已截到 300 字）；它还没有说过话时为 `null` */
  lastMessage: string | null;
}

/**
 * 运行时向宿主借用的四件事。
 *
 * 它们都属于「读写文件、写库」这一类操作：运行时自己不做这些，但必须有地方完成。
 */
export interface RuntimePorts {
  /** 创建一个 Scope（如何发现能力、安装哪些插件由宿主决定） */
  openScope(cwd: string, peers: PeerSessionPort): Promise<Scope>;
  /** 创建一段会话：写会话行、确定身份，并交回装配它所需的材料 */
  open(input: NewPeerSession): Promise<OpenPeerSession>;
  /**
   * 数据库中某段会话的信息，由宿主从会话行现读；`undefined` 表示数据库中没有这一段。
   *
   * 这是「内存里没有它的 Agent」这一情形的唯一信息来源。宿主重启之后登记表为空，而会话行仍在
   * 数据库里：此时这段会话依然存在，只是没人取走它的消息（`alive: false`），不能视为「没有这一段」。
   *
   * 可选参数：只用 SDK 运行（背后没有数据库）时不注入，此时查询一律返回「没有这一段」。
   */
  stored?(sessionId: string): Promise<StoredSession | undefined>;
  /**
   * 给一段会话把 Agent 装回来：宿主读会话行、准备材料、自己调 `wake()`，回它的名字。
   *
   * 已经活着的会话不重建，直接回现状。会话行不在时回 `ok: false`。
   *
   * 可选：只用 SDK 运行（背后没有数据库）时不注入，此时 `wake_session` 一律回"没有这一段"。
   */
  wake?(sessionId: string): Promise<{ ok: true; label: string } | { ok: false }>;
  /** 日志输出（可选）：不注入时不记录任何日志 */
  log?: LogSink;
}

/** 登记项：一段会话与它当前活着的 Agent。一个身份一条，全仓只这一份表 */
interface Resident {
  readonly sessionId: string;
  /** 唤醒时确定的目录：切换项目意味着切换会话，而不是把 Agent 搬到别处 */
  readonly cwd: string;
  readonly lineage: string | null;
  readonly agent: SdkAgent;
}

/**
 * 运行时对外发布的事实。
 *
 * 三种来源，按 `type` 区分：
 * - 运行时自己的两项：一段会话出现（`resident:appeared`）与消失（`resident:gone`）。这两件事只有
 *   运行时知道，Agent 本身无法报告「我在登记表里」；
 * - Scope 的三项（`scope:` 前缀，与上面两项并列）：这个目录的容器已创建（`scope:appeared`）、
 *   已按新配置刷新（`scope:refreshed`）、已销毁（`scope:gone`）。前两项带能力快照（四个维度的
 *   候选名），第三方不必访问容器就能知道当前可用的能力；
 * - 每个 Agent 的内核事件：事件名与载荷原样转发（`started`、`messageAdded`、`state:idle` 等），
 *   只额外附上它所属的会话身份。
 *
 * 内核事件之所以用映射类型拼出而不用手写成员：手写的那一份终究会与内核的事件表不一致，一旦
 * 不一致，订阅者按 `fact.type === "message-added"` 就收窄不出载荷的类型。用映射之后，每个成员
 * 都是「事件名 + 同名载荷 + 会话身份」的组合，订阅者按名字判别即可取得对应载荷。
 *
 * 载荷转发的是对象本身（内核原样给出的对象），不是拷贝：收到事实的一方拿到的就是那条消息。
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
 * 内核事件表的穷尽清单：键与值同名。
 *
 * 它的作用只有一个：防止两边不一致。`keyof AgentEvents` 上新增了事件而这张表没有补上，
 * TypeScript 会直接报缺少属性；表里多写一个内核没有的名字同样无法通过编译。转发逻辑从这张表
 * 取名字，不另抄一份。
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

/** 上面那张表的值：挂转发时要按名字逐个挂载，键与值同名，取哪一边都一样 */
const AGENT_EVENT_LIST: ReadonlyArray<keyof AgentEvents> = Object.values(AGENT_EVENT_NAMES);

/** `send` 的返回值，与工具侧的返回结构相同（`ok` 加两种拒绝原因） */
export type PostResult = PeerSessionPosted;

/** 摘要的截断长度：模型需要的是「最近说了什么」，不需要搬运对方的完整记忆 */
const EXCERPT_LIMIT = 300;

/**
 * 子会话消失时那条通知的来源标签。
 *
 * 来源用 `system` 而不是 `agent`：那段会话已经无法再发言，这条通知是运行时观察到的「它不存在了」，
 * 不是它说出的最后一句话。署名标错，上级会把它当成对方发来的一条消息。
 */
const SESSION_GONE_SOURCE_LABEL = "session-gone";

/**
 * 运行时：让 Agent 保持运行，并让它们互相通信。
 *
 * 三项职责共用同一份登记表：
 * - 常驻：`wake` 装配、登记并启动，`kill` 销毁。一段会话最多有一个 Agent。
 * - 事件驱动：没有人 `await` 也能运行，一条投递会把它从空闲推到忙碌，跑完自动回到空闲。
 *   运行时不提供「等它跑完」的接口，常驻会话也没有「跑完」这个对象。
 * - 发话：`post` 把一句话发给另一段会话（模型侧对应的工具是 `post_message`）。
 *
 * 它还管理 Scope 的生命周期（见 `Scopes`）：容器按目录存活，「这个目录上还有几段会话活着」
 * 可以由登记表直接回答。
 *
 * 它自身不持有数据库、连接、凭证、语言与用户可见文案，也不认识会话行：身份是不透明的字符串，
 * 名字与「最近说了什么」需要查 `ports.stored`。
 */
export class AgentRuntime {
  /**
   * 活着的登记项。只有活着的：销毁与删除会话都会移除登记项，因此「这段会话在我这里还在不在」
   * 与「它有没有 Agent」是同一个问题。
   */
  private readonly residents = new Map<string, Resident>();
  /**
   * 正在进行的装配，记录的是那次调用的 Promise。如果改用「正在装配」的布尔标记，两次并发唤醒
   * 会同时看到 false，从而装配出两个 Agent，而登记表只能留下一个。
   */
  private readonly waking = new Map<string, Promise<SdkAgent>>();
  /** 订阅这些事实的订阅者。只接收事实，不参与任何判断 */
  private readonly listeners = new Set<(fact: RuntimeFact) => void>();
  /**
   * 每个活着的 Agent 的转发订阅，按会话保存。
   *
   * 与登记表分开的原因：登记表回答「谁活着」，这张表回答「谁的转发还没解除」。销毁一段会话只
   * 解除它自己那一组，其他 Agent 不受影响。
   */
  private readonly forwarders = new Map<string, Array<() => void>>();
  /**
   * 每段子会话「已经上报给上级的那条回答」的消息 id。
   *
   * 记录这个只是为了处理一种情况：`idle` 表示状态变化，不表示有话要说。一段会话连续两次进入
   * `idle` 而中间没有新的发言（消息被清空、被中断、被其他方唤醒又立即空闲），没有这份记录就会
   * 把同一条回答上报两次。
   *
   * 按会话 id 记录，`kill` 时不清除：那段会话再次被唤醒时沿用历史，上次上报过的仍然是同一条消息。
   */
  private readonly reported = new Map<string, string>();
  /**
   * 正在收工（`close()`）。收工过程中每段会话都会执行一次 `kill()`，这不表示「它消失了」：
   * 上层也正要停下，此时再向上报一条消失通知只是噪音。
   */
  private closing = false;

  /**
   * 日志输出位置。默认 {@link SILENT_LOG}（不注入时不写日志）。
   *
   * 把它保存成字段，而不是在每个方法里现算 `ports.log ?? SILENT_LOG`：默认值只在一处确定，
   * 「不注入日志时会发生什么」才有明确答案。
   */
  private readonly log: LogSink;

  /** Scope 集合：按目录一份，创建与销毁都由它管理 */
  readonly scopes: Scopes;

  /** PeerSession 的三个方法组成的端口：插件用它创建那三个工具，宿主不需要了解细节 */
  readonly peerSessions: PeerSessionPort;

  constructor(private readonly ports: RuntimePorts) {
    this.log = ports.log ?? SILENT_LOG;
    this.peerSessions = new RuntimePeerSessions(this);
    // 子会话的上行消息挂在自己的事实流上：回答上报给创建它的那段会话。挂在这里而不是挂在
    // 每个 Agent 上，因为要报的是「这段会话回到 idle」，那是运行时与内核交界处的事实，
    // 只有这一处同时看得到会话身份与它的血缘。
    this.observe((fact) => {
      if (fact.type === "idle") this.reportAnswer(fact.sessionId);
    });
    this.scopes = new Scopes({
      openScope: (cwd, peers) => this.ports.openScope(cwd, peers),
      aliveSessions: (cwd) => this.aliveOn(cwd),
      peers: this.peerSessions,
      log: this.log,
      // 容器的三项事实原样转成对外的事实流，一一对应（类型名加 `scope:` 前缀，与
      // `resident:` 那两项并列）。这里不增、不减、不合并：容器报什么就是什么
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
   * 订阅运行时发布的事实，返回退订函数（可以重复调用，不抛错）。
   *
   * 订阅是旁路：订阅者不改变任何决定，也不参与任何判断。订阅晚的一方拿不到已经发生过的事实，
   * 因为它只报告变化；当前状态由 `get` / `aliveOn` 提供。
   */
  observe(listener: (fact: RuntimeFact) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 这段会话当前活着的 Agent；没有时为 `undefined` */
  get(sessionId: string): SdkAgent | undefined {
    return this.residents.get(sessionId)?.agent;
  }

  /** 这个 Agent 属于哪一段会话；查不到说明它不属于任何会话（被派出去的子 Agent） */
  sessionOf(agent: Agent): string | undefined {
    for (const [sessionId, resident] of this.residents) {
      if (resident.agent === agent) return sessionId;
    }
    return undefined;
  }

  /** 这个目录上还活着哪几段会话（销毁容器之前查询的就是它） */
  aliveOn(cwd: string): readonly string[] {
    const sessionIds: string[] = [];
    for (const [sessionId, resident] of this.residents) {
      if (resident.cwd === cwd) sessionIds.push(sessionId);
    }
    return sessionIds;
  }

  /**
   * 唤醒：装配、登记、启动。
   *
   * 幂等：已经活着就返回现有的 Agent；正在装配则等待同一次装配。两个调用方同时唤醒同一段会话
   * （客户端连续点击两次发送）不应装配出两个 Agent：那段会话只有一份记忆，两个 Agent 会同时写它。
   *
   * 装不出来就抛错（模型解析失败、定义文件读取失败、历史格式不正确），并且不留下登记项：
   * 一个只装了一半的会话留在登记表里，等于对外表示「它活着」，而它连消息都收不了。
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
   * 给一段会话把 Agent 装回来，可选带一句交给它的话。
   *
   * 幂等由宿主那一格保证（已经在跑就不重启）。带的那句话走与 `post` 同一条投递路径：投不进去时
   * 如实回 `delivered: false`，不把「装起来了」当成「它收到了」。
   */
  async wakeSession(input: {
    from: string;
    sessionId: string;
    message?: string;
  }): Promise<PeerSessionWoken> {
    const woken = await this.ports.wake?.(input.sessionId);
    if (woken === undefined || !woken.ok) return { found: false };

    const delivered =
      input.message === undefined
        ? false
        : (await this.post({ from: input.from, to: input.sessionId, content: input.message })).ok;

    return { found: true, label: woken.label, delivered };
  }

  /**
   * 发话：把一句话发给另一段会话。
   *
   * 投递不创建会话，也不复活会话：目标没有 Agent 就是没有投出去，由发起方决定如何告知用户。
   * 两种拒绝原因要区分开：`gone` 表示这段会话不存在（会话行也没了），`dead` 表示会话行还在，
   * 只是没人取走消息。只有宿主能给出这个判断，因此查询 `stored`。
   *
   * 优先级用 high：这属于「另一段会话对我说的话」，与用户输入同级。内循环在工具结束的边界就会
   * 取走它（`Agent.landHigh`，只处理 high），对方等我这边干活时不必等这一批工具调用全部结束
   * （low 只在外循环取件时才被看到，这一批不结束就递不进来）。
   *
   * 只有将来的外部通知（QQ、Email 这类真正的来信，回不回、什么时候回都不影响）才该用 `low`：
   * 安静地排在队尾，等这一批处理完。宿主与 SDK 内部目前没有用 `low` 投递给人看的消息，唯一
   * 例外是交接那条指令，原因写在 `HandoffService.pushAndWatch`。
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

    // 署名使用发起方当前的名字：名字保存在会话行上，本地再存一份会过期
    const label = await this.labelOf(input.from);
    target.agent.send({
      content: input.content,
      priority: "high",
      source: { kind: "agent", label },
    });
    // `owned` 表示「这一段是不是我创建的」：我创建的，它的回答会自动回给我；不是我创建的，它
    // 的回答回给它自己的上级，这句话投到了也带不回回音
    return { ok: true, owned: target.lineage === input.from };
  }

  /**
   * 把一段子会话刚说完的话上报给创建它的会话。
   *
   * 这是整个模型中唯一的上行通道，它不看这条回答原本回复谁：一段会话的每句话都是对它上级说的。
   * 因此「记得汇报」不依赖对子会话提出要求，它记不记得都不影响这句话能否送到。
   *
   * 四种情况不上报：这段会话的登记项已经不存在；它不是子会话（`lineage === null`，它的收件人
   * 是人，也就是屏幕）；这一轮没有文本回答（只调用了工具）；这条回答已经上报过。
   *
   * 转发原文，不截断、不加包装：上级需要的就是它说了什么，而「谁说的」已经在来源里标明
   * （`source: { kind: "agent", label }`）。
   */
  private reportAnswer(sessionId: string): void {
    const resident = this.residents.get(sessionId);
    if (resident === undefined) return;
    const owner = resident.lineage;
    if (owner === null) return;

    const answer = latestAnswer(resident.agent.messages);
    if (answer === null) return;
    if (this.reported.get(sessionId) === answer.id) return;
    // 先记录再投递：投递是异步的，若在投递之后记录，两条 `idle` 挨得很近时会把同一段回答上报两次
    this.reported.set(sessionId, answer.id);

    void this.post({ from: sessionId, to: owner, content: answer.text })
      .then((sent) => {
        if (sent.ok) return;
        // 投不出去只有一种可能：上级不在（没被唤醒，或者已经销毁）。这是唯一允许丢弃一条回答
        // 的情况，因为读它的人不存在。
        this.log.warn(
          `[runtime] an answer of ${sessionId} was not delivered to its owner ${owner}: ${sent.reason}`,
        );
      })
      // 投递过程本身出错（例如读名字时数据库报错）：这条路径没有人等待结果，不捕获会成为
      // 未处理的 rejection，进而导致进程退出
      .catch((error: unknown) => {
        this.log.warn(`[runtime] an answer of ${sessionId} could not be posted`, error);
      });
  }

  /**
   * 把「它消失了」上报给创建它的会话。
   *
   * 它与回答走同一条上行通道，但这条不是回答：那段会话再也写不出话了。少了这条通知，上级会
   * 一直等待一个不会到来的回答，这是「谁创建的会话就回给谁」这一模型自身的缺口，补上它的就是
   * 这条通知。
   *
   * 三种情况不上报：正在收工（`close()` 里每段会话都会销毁，上层也正要停下）；它不是子会话；
   * 上级不在（没被唤醒，或者已经销毁），与回答的处理相同，没有人可报告。
   */
  private announceGone(sessionId: string, lineage: string | null): void {
    if (this.closing || lineage === null) return;
    const owner = this.residents.get(lineage);
    if (owner === undefined) return;

    // 名字需要现读（会话行可能已被删除，此时退回身份本身）。读完再投递，投递时上级可能也已被
    // 销毁，`send` 会抛错，那种情况在这里捕获：报不进去就到此为止
    void this.labelOf(sessionId)
      .then((label) => {
        try {
          owner.agent.send({
            content:
              `Peer session "${label}" is gone: it was closed or deleted, so no further ` +
              "answers will arrive from it.",
            // 用 high：与用户输入同级，它决定上级是否需要重做一遍工作，不能等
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
      // 读名字这一步也可能出错：这条路径没有人等待结果，同样要捕获
      .catch((error: unknown) => {
        this.log.warn(`[runtime] the death of ${sessionId} could not be announced`, error);
      });
  }

  /**
   * 一段会话当前的状态：忙不忙、名字、最近说了什么。
   *
   * 不返回完整消息与历史：这个结果的读者只有另一段会话的模型，给出原文它会搬运对方的记忆。
   *
   * `found: false` 表示「我这儿没有它的 Agent」：会话行被删除，或者进程重启之后还没有人唤醒它，
   * 都属于这种情况。
   */
  async status(sessionId: string): Promise<PeerSessionStatus> {
    const resident = this.residents.get(sessionId);
    if (resident !== undefined) {
      return {
        found: true,
        status: resident.agent.state,
        // 登记表里只有活着的 Agent（销毁与删除会话都会移除登记项），因此查到就是活着
        alive: true,
        label: await this.labelOf(sessionId),
        lastMessage: lastAssistantExcerpt(resident.agent.messages),
      };
    }

    // 内存里没有它的 Agent：查询数据库。宿主重启之后登记表为空，而会话行仍在，说明这段会话
    // 存在，只是没人取走它的消息，不能视为「没有这一段」。
    const stored = await this.ports.stored?.(sessionId);
    if (stored === undefined) return { found: false, status: null };

    return {
      found: true,
      // 没有 Agent 就没有忙闲状态：不能用 `idle` 顶替
      status: null,
      alive: false,
      label: stored.name,
      lastMessage: stored.lastMessage,
    };
  }

  /**
   * 创建一段 PeerSession：写会话行、装配、把 `prompt` 递进去，创建完成后返回。
   *
   * 只能创建一层：本身由别的会话创建出来的会话不能再创建下一层；被派出去的子 Agent（subagent）
   * 不属于任何会话，同样不能创建。判断依据是登记表里的血缘，这一信息只有运行时掌握，所以这条
   * 限制落在这里，而不是放在一处查不到它的校验里。
   *
   * 不等待对方的答复：它收到这句话之后怎么做、什么时候做，不是这里能决定的。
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
    // 模型解析失败属于结构化拒绝：模型能理解这个原因，可以改用其他 AgentDefinition 或自己完成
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
   * 销毁：Agent 被销毁，登记项移除，会话行与历史保留。
   *
   * 四步的顺序不能调换：
   * - 先移除登记项再销毁：销毁会发出最后几条事件，此时这段会话不应还能被查到活着的 Agent，
   *   也不应有人在这时向它投递消息；
   * - 销毁之后再上报「消失」：它最后那几条事实要排在这条通知之前转发出去；
   * - 上报之后再解除这一组转发订阅：如果先解除，订阅者永远不会知道自己漏掉了什么。
   */
  kill(sessionId: string): void {
    const resident = this.residents.get(sessionId);
    if (resident === undefined) return;

    this.residents.delete(sessionId);
    resident.agent.kill();
    this.broadcast({ type: "resident:gone", sessionId });
    this.detach(sessionId);
    // 通知上级的上报排在解除订阅之后：这条事实要先走完自己的转发，才轮到与它有关的收尾。
    // 血缘只能在这一刻读取：登记项已经删除，而「它是不是我创建的」只有登记项知道。
    this.announceGone(sessionId, resident.lineage);
  }

  /** 收工：销毁全部 Agent、销毁全部 Scope。这是进程退出前的最后一步；此后再唤醒需要重新提供材料 */
  async close(): Promise<void> {
    this.closing = true;
    for (const sessionId of [...this.residents.keys()]) this.kill(sessionId);
    await this.scopes.disposeAll();
  }

  /**
   * 装配：取容器、创建 Agent、安装材料里的插件、把历史接在模板后面、把未取走的 InboxEntry 放回队列。
   *
   * 两处顺序有具体理由：
   * - 历史逐条 `append`，不给 `agent.messages` 整体赋值：那个数组是记忆的唯一来源，替换它会让
   *   已经取得引用的地方继续指向旧内容；
   * - 放回队列排在装载历史之后：一条 InboxEntry 是否已经落地，判断依据是它对应的消息在不在
   *   已装好的历史里。顺序反过来就耍另找一份记录。
   *
   * 插件安装与「上报出现」都排在 `start()` 之前，原因分别写在那两处。
   */
  private async assemble(sessionId: string, materials: WakeMaterials): Promise<SdkAgent> {
    const scope = await this.scopes.for(materials.cwd);

    const agent = await createAgent(scope, materials.agentId, {
      modelId: materials.modelId,
      modelParams: materials.modelParams,
      // 出网标识使用会话 id：服务方用它做路由与 prompt 前缀缓存，重启后仍是同一段上下文
      providerSessionId: sessionId,
      // 这段会话是否由别的会话创建，只有运行时知道（材料里的血缘）：是的话它手上没有
      // `create_session` 工具，无法创建下一层。依据是工具是否存在，而不是拦截某次调用。
      // 投递与查询状态两个工具照旧保留，同级的会话之间可以双向通信。
      canOpenPeers: materials.lineage === null,
    });

    // 插件必须在 `start()` 之前安装：装晚了不只是「晚一点生效」，第一批取件可能已经发生，
    // 这段会话会有一部分在「插件尚未安装」的状态下跑完（越线自动交接这类按用量判断的插件，
    // 漏掉的那一批就没有人判断）。材料由上层传入，安装由负责装配的这一层完成。
    for (const plugin of materials.plugins ?? []) agent.use(plugin);

    const { history, normalized } = recovered(materials.history);
    for (const message of history) agent.append(message);

    const landed = new Set(history.map((message) => message.id));
    const waiting = materials.waiting.filter(
      (entry) => entry.messageId === undefined || !landed.has(entry.messageId),
    );
    agent.restore(waiting);

    // 三项顺序：
    // - 先挂转发再登记：上报「出现」之后这段会话发出的每一条事实都要转出去，一条不落；
    // - 上报「出现」排在启动之前：一跑起来就可能被别的 Agent `post` 到，那些事实必须排在「出现」
    //   之后，否则订阅者会先收到一条关于它还不认识的会话的事实；
    // - 上报「出现」排在写登记表之后：上报那一刻，`get` / `aliveOn` 这两份快照立即查得到它，
    //   订阅者拿着「出现」去查，不会被回答「没有这一段」。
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
    // 事实走的是和内核自己发的一模一样的那条路，宿主那份唯一的观察者照旧只靠事实写库。
    //
    // - 上报的是「变了」而不是「出现」：这几条本来就存在，装载不是新增；
    // - 为何必须报：宿主是这个数据库唯一的写者，它靠事实写库；不报，那一行就停在上一个进程
    //   写它的那一刻（`writing`），而这段会话实际上已经归成 `aborted`；
    // - 为何排在 `resident:appeared` 之后：先有「这段会话回来了」，才有「它里面有一条变了」。
    for (const message of normalized) agent.emit("message-changed", { agent, message });

    void agent.start();

    return agent;
  }

  /**
   * 给一个 Agent 挂上转发：它的每一条内核事件都转成一条运行时事实（名字与载荷原样，只多一个
   * 会话身份）。返回的是这一组退订函数，由调用方按会话保存。
   */
  private forward(sessionId: string, agent: SdkAgent): Array<() => void> {
    const offs: Array<() => void> = [];
    for (const name of AGENT_EVENT_LIST) {
      offs.push(
        agent.on(name, (payload) =>
          // 全文件唯一一处类型断言，依据是表与载荷同源：`name` 取自上面那张穷尽表，`payload` 由
          // `agent.on` 按同一个名字给出，拼出来就是 `RuntimeFact` 里对应的那一项。编译器推不出
          // 「名字与载荷一一对应」，所以由这里声明一次。
          this.broadcast({ type: name, sessionId, ...payload } as RuntimeFact),
        ),
      );
    }
    return offs;
  }

  /**
   * 把一条事实交给每个订阅者。
   *
   * 这是「把事实交给订阅者」的唯一循环：运行时的每一类事实（`resident:` 两项、`scope:` 三项、
   * 每个 Agent 转发上来的内核事件）都从这里出去，没有第二条路径，所以异常隔离只需要放在这一处。
   *
   * 一个订阅者抛错：记一句日志，然后继续交给下一个。抛错不应连累其他订阅者，也不应打断被观察的
   * Agent，更不应打断这次唤醒。
   *
   * 与内核 `observerFailed` 的分工：内核报告的是「某个 Agent 的订阅者抛了错」，那条事实有一个
   * Agent 可以挂在上面（事实里的 `agent` 字段）。这里没有「被观察的对象」可挂：`broadcast` 交出去
   * 的就是事实本身，它的来源可能只是一个目录。为它另造一种事实，就要回答「这条事实的订阅者又抛了
   * 错怎么办」，那会形成循环。
   *
   * 必须捕获的原因：`broadcast` 在 `assemble()` 里（上报「这段会话出现了」那一步）被调用。订阅者
   * 抛错会让 `wake` 因一个旁路错误而失败，而那时登记项已经写进 `residents`、`start()` 还没有
   * 调用，结果是一段「登记着却永远不运行」的会话：`get` / `aliveOn` 都说它活着，它却什么都不做。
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

  /** 解除一段会话的转发订阅（整组解除，只影响这一段会话） */
  private detach(sessionId: string): void {
    const offs = this.forwarders.get(sessionId);
    if (offs === undefined) return;
    this.forwarders.delete(sessionId);
    for (const off of offs) off();
  }

  /** 这段会话当前的名字；数据库里已经没有这一段时返回身份本身（能说明是哪一段，不编造名字） */
  private async labelOf(sessionId: string): Promise<string> {
    return (await this.ports.stored?.(sessionId))?.name ?? sessionId;
  }
}

/**
 * 装载这一刻唯一要修的一件事：上个进程没写完的那几条消息。
 *
 * `pending` / `writing` 是「正在写」的中间状态，写它们的那次请求已经不在了；落成 `aborted` 才
 * 由内核开头那两套归一策略接管（保留半截还是丢掉）。其余内容一律不改：修正尾状态本来就是
 * 外循环开头那一步的事，这里再修一遍就成了两份实现。
 *
 * 返回的是新对象：传入的那一批属于别人（宿主从数据库读出来的），就地修改等于替它改库。
 *
 * `normalized` 是状态确实被改过的那几条（仍是同一批对象，改完之后装进历史的就是它们）。单独交回
 * 是因为归一在事实流上本来是无声的：`agent.append` 排在挂转发之前，那几条的 `messageAdded` /
 * `messageFinished` 没有人能听到。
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
 * 最近一条 assistant 消息的正文摘要（截到 300 字，超出以省略号结尾；它还没说过话时为 `null`）。
 *
 * 纯工具调用与纯图片的那几条跳过：它们没有「说了什么」可言。
 *
 * 导出的原因：内存中的情形与数据库中的情形使用同一套规则。宿主读取「没有 Agent 的那一段」时
 * 直接使用这个函数，两处各写一遍，截断与跳过规则最终会不一致。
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
 * 最近一条 assistant 消息的正文与它的 id（`null` 表示它还没有说过话）。
 *
 * 与 {@link lastAssistantExcerpt} 的差别有两处：不截断（这条要整段转给它的上级，截断等于替它
 * 改口），并且要 id（上报靠 id 核对，靠正文去重会在两次回答内容相同时失效）。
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

/** 一段内容中的文字部分：字符串原样返回，段数组只取 `text` 段（图片与文件没有「说了什么」可言） */
function plainText(content: AgentNS.MessageContent | undefined): string | undefined {
  if (typeof content === "string") return content.trim() === "" ? undefined : content;
  if (content === undefined) return undefined;

  const text = content
    .filter((section): section is AgentNS.TextContentSection => section.type === "text")
    .map((section) => section.text)
    .join("\n");
  return text.trim() === "" ? undefined : text;
}
