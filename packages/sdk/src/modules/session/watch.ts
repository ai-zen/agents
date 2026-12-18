/**
 * 整张表的「行变了」那一条流（`session.watch`）：列表页不必再轮询。
 *
 * 为什么要有它：本仓的流一直是「一条会话一条流」（`session/updates.ts`），它服务的是订了某一段的人；
 * 列表页不盯任何一段，它要的是「这一张表上，哪一行新来了、变了、没了」。旧版这件事在一条全局事件
 * 总线上（`session.changed { session }` / `session.removed { sessionId }`，
 * `reference/agents/packages/host/src/modules/events.ts:64-70`），旧客户端拿到它整份替换本地那一行、
 * 把删掉的那条从列表里摘掉（`reference/cli/src/server-client/mirror.ts:143-145`、
 * `reference/cli/src/sessions-registry.ts:92-95`、`:167`）。这一条流就是那两格事实的出口。
 *
 * 一条会话那一条流不跟着改：它自带的 `_session` 那一片服务的是「订了这一段的人」，一段会话一条流
 * 自带它的行。两条流并存是有意的 —— 想盯某一段的人不该被整张表的片淹掉，看整张表的人也不该为每一段
 * 各开一条。
 */
import { z } from "zod";

import type { App } from "../../app/App.js";
import { sessionViewSchema, sessionViewOf, type SessionView } from "./records.js";
import { resolveSession } from "./resolve.js";

/**
 * 这条流上的三片，形状按 `kind` 分。
 *
 * - `snapshot`：订阅那一刻的整份，次序照 `session.list`，**第一片，只发一次**。有了它，客户端不必先
 *   问一次 `session.list` 再来订阅 —— 那一前一后之间发生的变化，两条路谁都看不见（列表是那一刻的，
 *   订阅是从挂上那一刻起的），而「打开列表」与「第一片到了」之间正是用户在看着这张表的那一段。
 * - `changed`：某一行新来了或变了，整行带走（与 `session.list` 那一行逐格同形）。
 * - `removed`：某一行没了，只带 id —— 那一行已经不在，没有哪一份整行可以说。
 *
 * 三片的行都走 `sessionViewOf`（`records.ts`）：`session.list`、`session.gates`、`_session` 那一片与
 * 这里因此是同一个形状，客户端不必为「刚列出来的」「刚变了的」「那一段自己那条流说的」写三份读法。
 *
 * `discriminatedUnion` 而不是一个自带 `session: xxx | null` 的变体：`null` 那一支在客户端读起来是
 * 「每一片都要先判一次空」，而三片说的本来就是三件事（一份表 / 一行 / 一个 id）。
 */
export const sessionWatchFrameSchema = z.discriminatedUnion("kind", [
  /** 订阅那一刻的整份表，次序照 `session.list`（置顶优先，再按最后一次动过的时刻倒序） */
  z.object({ kind: z.literal("snapshot"), sessions: z.array(sessionViewSchema) }),
  /** 某一行新来了或变了：整行（与 `session.list` 那一行逐格同形） */
  z.object({ kind: z.literal("changed"), session: sessionViewSchema }),
  /** 某一行没了：只剩 id —— 那一行已经不在库里，整行没有可以带走的那一份 */
  z.object({ kind: z.literal("removed"), sessionId: z.string() }),
]);

export type SessionWatchFrame = z.infer<typeof sessionWatchFrameSchema>;

/**
 * 一段会话此刻的整份视图；行已经不在了就是 `undefined`（这一片要说的是「它没了」）。
 *
 * 读行与等活物在 `resolve.ts` 的 `resolveSession` 一处 —— 过程那一侧（`session/viewOf`）走的是同一个
 * 口，两边只差「读不到行怎么办」这一句：那里抛 `not-found`，这里交 `undefined`（发片那一侧把它说成
 * `removed`）。
 *
 * 行要现读：这一条流的来料是「哪一段变了」，而它说的那一刻到真正发片之间隔着一次活物装配 —— 那一段
 * 时间里这一行可能又变了，也可能被删了。拿旧那一行发出去，客户端就会收到一份它刚刚才改掉的样子；
 * 读不到行就只有 `removed` 这一种真话。
 *
 * 装配没成（模型解析不出来、工作区打不开）按「没有活物」那一份发（`alive: false`，`sessionViewOf`
 * 在 `session` 是 `undefined` 时给的就是那一份）：它此刻确实没有一个在跑的 agent，而这一段在列表里
 * 本来就是「没在跑」。**不抛、不吞片**：这一条流一条会话一片，一段装配失败不该让它那一片永远发不出
 * 去，也不该把整张表带走。原因不在这一处说 —— 装配的错由叫醒它的那一条（`session.wake` /
 * `session.resume`）交回给调用方，这里是「读一眼」的那一侧（`liveIfAssembled` 不给 `what` 就是这个
 * 口径）。
 *
 * 为什么活物是在**发片之前**算，而不是在行变化那一刻算：叫这一声的几个写口（`Sessions.patch` /
 * `create` / `delete` / `noteRuntime`）是同步的，它们跑在过程调用栈与内核事件派发栈上 —— 在那里
 * await 一次装配，等于把一次改名拖到一次装配之后，而装配失败还会让这一片发不出去。这一条流的形状
 * 本来就是 `async function*`：**yield 之前**算，await 落在这一条只服务它的执行线上，写到行的那一下
 * 一个字节都不等。
 */
async function viewOf(app: App, sessionId: string): Promise<SessionView | undefined> {
  const resolved = await resolveSession(app.sessions, sessionId);
  return resolved === undefined ? undefined : sessionViewOf(app.rows.claims("session"), resolved.row, resolved.session);
}

/**
 * 队列里那一片的来料：整份快照（那些行是拍的那一刻的），或者「这一段变了 / 可能没了」。
 *
 * 变化那一片只带 id、不带行：行到 yield 之前现读（见 {@link viewOf}）。带上一行也只会被现读覆盖 ——
 * 带上它反而给了这一条流两个读数，一个是「行写口那一刻」，一个是「发片那一刻」，而客户端只该看见
 * 后一个。
 */
type Queued = { readonly snapshot: SessionView[] } | { readonly sessionId: string };

/**
 * 一条 `session.watch` 的流：向会话域挂一条听众（`Sessions.watchRows`），把每一次变化折成一片。
 *
 * 订阅本身不起任何执行。来料有两路，说的是同一件事「这张表上有哪一行值得重画」：
 * - 行那三个写口（`Sessions.patch` / `create` / `delete`，`Sessions.announce`）；
 * - 运行态那几处（`Sessions.noteRuntime`）：死活、在干什么、排着几条、两道闸、在不在交接 ——
 *   这六格都不经过行写口，订了某一段的人在 `session.update` 上另有四片（`state_update` / `_inbox` /
 *   `_paused` / `_handoff`），而看着整张表的人没有那几条流，只能靠这一路。
 *
 * **快照带活物，而且排在听众之后拍**（顺序与上一笔相反，理由就在这一条上）：快照里每一行都要等一次
 * 活物（{@link viewOf}），这一条路上于是有 `await`，「快照与挂听众在同一个同步块里」那个保证不再
 * 成立 —— 拍快照的这段时间里发生的变化，挂晚了就一片都收不到。所以先挂听众、再拍快照：那一段时间里
 * 的变化被攒着（`pending`），快照发出去之后紧接着发（`queue` 的第一个元素永远是快照）。
 *
 * 合并：一轮里同一段会话可能连写几次（一次切换会写 `updatedAt` + 名/置顶等），同一段会话的连续变化
 * 合成**一片**再发 —— 中间那几片对列表页没有落脚点，它每收到一片都要重画整行。手法与 `updates.ts`
 * 里 `_inbox` 那一片同一个（`setImmediate` 宏任务）：这一趟里内核与过程调用的同步反应先出去，这一片
 * 跟在它们后面；用微任务会插到它们中间去。同一段会话在同一拍里既「变了」又「删了」，只发 `removed`
 * （现读一行读不到，就只剩这一种真话）。
 *
 * 订阅方断开就摘听众（`finally` 那一段）：这条流没有「收尾片」—— 整张表不会集体消失，收尾只发生在
 * 客户端自己松手那一刻，那一刻它什么都不用知道。
 */
export async function* sessionWatch(app: App): AsyncIterable<SessionWatchFrame> {
  const sessions = app.sessions;
  const queue: Queued[] = [];
  let notify: (() => void) | undefined;
  /** 订阅方已经松手了没有：松手之后那一拍合并就不必再把 id 排进队列 */
  let done = false;

  const wakeUp = (): void => {
    const once = notify;
    notify = undefined;
    once?.();
  };

  /**
   * 这一拍里还没发出去的那几段会话：一个 id 只落一份，于是「连写几次」天然合成一片。
   *
   * 只要 id 不要行：这一片要说的是哪一段，行在发片之前现读（见 {@link viewOf}）—— 于是「既变了又
   * 删了」不必在这里另立一条终局规则，现读那一次自己会答「读不到」。
   */
  const pending = new Set<string>();
  /** 快照那一份已经在队列里放好了没有：在那之前不定时发片（第一片必须是快照） */
  let snapshotQueued = false;
  let flushQueued = false;

  /**
   * 把这一拍攒下的那几段排进队列。
   *
   * 快照还没排进队列时直接让开（`flushQueued` 在进来时已经清掉，后面那一声 `note` 会再排一次）：
   * 那几片必须排在快照后面，而「排在后面」只能靠队列的次序说 —— 插到快照前面，客户端拿到的第一片
   * 就是一段变了，而它连这份表有哪些行都还不知道。
   */
  const flush = (): void => {
    flushQueued = false;
    if (done || !snapshotQueued || pending.size === 0) return;
    const batch = [...pending];
    pending.clear();
    for (const sessionId of batch) queue.push({ sessionId });
    wakeUp();
  };

  const note = (sessionId: string): void => {
    pending.add(sessionId);
    if (flushQueued) return;
    flushQueued = true;
    setImmediate(flush);
  };

  // 听众先挂、快照后拍（见上面「快照带活物，而且排在听众之后拍」那一段）：挂上之后行再怎么变都进
  // `pending`，快照那一段里发生的变化因此一片都不漏
  const off = sessions.watchRows((change) => note(change.sessionId));

  /** 一段会话此刻的那一片：行读不到就是 `removed`，读到了就带上活物那一份发出去 */
  const frameOf = async (sessionId: string): Promise<SessionWatchFrame> => {
    const session = await viewOf(app, sessionId);
    return session === undefined ? { kind: "removed", sessionId } : { kind: "changed", session };
  };

  try {
    // 快照：订阅那一刻的整份表，次序照 `session.list`；每一行都与 `changed` 那一行同一个拼法
    const snapshot: SessionView[] = [];
    for (const row of sessions.list()) {
      const session = await viewOf(app, row.id);
      if (session !== undefined) snapshot.push(session);
    }
    queue.unshift({ snapshot });
    snapshotQueued = true;
    // 拍快照这一段里攒下的那几段：排在快照后面发，而定时器已经排过的那一次由 `flush` 自己接住
    if (pending.size > 0 && !flushQueued) {
      flushQueued = true;
      setImmediate(flush);
    }

    for (;;) {
      const next = queue.shift();
      if (next !== undefined) {
        if ("snapshot" in next) yield { kind: "snapshot", sessions: next.snapshot };
        else yield await frameOf(next.sessionId);
        continue;
      }
      await new Promise<void>((resolve) => {
        notify = resolve;
        // 挂上等待之后再查一次：检查与挂等待之间交出来的那一片，叫醒的人是还不存在的
        if (queue.length > 0) wakeUp();
      });
    }
  } finally {
    done = true;
    off();
  }
}
