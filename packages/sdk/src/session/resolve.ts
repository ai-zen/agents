/**
 * 「这一段此刻长什么样」的前两步：现读那一行、等一次活物。第三步（拼视图）在 `records.ts` 的
 * `sessionViewOf` 一处。
 *
 * 为什么要有这一处：读不到行该怎么处置，两个调用方的答案本来就不一样 —— 过程那一侧是 `not-found`
 * （`session.history` 那一句「no such session row」），`session.watch` 那条流那一侧是一片 `removed`。
 * 不一样的只有「读不到怎么办」这一句；「读行 → 拿活物」两步两边是同一份写法（活物表里那一格是
 * 还没解开的 promise，等它那一下要走 `liveIfAssembled` 才接得住装配失败）。各写一遍的话，活物那一格
 * 哪天换一种登记方式，改漏的那一处不会红 —— 它只会静默地答「这一段没有活物」。
 *
 * 交回 `undefined` 只说一件事：这一行读不到。**装配没成不是 `undefined`**：那一支是
 * `{ row, session: undefined }` —— 行还在、此刻没有一个在跑的 agent，与「没有这一行」在视图上
 * 是两件事（`alive: false` 的活着那一段 / 那一行根本不在）。
 */
import type { App } from "../app/App.js";
import type { SessionRow } from "./records.js";
import type { Session } from "./Session.js";

/** 一段会话的两份：库里那一行（现读），以及活物表里那一个（装配没成、没唤醒过都是 `undefined`） */
export interface ResolvedSession {
  readonly row: SessionRow;
  readonly session: Session | undefined;
}

/**
 * 现读行、等活物。行读不到就是 `undefined`。
 *
 * 行为什么要现读：叫这一处的几个写口都是同步的，而它说的那一刻到真正用这一份之间隔着一次等活物
 * （`session.watch` 那条流就是拿到 id 之后现读的）；拿旧那一行去拼，拼出来的是它刚刚才改掉的样子。
 */
export async function resolveSession(
  app: App,
  sessionId: string,
): Promise<ResolvedSession | undefined> {
  const row = app.sessions.row(sessionId);
  if (row === undefined) return undefined;
  const live = app.sessions.get(sessionId);
  // 装配没成的那一段按「没有活物」走（`liveIfAssembled` 接住那一下，交回 `undefined`）：它此刻
  // 确实没有一个在跑的 agent。不接住的话，一段装不起来的会话会让整张列表跟着失败
  const session =
    live === undefined ? undefined : await app.sessions.liveIfAssembled(sessionId, live);
  return { row, session };
}
