/**
 * 一段会话的名字：第一段回答答完之后，宿主自己给它起一个短名字，换掉建行那一刻那个时刻串。
 *
 * 两条入口，同一段取数与清洗：活物那一拍「一轮结束」自己试一次（`autoTitle`），用户点名
 * 「重新读一遍再起一个」走 `retitle`。起名是一趟一次性调用，用行上那台模型；它不碰会话的队列与
 * 历史，也不在历史里留下任何一条消息。
 *
 * 这里会出什么错：起名失败被当成那一轮的失败 —— 用户看到一条本该正常的回话变成一次错误，
 * 而真正的原因（模型答了一句不能当名字的东西）谁也查不到。
 */
import { Agent, Message } from "@ai-zen/agents-core";
import type { AgentNS } from "@ai-zen/agents-core";
import { z } from "zod";

import type { App } from "../app/App.js";
import { resolveModel } from "../models/resolveModel.js";
import { describe } from "../shared/document.js";
import { HostError } from "../shared/hostError.js";
import type { SessionRow } from "./records.js";

export type TitleDeps = Pick<App, "sessions" | "store" | "config" | "definitions" | "assets">;

/** 交给模型的是最近这么多个字符的正文 */
const EXCERPT_CHARS = 2000;
const NAME_MAX_CHARS = 60;
const NAME_MAX_WORDS = 6;
/** 引号一个都不留：名字摆在列表的一行里，外面再套一层引号只是噪声 */
const QUOTES = /["'`“”‘’「」『』]/g;
/** 句末标点：切完字之后末尾常常又落一个 */
const TRAILING = /[。．.，,；;：:！!？?…~～、]+$/;

/**
 * 一条起名的回执：起了就交回名字与它的来源，没起成就交回 `null` 与原因。
 * 客户端靠这一格分岔：起了就换上去，没起成就说一句「模型没给出可用的名字」。
 * 这里会出什么错：两种结果合成一个空串，客户端只能猜是「名字是空的」还是「这一次没跑」。
 */
export const titleOutcomeSchema = z.union([
  z.object({ name: z.string(), nameSource: z.literal("auto") }),
  z.object({ name: z.null(), why: z.enum(["model-gave-nothing", "row-changed"]) }),
]);

export type TitleOutcome = z.infer<typeof titleOutcomeSchema>;

/**
 * 一轮正常收工时由活物叫一次。三条都成立才动：名字还没被谁改过（`nameSource` 是 `default`）、
 * 当前名字还是建行那一刻的时刻串、这段会话里用户恰好说过一句。
 * 它在后台跑，失败只记一句：起名慢一点、错一次，都不该让那一轮回话跟着变。
 * 这里会出什么错：把判据放宽到「名字还不是用户起的」，用户说了第二句之后名字还会再变一次。
 */
export async function autoTitle(app: TitleDeps, sessionId: string): Promise<void> {
  try {
    const row = app.sessions.row(sessionId);
    if (row === undefined || !due(app, row)) return;
    const outcome = await retitle(app, sessionId);
    if (outcome.name === null) {
      process.stderr.write(`Cannot title session "${sessionId}": ${outcome.why}\n`);
    }
  } catch (cause) {
    process.stderr.write(`Cannot title session "${sessionId}": ${describe(cause)}\n`);
  }
}

/**
 * 点名重起一次：用户要它重新读一遍这段会话再起一个名字。这一条不看时刻串、也不看用户说过几句。
 * 模型没给出能用的名字时名字原样留着；写回之前按库里现读的那一行再判一次 —— 这一次调用可能跑了几秒，
 * 其间用户可能刚自己改过名字，那之后自动起名不该再碰它。
 * 这里会出什么错：拿开始时读到的 `nameSource` 直接写，用户在这几秒里改的名字被无声覆盖。
 */
export async function retitle(app: TitleDeps, sessionId: string): Promise<TitleOutcome> {
  const row = app.sessions.row(sessionId);
  if (row === undefined) {
    throw new HostError(
      "not-found",
      "session-missing",
      `Cannot retitle session "${sessionId}": no such session row`,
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

/** 该不该自动起名：名字是占位的、还是那个时刻串，且用户本人只说过一句 */
function due(app: TitleDeps, row: SessionRow): boolean {
  if (row.nameSource !== "default") return false;
  // 占位名就是建行那一刻的时刻串；名字已经被人换过的话，这一格对不上，也就不该再动它
  if (row.name !== new Date(row.createdAt).toISOString()) return false;
  let asked = 0;
  for (const message of app.store.messages.listBySession(row.id)) {
    if (message.role !== "user") continue;
    asked += 1;
    if (asked > 1) return false;
  }
  return asked === 1;
}

/**
 * 一趟一次性调用：行上那台模型、最近一段正文、一句指令，交回它说的那句话。
 * 一次性执行体只跑这一条消息，会话的队列、历史、闸位一概不碰。
 */
async function draft(app: TitleDeps, row: SessionRow): Promise<string> {
  const { model } = resolveModel(app, { sessionModelId: row.modelId });
  const agent = new Agent({ model, lifetime: "one-shot" });
  agent.push(
    new Message({
      role: "user",
      content: [{ type: "text", text: promptFor(excerptOf(app, row.id)) }],
    }),
  );
  const history = await agent.runOnce();
  for (let at = history.length - 1; at >= 0; at -= 1) {
    const message = history[at];
    if (message !== undefined && message.role === "assistant") return readText(message.content);
  }
  return "";
}

/**
 * 最近这么多个字符的正文：整段历史交给它，起出来的名字会变成一段摘要。
 * 按码位切，不按 UTF-16 单元切 —— 后者会把一个字符切成两半，名字末字就成了乱码。
 */
function excerptOf(app: TitleDeps, sessionId: string): string {
  const whole = app.store.messages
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

/**
 * 模型那句话变成能当名字的一串：最大 60 个码位、6 个词，不带引号、不带句末标点、首尾不留空白。
 * 先按词截再按字截：反过来做，切在词中间的名字会以半个词收尾。
 * 清洗完是空串就是「模型没给出能用的名字」。
 */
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

/** 首尾空白与句末标点一起去掉：`「标题。」` 这样的回话要落成 `标题` */
function tidy(text: string): string {
  let out = text.trim();
  while (TRAILING.test(out)) out = out.replace(TRAILING, "").trim();
  return out;
}

/** 一条消息的正文：这一笔只认文本块，别的块取不出字来 */
function readText(content: readonly AgentNS.ContentBlock[]): string {
  let text = "";
  for (const block of content) {
    if (block.type === "text") text += block.text;
  }
  return text;
}
