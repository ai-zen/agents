import { AgentNS } from "@ai-zen/agents-core";
import { z } from "zod";

import type { App } from "../../app/App.js";
import type { Translator } from "../../app/translator/index.js";
import { EndpointModel } from "../models/EndpointModel.js";
import { modelById, resolveModel } from "../models/resolveModel.js";
import { describe } from "../../app/document.js";
import { HostError } from "../../app/errors.js";
import type { SessionRow } from "./records.js";
import { textOfContent } from "./text.js";

export type TitleDeps = Pick<
  App,
  | "sessions"
  | "store"
  | "models"
  | "settings"
  | "agents"
  | "assets"
  | "clock"
  | "ids"
  | "log"
  | "translator"
  | "fetch"
>;

const TITLE_EXCERPT_CHARS = 2000;
const NAME_MAX_CHARS = 60;
const NAME_MAX_WORDS = 6;

const QUOTES = /["'`“”‘’「」『』]/g;

const TRAILING = /[。．.，,；;：:！!？?…~～、]+$/;

export const titleOutcomeSchema = z.union([
  z.object({ name: z.string(), name_source: z.literal("auto") }),
  z.object({ name: z.null(), why: z.enum(["model-gave-nothing", "row-changed"]) }),
]);

export type TitleOutcome = z.infer<typeof titleOutcomeSchema>;

export async function auto_title(app: TitleDeps, session_id: string): Promise<void> {
  const t = app.translator.t;
  try {
    const row = await app.sessions.row(session_id);
    if (row === undefined || !(await due(app, row))) return;
    const outcome = await retitle(app, session_id);
    if (outcome.name === null) {
      app.log.warn(
        t('Cannot title session "{session_id}": {why}', {
          session_id,
          why: titleWhyOf(outcome.why, t),
        }),
      );
    }
  } catch (cause) {
    app.log.warn(
      t('Cannot title session "{session_id}": {why}', { session_id, why: describe(cause) }),
    );
  }
}

function titleWhyOf(why: "model-gave-nothing" | "row-changed", t: Translator): string {
  if (why === "model-gave-nothing") return t("the model gave no name");
  return t("the session's row changed while it was being titled");
}

export async function retitle(app: TitleDeps, session_id: string): Promise<TitleOutcome> {
  const row = await app.sessions.row(session_id);
  if (row === undefined) {
    throw new HostError(
      "session-missing",
      app.translator.t(
        'Cannot identify session "{session_id}": the store holds no such record, so no name can be generated',
        {
          session_id,
        },
      ),
      { entity: "session", session_id },
    );
  }

  const drafted = cleanName(await draft(app, row));
  if (drafted === undefined) return { name: null, why: "model-gave-nothing" };

  const current = await app.sessions.row(session_id);
  if (current === undefined || current.name_source !== row.name_source) {
    return { name: null, why: "row-changed" };
  }
  await app.sessions.patch(session_id, { name: drafted, name_source: "auto" });
  return { name: drafted, name_source: "auto" };
}

async function due(app: TitleDeps, row: SessionRow): Promise<boolean> {
  await app.settings.forWorkspace(row.workspace_id);
  if (!app.settings.scoped({ workspace_id: row.workspace_id }).auto_title) return false;
  if (row.name_source !== "default") return false;

  if (row.name !== new Date(row.created_at).toISOString()) return false;
  let asked = 0;
  for (const message of await app.store.sessionMessages.listBySession(row.id)) {
    if (message.role !== "user") continue;
    asked += 1;
    if (asked > 1) return false;
  }
  return asked === 1;
}

async function draft(app: TitleDeps, row: SessionRow): Promise<string> {
  await app.settings.forWorkspace(row.workspace_id);
  const settings = app.settings.scoped({ workspace_id: row.workspace_id });
  const naming = settings.naming_model;

  const resolved =
    naming === null
      ? resolveModel(app, {
          session_model_id: row.model_id,
          agent_id: row.agent_id,
          provider_session_id: row.id,
          settings,
        })
      : modelById(app, naming, app.translator.t("naming_model in the configuration"), null, row.id);
  const model = resolved.model;

  if (!(model instanceof EndpointModel)) {
    throw new HostError(
      "model-not-completable",
      app.translator.t(
        'Cannot name session "{session_id}": the resolved model ({model_id}) does not support non-streaming requests',
        {
          session_id: row.id,
          model_id: row.model_id ?? app.translator.t("the session names no model_id"),
        },
      ),
      { entity: "session", session_id: row.id },
    );
  }

  return model.complete({
    params: resolved.params,
    messages: [
      {
        id: app.ids.next(),
        created_at: app.clock.now(),
        role: AgentNS.Role.User,
        content: promptFor(await excerptOf(app, row.id)),
      },
    ],
    tools: [],
  });
}

async function excerptOf(app: TitleDeps, session_id: string): Promise<string> {
  const whole = (await app.store.sessionMessages.listBySession(session_id))
    .map((message) => readText(message.content))
    .filter((text) => text !== "")
    .join("\n");
  const points = [...whole];
  return points.length <= TITLE_EXCERPT_CHARS ? whole : points.slice(-TITLE_EXCERPT_CHARS).join("");
}

function promptFor(excerpt: string): string {
  return [
    "Give this conversation a short title.",
    `Rules: at most ${NAME_MAX_CHARS} characters and at most ${NAME_MAX_WORDS} words, no quotation marks, no punctuation at the end, the same language the user writes in.`,
    "Answer with the title only.",
    "",
    "Conversation:",
    excerpt,
  ].join("\n");
}

function cleanName(answer: string): string | undefined {
  const words = answer
    .replace(/\s+/g, " ")
    .replace(QUOTES, "")
    .split(" ")
    .filter((word) => word !== "")
    .slice(0, NAME_MAX_WORDS)
    .join(" ");
  const bare = tidy(words);
  const name = tidy([...bare].slice(0, NAME_MAX_CHARS).join(""));
  return name === "" ? undefined : name;
}

function tidy(text: string): string {
  let out = text.trim();
  while (TRAILING.test(out)) out = out.replace(TRAILING, "").trim();
  return out;
}

function readText(content: AgentNS.MessageContent | undefined): string {
  return textOfContent(content);
}
