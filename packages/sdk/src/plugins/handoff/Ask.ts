import type { App } from "../../app/App.js";
import type { FormAnswer, FormSchema } from "../form/types.js";
import type { HandoffMode } from "./Document.js";

export type HandoffChoice = HandoffMode | "no" | undefined;

export type AskDeps = Pick<
  App,
  | "forms"
  | "sessions"
  | "notices"
  | "store"
  | "agents"
  | "paths"
  | "log"
  | "clock"
  | "ids"
  | "translator"
  | "handoff"
>;

export interface AskTarget {
  readonly session_id: string;
}

interface AskBook {
  readonly asking: Map<string, Promise<void>>;
  readonly declined: Set<string>;
}

const books = new WeakMap<object, AskBook>();

function bookOf(app: object): AskBook {
  const existing = books.get(app);
  if (existing !== undefined) return existing;
  const book: AskBook = { asking: new Map(), declined: new Set() };
  books.set(app, book);
  return book;
}

export function hasDeclinedHandoff(app: object, session_id: string): boolean {
  return bookOf(app).declined.has(session_id);
}

export function askThenHandoff(app: AskDeps, target: AskTarget): Promise<void> {
  const { session_id } = target;
  const book = bookOf(app);
  if (hasDeclinedHandoff(app, session_id)) return Promise.resolve();

  const asking = book.asking.get(session_id);
  if (asking !== undefined) return asking;

  const trip = askOnce(app, session_id).finally(() => {
    if (book.asking.get(session_id) === trip) book.asking.delete(session_id);
  });
  book.asking.set(session_id, trip);
  return trip;
}

async function askOnce(app: AskDeps, session_id: string): Promise<void> {
  const choice = await ask(app, session_id);
  if (choice === undefined) return;
  if (choice === "no") {
    bookOf(app).declined.add(session_id);
    return;
  }
  const handoff = app.handoff;
  await handoff.startDocument({ session_id, mode: choice, kind: "swap" });
}

function ask(app: AskDeps, session_id: string): Promise<HandoffChoice> {
  const t = app.translator.at({ workspace_id: app.sessions.row(session_id)?.workspace_id });
  return app.forms
    .askAwaitable({
      session_id,
      message: t("请选择交接方式"),
      requestedSchema: handoffModeSchema(app, session_id),
      blocking: false,
      buttons: [],
    })
    .answer.then(choiceOf);
}

export function forgetHandoffAsk(app: object, session_id: string): void {
  const book = bookOf(app);
  book.declined.delete(session_id);
  book.asking.delete(session_id);
}

function handoffModeSchema(app: AskDeps, session_id: string): FormSchema {
  const t = app.translator.at({ workspace_id: app.sessions.row(session_id)?.workspace_id });
  return {
    type: "object",
    properties: {
      mode: {
        type: "string",
        title: t("请选择交接方式"),
        enum: ["self", "summary", "no"],
        enumNames: [
          t("自交接：在当前会话中继续撰写交接文档"),
          t("独立交接：另起一次调用撰写交接文档"),
          t("不交接：保持当前状态"),
        ],
      },
    },
    required: ["mode"],
  };
}

function choiceOf(answer: FormAnswer | undefined): HandoffChoice {
  if (answer === undefined) return undefined;
  if (answer.action !== "accept") return "no";
  return answer.content?.mode as HandoffMode;
}
