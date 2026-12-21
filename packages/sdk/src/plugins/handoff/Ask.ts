import type { App } from "../../app/App.js";
import type { FormAnswer, FormSchema } from "../../modules/form/types.js";
import type { HandoffMode } from "./Document.js";

export type HandoffChoice = HandoffMode | "no" | undefined;

export type AskDeps = Pick<
  App,
  | "forms"
  | "sessions"
  | "notices"
  | "store"
  | "definitions"
  | "paths"
  | "log"
  | "clock"
  | "ids"
  | "translator"
  | "handoff"
>;

export interface AskTarget {
  readonly sessionId: string;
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

export function hasDeclinedHandoff(app: object, sessionId: string): boolean {
  return bookOf(app).declined.has(sessionId);
}

export function askThenHandoff(app: AskDeps, target: AskTarget): Promise<void> {
  const { sessionId } = target;
  const book = bookOf(app);
  if (hasDeclinedHandoff(app, sessionId)) return Promise.resolve();

  const asking = book.asking.get(sessionId);
  if (asking !== undefined) return asking;

  const trip = askOnce(app, sessionId).finally(() => {
    if (book.asking.get(sessionId) === trip) book.asking.delete(sessionId);
  });
  book.asking.set(sessionId, trip);
  return trip;
}

async function askOnce(app: AskDeps, sessionId: string): Promise<void> {
  const choice = await ask(app, sessionId);
  if (choice === undefined) return;
  if (choice === "no") {
    bookOf(app).declined.add(sessionId);
    return;
  }
  const handoff = app.handoff;
  if (handoff === undefined) {
    throw new Error("根上没有 app.handoff：交接模块未加载，无法获取其服务");
  }
  await handoff.startDocument({ sessionId, mode: choice, kind: "swap" });
}

function ask(app: AskDeps, sessionId: string): Promise<HandoffChoice> {
  const t = app.translator.at({ workspaceId: app.sessions.row(sessionId)?.workspaceId });
  return app.forms
    .askAwaitable({
      sessionId,
      message: t("请选择交接方式"),
      requestedSchema: handoffModeSchema(app, sessionId),
      blocking: false,
      buttons: [],
    })
    .answer.then(choiceOf);
}

export function forgetHandoffAsk(app: object, sessionId: string): void {
  const book = bookOf(app);
  book.declined.delete(sessionId);
  book.asking.delete(sessionId);
}

function handoffModeSchema(app: AskDeps, sessionId: string): FormSchema {
  const t = app.translator.at({ workspaceId: app.sessions.row(sessionId)?.workspaceId });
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
