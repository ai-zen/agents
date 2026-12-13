/** 事件名与事件总线：名字是「已经发生」那件事的标识，总线只做观察。 */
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
 */
export class Events {
  private readonly handlers = new Map<AppEventName, Set<EventHandler>>();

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
