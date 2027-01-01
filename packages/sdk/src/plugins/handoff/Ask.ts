import type { App } from "../../app/App.js";
import type { FormAnswer, FormSchema } from "../form/types.js";
import type { HandoffMode } from "./Document.js";

export type HandoffChoice = HandoffMode | "no" | undefined;

export type AskTarget = {
  readonly session_id: string;
  readonly workspace_id?: string;
};

export type HandoffAskDeps = Pick<App, "forms" | "translator" | "handoff">;

export class HandoffAsk {
  private readonly asking = new Map<string, Promise<void>>();

  private readonly declined = new Set<string>();

  constructor(private readonly app: HandoffAskDeps) {}

  hasDeclined(session_id: string): boolean {
    return this.declined.has(session_id);
  }

  askThenHandoff(target: AskTarget): Promise<void> {
    const { session_id } = target;
    if (this.declined.has(session_id)) return Promise.resolve();

    const asking = this.asking.get(session_id);
    if (asking !== undefined) return asking;

    const trip = this.askOnce(target).finally(() => {
      if (this.asking.get(session_id) === trip) this.asking.delete(session_id);
    });
    this.asking.set(session_id, trip);
    return trip;
  }

  forget(session_id: string): void {
    this.declined.delete(session_id);
    this.asking.delete(session_id);
  }

  private async askOnce(target: AskTarget): Promise<void> {
    const { session_id } = target;
    const choice = await this.ask(target);
    if (choice === undefined) return;
    if (choice === "no") {
      this.declined.add(session_id);
      return;
    }
    const handoff = this.app.handoff;
    await handoff.startDocument({ session_id, mode: choice });
  }

  private ask(target: AskTarget): Promise<HandoffChoice> {
    const t = this.app.translator.at({ workspace_id: target.workspace_id });
    const asked = this.app.forms.askAwaitable({
      session_id: target.session_id,
      message: t("Choose a handoff method"),
      requestedSchema: handoffModeSchema(this.app, target.workspace_id),
      blocking: false,
      buttons: [],
    });
    return asked.answer.then(choiceOf);
  }
}

function handoffModeSchema(app: HandoffAskDeps, workspace_id: string | undefined): FormSchema {
  const t = app.translator.at({ workspace_id });
  return {
    type: "object",
    properties: {
      mode: {
        type: "string",
        title: t("Choose a handoff method"),
        enum: ["self", "summary", "no"],
        enumNames: [
          t("Self handoff: continue writing the handoff document in this session"),
          t("Separate handoff: write the handoff document in a separate call"),
          t("No handoff: keep the session as it is"),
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
