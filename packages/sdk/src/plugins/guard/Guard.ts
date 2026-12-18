/**
 * 硬线防护：用量越过 guard 线的那一次请求根本不发出去。
 *
 * 语义只有一条：请求前读「上一次回答带上去多少输入」，到线就不发 —— 不兜底、不降级、不让厂商回一个错，
 * 也不先警告再放行（账 3.9）。拒的就是一次请求，循环本身还活着：这一轮收尾，下一句照常投进来、照常判。
 * 这里会出什么错：把拒绝写成抛错。钩子里抛出的异常会穿出循环，那一段执行从此投递进去也不动，
 * 而界面上看起来它还活着 —— 拒绝是**交回一句拒因**（`§6.2` 的拒绝形状），抛错只留给「装配错了」那一种。
 *
 * ## 它现在是 `app.pipeline("innerLoopStart")` 上的一道中间件
 *
 * 搬成中间件之前它是 `Sessions.bootstrap` 里 `agent.use(guardHooks(...))` 挂上去的一颗钩子，排在
 * **素材出网（`asset/transport.ts`）之前**；搬进来之后它在 `app.pipelines.hooks()` 那一折里，也就排在
 * 素材出网**之后**。这一格次序的代价是开销，不是行为：硬线判的是 `agent.messages` 上「上一次回答带上去
 * 多少输入」，素材出网改的是这一次请求的 `request.messages`（副本，不写回历史）—— 两者不共享一格，
 * 判据一个字不变，被拒的那一次请求仍然是「压根没发出去」。代价只是被拒的那一轮会白读一遍素材字节、
 * 白编一遍 base64。
 */
import type { Agent } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { thresholdsOf, type ThresholdsDeps } from "../handoff/thresholds.js";
import { type SessionWireRow, sessionWireRowOf } from "../../modules/session/records.js";
import { lastPromptTokens } from "../../modules/session/usage.js";
import { DEFAULT_GUARD_LINE } from "./cells.js";
import { blockedSentence } from "./hardLine.js";
import type { NoticeRow } from "../../modules/notice/records.js";

/** 撞线那条通知的码：客户端按它做条件判断，文案改几次这一格不动 */
export const GUARD_BLOCKED_NOTICE_CODE = "guard_blocked";

/**
 * 判线要的那几格：通知域（那一句翻译口与推通知的口）、会话域（现读行、写行）、行上认领着的格
 *（写行之后按认领把那一袋折到顶格）、定义域（阈值三层里中间那一层）。
 *
 * 挑这几格而不是整个根：这一颗只做这三件事，别的域一概不碰（`Pick<App, ...>` 同时是「根上有没有
 * 这一格」的判据，与别的模块同一个写法）。
 */
export type GuardDeps = Pick<App, "notices" | "sessions" | "rows" | "definitions" | "translator">;

/** 一次改写要动的那两格：`null` 是「跟随定义那一格」这个有意义的取值，不是「没给」 */
export interface ThresholdWrites {
  readonly handoffThreshold: number | null;
  readonly guardThreshold: number | null;
}

/**
 * 一段会话的簿子。
 *
 * 两格各说一件事：哪一颗执行体在判它（换了一颗就是新的一段开始了），与上一次说出去的那一对数。
 */
interface Book {
  /** 判这一段的那颗执行体（`agent.id`）：关掉再唤醒、换定义重装造的是新的一颗 */
  readonly body: string;
  /** 上一次说出去的那一对数：数与线都没变就是同一次撞线，不再说第二条（账 3.7） */
  reported?: { readonly used: number; readonly guard: number };
}

/**
 * 防护模块挂在根上的那份服务（读作 `app.guard`）：判定与簿子都在它身上。
 *
 * 为什么簿子必须有地方放：`reported` 此前是 `guardHooks` 那个闭包里的一格，一次 `agent.use` 一份；
 * 中间件是装上就一直在的**一份**（安装期定死，`§6.2`），所以「同一对数字只报一条」的那本账得按会话
 * 记在这一个对象上。两个口（中间件与那一条过程）用的是同一个对象 —— 各造一份就是两本账。
 */
export class Guard {
  /**
   * 按会话 id 记的簿子。
   *
   * 键是会话 id 而不是执行体：那一对数字说的是「这一段会话的输入用量与它的两条线」，而中间件手里只有
   * `ctx.agent`；会话 id 是执行体上唯一指得回「这一段」的那一格（`AgentContext.sessionId`）。
   *
   * 两种情形都会清掉一项，两处都不是「兜底」：
   * - **换了执行体**（`body` 与簿上那颗不一样）：关掉再唤醒、换定义重装都是「这一段重新开始」，那一条
   *   通知该重新有机会说一次 —— 今天那个闭包本来就是跟着执行体重造的（`Sessions.bootstrap` 每唤一次
   *   挂一颗）。不换账的话，重装之后同样的数字撞线会静默地一条不报。
   * - **这一段已经不是活物**（`Sessions.get` 是同步的，交回 `undefined`）：建新账那一刻顺手扫一遍，
   *   于是簿子的大小由「还活着的会话 + 上一次扫到现在新撞线的」圈住，不随跑过的会话数长。
   *
   * 簿子**只在进程内**（换一台宿主就是空的），所以「同一对数字不说第二条」还要在账上兜一层：这一段
   * 名下已经有一条一模一样的永久通知就不再写（见 `judge()` 第 ③ 档）。那一层不是多余的 —— 装载之后
   * 那一句被拦下的话会自己重试一次（末尾判据说它欠一轮，`session/Session.ts` 的 `owesRound`），每醒
   * 一次刷一条同样的告警是用户看得见的噪声。
   *
   * `events.ts` 里有 `agent.removed` 这个名字，但全仓今天没有任何一处发它（也没有人定下它的载荷形状），
   * 挂上去是挂在空气上；它真有生产者之后，那一处比这里的扫描更准，换成它即可。
   */
  private readonly books = new Map<string, Book>();

  /** 阈值那三层折出来要的两格（`thresholdsOf` 的入参，行上那一层读的是会话域自己） */
  private readonly lines: ThresholdsDeps;

  constructor(private readonly app: GuardDeps) {
    // 会话域自己就是 `SessionRowReader`（按 id 现读一行），不另包一层
    this.lines = { definitions: app.definitions, rows: app.sessions };
  }

  /**
   * 判这一段这一次请求：交回拒因（这一次请求不发），或者 `undefined`（没意见，放行）。
   *
   * 三档，与搬进来之前**逐条同义**：
   * 1. 一条用量都没回来过（第一条请求之前）：没有可依的数，也就不判；
   * 2. 在线下：放行，并把上一次那条忘掉 —— 护栏放行过一次之后重新算；
   * 3. 到线：交回那句拒因，并按「同一对数字只报一条」推那条通知。
   *
   * 阈值每次判定现读，而且读的是**唯一那一处**（`handoff/thresholds.ts` 的 `thresholdsOf`：会话行上那
   * 一格 > 定义上那一格）：改完定义（或重新读一遍目录）、或者在会话行上设了这段
   * 自己的覆盖之后，下一轮就按新值算，不重建执行体（账 3.14）。交接那一条软线读的是同一个函数 ——
   * 两处各写一遍读法的话，用户在行上设的覆盖只对其中一条生效。
   *
   * 缺省是**这一颗**的（`DEFAULT_GUARD_LINE`）：折法交回 `guard: null` 时（这一格不在：定义被删了
   * 而行上也没设覆盖）用它的缺省，不由核心代它拿出一个数（TRD §4.2：那一格归这一颗，补缺省也归它）。
   * 这里会出什么错：在挂上去的那一刻把阈值算成一个数存下来，用户调到线下的那一次仍然被拒，
   * 而界面上那条线明明已经改过了。
   */
  judge(agent: Agent): string | undefined {
    const sessionId = sessionIdOf(agent);
    const book = this.bookOf(sessionId, agent.id);
    // 阈值现读：行上那一格、定义那一格三层由 `thresholdsOf` 一处折出来，这里不再自己判一次
    const line =
      thresholdsOf(this.lines, { sessionId, agentId: definitionOf(this.app, sessionId) }).guard ??
      DEFAULT_GUARD_LINE;
    // ① 一条用量都没回来过：没有可依的数，也就不判
    const used = lastPromptTokens(agent.messages);
    if (used === undefined) return undefined;

    // ② 在线下：放行，并把上一次那条忘掉 —— 护栏放行过一次之后重新算
    if (used < line) {
      book.reported = undefined;
      return undefined;
    }

    // 这一句两处用：拒这一次请求的理由，与那条通知的正文。字面量在 `shared/hardLine.ts`
    //（与一次性执行体那几路共用那一句），这里只负责按当前语言渲染
    //
    // 按**这一段会话所属那个项目**的语言（`TRD.md` §18.3：「读的那一侧按这一次的处境」）：同一台宿主
    // 上两个项目各写各的语言，两段会话的拒因就是各自那一句
    const sentence = blockedSentence(
      this.app.translator.at({ workspaceId: this.app.sessions.row(sessionId)?.workspaceId }),
      used,
      line,
    );
    // ③ 连着撞同一对数字只留一条：提示栏位有限，逐次刷屏会把别的通知盖掉
    if (book.reported?.used !== used || book.reported.guard !== line) {
      book.reported = { used, guard: line };
      // 簿子按执行体记（`books`），换一台宿主就空了，而装载之后这一句会自己重试一次 —— 于是这一段
      // 名下已经有一条一模一样的永久通知就不再写第二条。判据落在这本账上：换几次宿主都只有一条，
      // 用户自己清掉之后下一次撞线再说一次（那条通知本来就是「永久留到用户自己清」）
      if (!this.app.notices.list(sessionId).some((notice) => sameNotice(notice, sentence))) {
        this.app.notices.push({
          level: "warning",
          code: GUARD_BLOCKED_NOTICE_CODE,
          sessionId,
          // 永久留到用户自己清：不改阈值、不换模型，下一句话还是被拒，这条得有机会读到
          durationMs: null,
          message: sentence,
        });
      }
    }
    return sentence;
  }

  /**
   * 这一段的两条阈值一次写完，交回改完之后过线的整行（`session.updateThresholds` 的那一格）。
   *
   * 为什么写在服务上而不是过程实现里：写进哪几格是交接模块认领的那三格（`ext.handoff` 的
   * `handoffThreshold` / `guardThreshold`），抬到线上那一份也得按认领来 —— 这两件事都归这一颗，
   * 过程那一层只把入参递过来、把回执摆成线上的形状。
   *
   * 判据一概不在这里：「硬线必须大于软线」这类约束旧版就没有（用户想先把软线调到硬线之上试一下也是
   * 合法的），负数也不拒 —— 这两格是这一段自己的临时覆盖。行不在就是 `patch` 抛的那一条 `not-found`，
   * 这一层不另造一句。
   */
  updateThresholds(sessionId: string, writes: ThresholdWrites): SessionWireRow {
    const row = this.app.sessions.patch(sessionId, {
      // 袋子叫什么由这一侧给（核心不认识它，§9 末句）：`guard` 写的是交接那一袋里的两格 —— 它
      // `requires: ["handoff"]`，认领方一定在
      ext: {
        key: "handoff",
        changes: { handoffThreshold: writes.handoffThreshold, guardThreshold: writes.guardThreshold },
      },
    });
    return sessionWireRowOf(this.app.rows.claims("session"), row);
  }

  /**
   * 这一段的簿子：同一个执行体就用原来那一本，换了一颗就重开一本（顺手扫掉已经不是活物的那几段）。
   * 两种情形各一条理由，见 {@link books}。
   */
  private bookOf(sessionId: string, body: string): Book {
    const taken = this.books.get(sessionId);
    if (taken !== undefined && taken.body === body) return taken;
    if (taken === undefined) this.forgetDead();
    const fresh: Book = { body };
    this.books.set(sessionId, fresh);
    return fresh;
  }

  /** 活物表里已经没有的那几段：它们的簿子再没有人会读（{@link books} 的第 2 条） */
  private forgetDead(): void {
    for (const sessionId of [...this.books.keys()]) {
      if (this.app.sessions.get(sessionId) === undefined) this.books.delete(sessionId);
    }
  }
}

/**
 * 账上这一条是不是「同一次撞线」的那条告警：同一个码、同一句正文、而且也是永久的那一条。
 *
 * 正文里带着那对数（用量与线），所以「同一对数字」这件事由渲染好的那一句说了算 —— 数字变了、
 * 或者用户换了语言之后那句是另一句，那就是该说的新话，不算重复。
 * `durationMs === null` 一并比：限时的那一条自己会消失，不能拿它顶掉一条该一直留着的。
 */
function sameNotice(notice: NoticeRow, sentence: string): boolean {
  return (
    notice.code === GUARD_BLOCKED_NOTICE_CODE &&
    notice.durationMs === null &&
    notice.message === sentence
  );
}

/**
 * 这一段会话的 id。
 *
 * 内核把它记在 `AgentContext.sessionId` 上，而那一格在类型上是**可选**的（一次性执行体与某一段会话
 * 无关）。这一档守卫判的正是「这一段会话上一次回答带上去多少」，没有会话就没有那件事可判 —— 而这台
 * 宿主只把 `app.pipelines.hooks()` 交给会话执行体（`Sessions.bootstrap` ①之五），一次性执行体身上那颗
 * 是 `hardLineOf`（`session/oneShot.ts` 与子代理那两处）。所以走到这里而没有 id 是装配错了：报出来
 * （内核按拒绝处置：能拒的钩子抛错＝不放行），不悄悄放行 —— 放行的话，一颗挂错了的执行体永远不判。
 */
function sessionIdOf(agent: Agent): string {
  const sessionId = agent.sessionId;
  if (sessionId === undefined) {
    throw new Error(
      "防护线挂到了一颗不属于任何会话的执行体上：它没有 sessionId，判不了这一段的两条阈值（`app.pipelines.hooks()` 只该交给会话执行体）",
    );
  }
  return sessionId;
}

/**
 * 这一段名下那条定义。
 *
 * 只有一处来源：会话行上那一格（`row.agentId`）—— 行改指另一条定义之后两条线跟着走，这正是
 * `thresholdsOf` 的口径，这里不另存一份（存一份就会在行被改指之后按旧定义判）。
 *
 * 读不到行时**不拿一个出厂值顶上去**：活物在跑而它的行已经没了是一个不该发生的状态（`Sessions.delete`
 * 是先杀活物再删行），顶上去的话这一段会按 40% / 80% 判，而界面上那两条线是别的数 —— 报出来，让
 * 「这一段没有可判的定义」这件事在撞线那一刻就说得清。
 */
function definitionOf(app: GuardDeps, sessionId: string): string {
  const row = app.sessions.row(sessionId);
  if (row === undefined) {
    throw new Error(
      `判会话「${sessionId}」的防护线时读不到它的行：这一段没有可判的定义，两条阈值折不出来`,
    );
  }
  return row.agentId;
}
