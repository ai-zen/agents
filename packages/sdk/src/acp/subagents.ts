/**
 * `subagent_update` 那一格：这一段会话名下的**子会话**（`lineage` 指着这一段的那些会话行）。
 *
 * 对应物是子会话，不是子代理工具：`plugins/peer-sessions` 的 `create_session` 开出来的是一段真会话
 * （`Sessions.create` 的 `lineage`），有自己的行、自己的 id、自己的项目目录与死活；`plugins/subagents`
 * 那些一次性执行体不进表、没有行，不在这条线上（它们照旧只表现为父会话里那一次 `tool_call_update`）。
 *
 * 认子会话的判据只有一格：行上的 `lineage === 这一段会话的 id`（`SessionView.lineage`）。不按名字猜，
 * 也不从工具结果里读那一串 id。
 *
 * `sessionId` 是子会话自己的行 id —— 我们的行 id 就是 ACP 的 sessionId，不另造映射表。`title` 是那一行的
 * `name`，`cwd` 是它那个项目的目录（`WorkspaceRow.cwd`），`state` 是它此刻那一档：
 * - 活物在：`working` → `running`，`idle` → `idle`，`pending` → `_pending`（与父会话那一片 `state_update`
 *   用的是同一个对应，见 `dialect.ts` 的 `acpStateUpdateOf`）；
 * - 没有活物（没唤醒、被关掉、装配没成）：`unknown` —— 它此刻没在跑，也看不到它在做什么；
 * - 那一行没了（被删）：`state: null`（ACP 给这一档的意思：撤掉当前这份报告，不把它说成 idle 或取消）。
 *
 * 只报「在跑 / 闲着 / 看不到了」这三档：子会话内部的活动这一层看不到（那是它自己那一条流的事），
 * 因此不拿父会话的 `tool_call_update` 去假装它的活动。
 */
import type { SessionView } from "../modules/session/records.js";

/** 报给父会话的一份子会话状态：`state: null` 是撤掉报告 */
export interface AcpSubagentUpdate {
  readonly sessionUpdate: "subagent_update";
  /** 子会话自己的行 id */
  readonly sessionId: string;
  readonly title?: string;
  readonly cwd?: string;
  readonly state: AcpSubagentState | null;
}

/** 这一档状态：ACP 那四档里对得上的三档，加 `_pending`（实现自留那一位，与父会话状态同一口径） */
export type AcpSubagentState =
  | { readonly state: "running" }
  | { readonly state: "idle" }
  | { readonly state: "_pending" }
  | { readonly state: "unknown" };

/**
 * 一段子会话此刻那一份。`cwd` 认不出来（项目行读不到）就不带那一格 —— ACP 的省掉是「保持上次」，编一个
 * 空串出来会把上一次报对的那个目录盖掉。
 */
export function subagentUpdateOf(
  view: SessionView,
  cwd: string | undefined,
): AcpSubagentUpdate {
  return {
    sessionUpdate: "subagent_update",
    sessionId: view.id,
    title: view.name,
    ...(cwd === undefined ? {} : { cwd }),
    state: stateOf(view),
  };
}

/** 那一行没了：撤掉它那份报告（`state: null`）。行上的名字与目录此刻没有可以再说的一份 */
export function subagentGoneOf(childId: string): AcpSubagentUpdate {
  return { sessionUpdate: "subagent_update", sessionId: childId, state: null };
}

/** 视图上那几格折成状态那一档（见文件头那三行） */
function stateOf(view: SessionView): AcpSubagentState {
  if (!view.alive) return { state: "unknown" };
  if (view.state === "working") return { state: "running" };
  if (view.state === "pending") return { state: "_pending" };
  if (view.state === "idle") return { state: "idle" };
  return { state: "unknown" };
}

/**
 * 这一条连接上报过的子会话，按子会话 id：它归哪一段父会话、上一次发出去的那一份。
 *
 * 为什么要记上一次：`lineage` 那一声在行每次变化时都会叫（改名、`updatedAt`、排队条数……），而报给
 * 父会话的只有那几格（id / title / cwd / state）；逐格相同就不发。
 *
 * 为什么还要记「归谁」：一行被删掉时那一格 `lineage` 跟着没了，它是不是某一段的子会话只剩这一笔账
 * 说得出来（`parentOf`）。
 *
 * 一段父会话的流收场就忘（`forgetParent`）：那一段挂回来时从头报一遍，不留着上一次那一份把它挡掉。
 */
export class SubagentStates {
  private readonly sent = new Map<string, { readonly parent: string; readonly line: string }>();

  /** 这一片要不要发：与上一次给这一段发出去的逐格相同就不发；要发就记下这一份 */
  advance(parentId: string, update: AcpSubagentUpdate): boolean {
    const line = JSON.stringify(update);
    const last = this.sent.get(update.sessionId);
    if (last !== undefined && last.parent === parentId && last.line === line) return false;
    this.sent.set(update.sessionId, { parent: parentId, line });
    return true;
  }

  /** 这一段子会话归哪一段父会话（`advance` 记下的那一笔）；没报过就是 `undefined` */
  parentOf(childId: string): string | undefined {
    return this.sent.get(childId)?.parent;
  }

  /** 这一个子会话的报告撤掉了（行删了）：它那一笔账清掉 */
  forgetChild(childId: string): void {
    this.sent.delete(childId);
  }

  /** 这一段父会话的流收场了（退订、流断了、会话没了）：它名下那几笔账一起清掉 */
  forgetParent(parentId: string): void {
    for (const [childId, one] of [...this.sent]) {
      if (one.parent === parentId) this.sent.delete(childId);
    }
  }

  clear(): void {
    this.sent.clear();
  }
}
