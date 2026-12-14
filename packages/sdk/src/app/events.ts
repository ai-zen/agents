/** 事件名与事件总线：名字是「已经发生」那件事的标识，总线只做观察。 */
import { describe } from "./document.js";
import { stderrLog, type Log } from "./ports.js";

/** 根上发的那一条事实的名字。分隔符一律 .；名字按语义各用其名 */
export type AppEventName =
  | "agent.created"
  | "agent.removed"
  | "agent.state"
  | "agent.paused"
  | "agent.failed"
  | "agent.subagent.message"
  | "workspace.created"
  | "workspace.refreshed"
  | "workspace.removed"
  | "session.created"
  | "session.changed"
  | "session.removed"
  | "message.created"
  | "message.changed"
  | "message.delta"
  | "message.finished"
  | "message.removed"
  | "inbox.changed"
  | "notice.changed"
  | "notice.cleared"
  | "form.requested"
  | "form.answered"
  | "request.blocked"
  | "config.changed"
  | "definitions.changed";

/** 一条事实：名字加它的载荷。载荷是能用 JSON.stringify 还原的值 */
export type AppEvent = { readonly name: AppEventName } & Readonly<Record<string, unknown>>;

export type EventHandler = (event: AppEvent) => void;

/**
 * 事件总线：只有观察，没有干预。
 * 这里会出什么错：订阅之后先该拿一次快照再收变化，事实不重放 —— 这一趟今天还没人写。
 *
 * 它拿着日志那一格：一个观察者抛错时那一行（{@link emitFact}）要有去处，而“写到哪儿”是根上的决定。
 * 把 `Log` 传进来而不是让 `emitFact` 自己拿一个 —— 那一格是 `AppDeps.log` 那一份，同一件事不两处。
 */
export class Events {
  private readonly handlers = new Map<AppEventName, Set<EventHandler>>();

  constructor(readonly log: Log = stderrLog) {}

  on(name: AppEventName, handler: EventHandler): void {
    const set = this.handlers.get(name);
    if (set === undefined) {
      this.handlers.set(name, new Set([handler]));
      return;
    }
    set.add(handler);
  }

  emit(event: AppEvent): void {
    const set = this.handlers.get(event.name);
    if (set === undefined) return;
    // 本轮 emit 期间新订阅的那个处理器也会被这一轮调到，Set 的遍历看得见刚加进去的成员
    for (const handler of set) handler(event);
  }
}

/**
 * 发一条事实：订阅者抛错只记一行，事实照旧成立。
 *
 * 隔离放在这一处，而不是让二十来个发点各写一遍 `try` / `catch`：那二十处说的是同一句话
 * （{@link Events.emit} 只有一路派发，一个订阅者抛错就一路穿到发点那一层调用栈上），分成二十份
 * 迟早有两份写得不一样。发点因此只写「在哪一刻、哪几格」。
 *
 * 为什么要接住：发点跑在写口与内核派发栈上（`Sessions.create` / `Sessions.patch`、`Session.attach()`
 * 那几条订阅）。会话已经建好了、行已经改了、那一轮已经跑完了，此时把一个订阅者的异常原样抛给调用方，
 * 报出去的是「这一次失败」—— 那是与事实相反的一句话。订阅者是观察者，它出事不该改已发生的事实。
 *
 * 这里会出什么错：在发点里写裸的 `app.events.emit()`。
 */
export function emitFact(events: Events, event: AppEvent): void {
  try {
    events.emit(event);
  } catch (cause) {
    events.log.warn(`A subscriber of "${event.name}" threw: ${describe(cause)}`);
  }
}
