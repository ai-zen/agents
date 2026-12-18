/**
 * 「这一段此刻长什么样」的前两步：现读那一行、等一次活物。第三步（拼视图）在 `records.ts` 的
 * `sessionViewOf` 一处。
 *
 * 为什么要有这一处：读不到行该怎么处置，两边的答案本来就不一样 —— 会话域那两条（`Sessions.viewOf` /
 * `Sessions.historyOf`，也就是 `session.list` / `session.history` 所走的）是 `not-found`，
 * `session.watch` 那条流那一侧是一片 `removed`。
 * 不一样的只有「读不到怎么办」这一句；「读行 → 拿活物」两步两边是同一份写法（活物表里那一格是
 * 还没解开的 promise，等它那一下要走 `liveIfAssembled` 才接得住装配失败）。各写一遍的话，活物那一格
 * 哪天换一种登记方式，改漏的那一处不会红 —— 它只会静默地答「这一段没有活物」。
 *
 * 交回 `undefined` 只说一件事：这一行读不到。**装配没成不是 `undefined`**：那一支是
 * `{ row, session: undefined }` —— 行还在、此刻没有一个在跑的 agent，与「没有这一行」在视图上
 * 是两件事（`alive: false` 的活着那一段 / 那一行根本不在）。
 */
import type { SessionRow } from "./records.js";
import type { Session } from "./Session.js";

/** 一段会话的两份：库里那一行（现读），以及活物表里那一个（装配没成、没唤醒过都是 `undefined`） */
export interface ResolvedSession {
  readonly row: SessionRow;
  readonly session: Session | undefined;
}

/**
 * 读这一段要的那三格：现读一行、按 id 拿活物表里那一格、等它装配完（`Sessions` 自己给得出这三格，
 * 拿着 `app.sessions` 的调用方也是）。
 *
 * 为什么收这三格而不是收一个 `App`：会话域自己（`Sessions.viewOf` / `Sessions.historyOf`）也要走这一处，
 * 而它手里没有根 —— 这三格的主人就是它。
 */
export interface SessionReader {
  row(id: string): SessionRow | undefined;
  get(id: string): Promise<Session> | undefined;
  liveIfAssembled(id: string, live: Promise<Session>, what?: string): Promise<Session | undefined>;
}

/**
 * 现读行、等活物。行读不到就是 `undefined`。
 *
 * 行为什么要现读：叫这一处的几个写口都是同步的，而它说的那一刻到真正用这一份之间隔着一次等活物
 * （`session.watch` 那条流就是拿到 id 之后现读的）；拿旧那一行去拼，拼出来的是它刚刚才改掉的样子。
 */
export async function resolveSession(
  reader: SessionReader,
  sessionId: string,
): Promise<ResolvedSession | undefined> {
  const row = reader.row(sessionId);
  if (row === undefined) return undefined;
  const live = reader.get(sessionId);
  // 装配没成的那一段按「没有活物」走（`liveIfAssembled` 接住那一下，交回 `undefined`）：它此刻
  // 确实没有一个在跑的 agent。不接住的话，一段装不起来的会话会让整张列表跟着失败
  const session = live === undefined ? undefined : await reader.liveIfAssembled(sessionId, live);
  return { row, session };
}
