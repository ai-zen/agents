import { describe } from "./document.js";
import { stderrLog, type Log } from "./ports.js";
import type { RecordUndo } from "./scope.js";
import { passThrough, type Translator } from "./translator/index.js";

export type AppEventName =
  | "session.agentCreated"
  | "session.agentRemoved"
  | "session.agentState"
  | "session.agentPaused"
  | "session.agentFailed"
  | "workspace.created"
  | "workspace.refreshed"
  | "workspace.removed"
  | "session.created"
  | "session.changed"
  | "session.removed"
  | "session.messageCreated"
  | "session.messageChanged"
  | "session.messageDelta"
  | "session.messageRemoved"
  | "session.inboxChanged"
  | "notice.changed"
  | "notice.cleared"
  | "schedule.changed"
  | "form.requested"
  | "form.answered"
  | "session.requestBlocked"
  | "agents.changed";

export type AppEvent = { readonly name: AppEventName } & Readonly<Record<string, unknown>>;

export type EventHandler = (event: AppEvent) => void;

export class Events {
  private readonly handlers = new Map<AppEventName, Set<EventHandler>>();

  constructor(
    readonly log: Log = stderrLog,
    private readonly record?: RecordUndo,
    readonly t: Translator = passThrough,
  ) {}

  on(name: AppEventName, handler: EventHandler): void {
    let set = this.handlers.get(name);
    if (set === undefined) {
      set = new Set([handler]);
      this.handlers.set(name, set);
    } else {
      set.add(handler);
    }

    const inSet = set;
    this.record?.(() => {
      inSet.delete(handler);
      if (inSet.size === 0) this.handlers.delete(name);
    });
  }

  emit(event: AppEvent): void {
    const set = this.handlers.get(event.name);
    if (set === undefined) return;

    for (const handler of set) handler(event);
  }
}

export function emitFact(events: Events, event: AppEvent): void {
  try {
    events.emit(event);
  } catch (cause) {
    events.log.warn(
      events.t('A subscriber of "{name}" threw: {why}', { name: event.name, why: describe(cause) }),
    );
  }
}
