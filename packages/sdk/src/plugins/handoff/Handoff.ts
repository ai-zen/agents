/**
 * 交接模块挂在根上的那一份服务（读作 `app.handoff`，`TRD.md` §6.1 的「贡献」那一口 `app.provide`）。
 *
 * 四件事都在它身上，别处不另存：
 *
 * 1. **行上那三格的读写**（`cellsOf` / `withCells`）：那三格是这一颗认领的（`plugins/handoff/cells.ts` 的
 *    `handoffRowCells`），读坏了取出厂值、写的时候别的模块认领的键一个字不动；
 * 2. **那一条写行**（`updateAutoHandoff`）：`session.updateAutoHandoff` 的实现，写与抬在一处 ——
 *    与 `Guard.updateThresholds` 同一个形状（写进哪几格、抬到线上那一份长什么样都归模块）；
 * 3. **门那一份按会话记的表**（`arm` / `disarm` / `gateAt`，`plugins/handoff/Gate.ts` 的 `HandoffGates`）；
 * 4. **按会话记的那几本账摘掉**（`forget` / `forgetAgent`）：问过没有、此刻挂着哪一问、这一趟跑到哪、
 *    这一段那一份门。
 *
 * ## 为什么门要记在这一份对象上（而不是 `Session` 上一格字段）
 *
 * 门现在是 `app.pipeline("toolStart")` 那几档上的中间件（`§6.1` 的第一个口）：中间件是安装期定下的
 * **一份**（`§6.2`），手里只有 `ctx.agent.sessionId`；而开与关那一头（`Document.writeBySelf` 的
 * `arm` / `disarm`）手里也只有会话 id。两头靠会话 id 认出对方，于是这一段的状态只能按会话 id 记在一个
 * 两边都看得见的对象上 —— 这一份服务就是那个对象（`gatesOf(app)` 从根上取它，写法照
 * `plugins/guard/Guard.ts` 的 `books`）。
 *
 * 两种情形各摘一项，两处都不是「兜底」：
 * - **执行体没了**（`agent.removed`）：关掉再唤醒、换定义重装造的是新的一颗，上一颗那一份门（臂过、
 *   也可能还挂着两个没人等的承诺）此后没有谁再读它。摘掉它，下一趟交接按新的一段重新 `arm`；
 * - **这一段没了**（`session.removed`）：问过没有（`declined`）、此刻挂着哪一问（`asking`）、这一趟
 *   跑没跑（`running`）都是按会话 id 存的内存格，行没了就得摘（`plugins/handoff/Ask.ts` 的
 *   `forgetHandoffAsk`）。**不跟着「关掉」摘**：关掉再唤醒的是同一段，旧版与 PRD 都写着「答过不交接
 *   就不再问第二次，答案不持久化」（账 4.5），跟着关掉摘的话，一次关闭就把它忘了。
 */
import type { App } from "../../app/App.js";
import { forgetHandoffAsk } from "./Ask.js";
import {
  extWithHandoff,
  handoffCellsOf,
  type ExtBag,
  type HandoffCells,
} from "./cells.js";
import type { HandoffGates, SelfHandoffWatch } from "./Gate.js";
import { HandoffGate } from "./Gate.js";
import { type SessionWireRow, sessionWireRowOf } from "../../modules/session/records.js";

/**
 * 这一份服务要的那几格：会话域（现读一行、写一行）与行扩展格的认领表（写完之后按认领抬到顶格）。
 *
 * 挑这两格而不是整个根（`Pick<App, ...>` 同时是「根上有没有这一格」的判据）：这一颗只做写行与门那
 * 一本账，别的域一概不碰。`forget` 那一侧要的只是「根的身份」（`Ask.ts` 的簿子按根记），所以它收
 * `object` —— 把整个根换成一份 `Pick` 的拷贝会把那本账拆成两本。
 */
export type HandoffDeps = Pick<App, "sessions" | "rows">;

export class Handoff implements HandoffGates {
  /**
   * 按会话 id 记的那一份门（`HandoffGates` 的账）。
   *
   * 只有 `arm` 会造一份新的：没在做交接的那一段没有这一格，中间件那几档遇到 `undefined` 就让行 ——
   * 「没在交接就完全让行」于是有两个地方说得清（这里没有那一份，门自己那几个钩子也第一句就返回）。
   */
  private readonly gates = new Map<string, HandoffGate>();

  constructor(private readonly app: HandoffDeps) {}

  /** 这一段行上那三格（自动交接开关、两条阈值线）：读坏了取出厂值，见 `plugins/handoff/cells.ts` */
  cellsOf(row: ExtBag | undefined): HandoffCells {
    return handoffCellsOf(row);
  }

  /** 把要改的那几格叠到现有的那一袋上（别的模块认领的键不动），交回新的一袋 */
  withCells(ext: Record<string, unknown>, changes: Partial<HandoffCells>): Record<string, unknown> {
    return extWithHandoff(ext, changes);
  }

  /**
   * 自动交接开关：只写那一格，别的格子一个字不动，交回改完之后过线的整行
   * （`session.updateAutoHandoff` 的那一格）。
   *
   * 判据一概不在这里：开关是两态的，`true` 与 `false` 各有各的意思（越线自己交 / 先问一次），
   * 不需要第三条判据。行不在就是 `patch` 抛的那一条 `not-found`，这一层不另造一句。
   *
   * 写完不叫醒、不重装：开关是判线那一刻现读的（`plugins/handoff/Auto.ts` 的 `handoffCellsOf(row)`），
   * 写进行里就够了，下一次越线自然按新的。
   */
  updateAutoHandoff(sessionId: string, autoHandoff: boolean): SessionWireRow {
    const row = this.app.sessions.patch(sessionId, {
      ext: { key: "handoff", changes: { autoHandoff } },
    });
    return sessionWireRowOf(this.app.rows.claims("session"), row);
  }

  /**
   * 进入交接：这一段那一份门臂上（一段一份，第一次用的时候造一份），交出这一趟的两个观察点。
   *
   * 同一实例 + 开关（`plugins/handoff/Gate.ts` 文件头最后一段）：`disarm` 不把这一份从表里摘掉，下一趟交接
   * 接着用同一份 —— 一趟造一份的话，这张表会随趟数长下去。
   */
  arm(sessionId: string, handoffPath: string, cwd: string): SelfHandoffWatch {
    const taken = this.gates.get(sessionId);
    const gate = taken ?? new HandoffGate();
    if (taken === undefined) this.gates.set(sessionId, gate);
    return gate.arm(handoffPath, cwd);
  }

  /** 离开交接：门完全让行，没落定的两个承诺各给一个答案 */
  disarm(sessionId: string): void {
    this.gates.get(sessionId)?.disarm();
  }

  /**
   * 这一段此刻那一份门；没在做交接的那一段没有。
   *
   * 中间件那几档拿它：`undefined` 就是「这一趟与门无关」，让行 —— 不给没有交接的段造一份空门，
   * 否则这张表会按跑过工具的会话数长到整个进程结束。
   */
  gateAt(sessionId: string): HandoffGate | undefined {
    return this.gates.get(sessionId);
  }

  /**
   * 这一段的行没了（`session.removed`）：按会话 id 记的几本账一起摘。
   *
   * 表本身由 `Forms.forget` 收（还等在那里的那一句解出 `undefined`，交接那一条路据此按「没人做决定」
   * 处置，见 `plugins/handoff/Ask.ts` 第 4 条口径）；这里摘的是交接这一侧的三格与门那一份 —— 留着只会一直长大，
   * 而同一段 id 万一再出现，它会带着上一段的答案接着不说话（旧版 `service.ts:633-646` 同一段话）。
   */
  forget(sessionId: string): void {
    forgetHandoffAsk(this.app, sessionId);
    this.gates.delete(sessionId);
  }

  /**
   * 这一段的执行体没了（`agent.removed`）：只摘门那一份。
   *
   * **问过没有那几格不跟着摘**：关掉再唤醒是同一段会话（`declined` 记的是「这一整段答过不交接」，
   * 账 4.5 明写它不持久化、重启之后照样会问一次 —— 而「关掉再打开」不是重启）。
   */
  forgetAgent(sessionId: string): void {
    this.gates.delete(sessionId);
  }

  /**
   * 根上那一格（`app.handoff`）。装不上这一颗就没有它 —— 交接这一趟的三条过程、那几档中间件都是
   * 这一颗登记的，所以走得到这里而取不到只可能是装配错了：报出来，不让行。
   */
  static of(app: object): Handoff {
    const cell = (app as { readonly handoff?: unknown }).handoff;
    if (cell === undefined) {
      throw new Error("根上没有 app.handoff：交接这一模块没挂上，拿不到它那一份服务");
    }
    return cell as Handoff;
  }
}
