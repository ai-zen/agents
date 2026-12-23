import { AgentNS } from "@ai-zen/agents-core";
import { z } from "zod";

import type { App } from "../../app/App.js";
import type { Translator } from "../../app/translator/index.js";
import { EndpointModel } from "../models/EndpointModel.js";
import { modelById, resolveModel } from "../models/resolveModel.js";
import { describe } from "../../app/document.js";
import { HostError } from "../../app/errors.js";
import type { SessionRow } from "./records.js";
import { blocksOf } from "./updates.js";

export type TitleDeps = Pick<
  App,
  | "sessions"
  | "store"
  | "config"
  | "settings"
  | "definitions"
  | "assets"
  | "clock"
  | "ids"
  | "log"
  | "translator"
  | "fetch"
>;

const EXCERPT_CHARS = 2000;
const NAME_MAX_CHARS = 60;
const NAME_MAX_WORDS = 6;

const QUOTES = /["'`“”‘’「」『』]/g;

const TRAILING = /[。．.，,；;：:！!？?…~～、]+$/;

export const titleOutcomeSchema = z.union([
  z.object({ name: z.string(), nameSource: z.literal("auto") }),
  z.object({ name: z.null(), why: z.enum(["model-gave-nothing", "row-changed"]) }),
]);

export type TitleOutcome = z.infer<typeof titleOutcomeSchema>;

export async function autoTitle(app: TitleDeps, sessionId: string): Promise<void> {
  const t = app.translator.t;
  try {
    const row = app.sessions.row(sessionId);
    if (row === undefined || !due(app, row)) return;
    const outcome = await retitle(app, sessionId);
    if (outcome.name === null) {
      app.log.warn(
        t("无法为会话「{sessionId}」起名：{why}", { sessionId, why: titleWhyOf(outcome.why, t) }),
      );
    }
  } catch (cause) {
    app.log.warn(t("无法为会话「{sessionId}」起名：{why}", { sessionId, why: describe(cause) }));
  }
}

function titleWhyOf(why: "model-gave-nothing" | "row-changed", t: Translator): string {
  if (why === "model-gave-nothing") return t("模型没有给出名称");
  return t("该会话的行记录在起名期间变了");
}

export async function retitle(app: TitleDeps, sessionId: string): Promise<TitleOutcome> {
  const row = app.sessions.row(sessionId);
  if (row === undefined) {
    throw new HostError(
      "session-missing",
      app.translator.t("无法识别会话「{sessionId}」：存储中没有该记录，无法生成名称", {
        sessionId,
      }),
      { entity: "session", sessionId },
    );
  }

  const drafted = cleanName(await draft(app, row));
  if (drafted === undefined) return { name: null, why: "model-gave-nothing" };

  const current = app.sessions.row(sessionId);
  if (current === undefined || current.nameSource !== row.nameSource) {
    return { name: null, why: "row-changed" };
  }
  app.sessions.patch(sessionId, { name: drafted, nameSource: "auto" });
  return { name: drafted, nameSource: "auto" };
}

function due(app: TitleDeps, row: SessionRow): boolean {
  if (!app.settings.scoped({ workspaceId: row.workspaceId }).autoTitle) return false;
  if (row.nameSource !== "default") return false;

  if (row.name !== new Date(row.createdAt).toISOString()) return false;
  let asked = 0;
  for (const message of app.store.sessionMessages.listBySession(row.id)) {
    if (message.role !== "user") continue;
    asked += 1;
    if (asked > 1) return false;
  }
  return asked === 1;
}

async function draft(app: TitleDeps, row: SessionRow): Promise<string> {
  const settings = app.settings.scoped({ workspaceId: row.workspaceId });
  const naming = settings.namingModel;

  const resolved =
    naming === null
      ? resolveModel(app, {
          sessionModelId: row.modelId,
          agentId: row.agentId,
          providerSessionId: row.id,
          settings,
        })
      : modelById(app, naming, app.translator.t("配置中的 namingModel"), null, row.id);
  const model = resolved.model;

  if (!(model instanceof EndpointModel)) {
    throw new HostError(
      "model-not-completable",
      app.translator.t(
        "无法为会话「{sessionId}」生成名称：解析出的模型（{modelId}）不支持非流式请求",
        { sessionId: row.id, modelId: row.modelId ?? app.translator.t("会话未指定 modelId") },
      ),
      { entity: "session", sessionId: row.id },
    );
  }

  return model.complete({
    params: resolved.params,
    messages: [
      {
        id: app.ids.next(),
        createdAt: app.clock.now(),
        role: AgentNS.Role.User,
        content: promptFor(excerptOf(app, row.id)),
      },
    ],
    tools: [],
  });
}

function excerptOf(app: TitleDeps, sessionId: string): string {
  const whole = app.store.sessionMessages
    .listBySession(sessionId)
    .map((message) => readText(message.content))
    .filter((text) => text !== "")
    .join("\n");
  const points = [...whole];
  return points.length <= EXCERPT_CHARS ? whole : points.slice(-EXCERPT_CHARS).join("");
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
  let text = "";
  for (const block of blocksOf(content)) {
    if (block.type === "text") text += block.text;
  }
  return text;
}
