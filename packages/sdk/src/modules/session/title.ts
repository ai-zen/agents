/**
 * 一段会话的名字：第一段回答答完之后，宿主自己给它起一个短名字，换掉建行那一刻那个时刻串。
 *
 * 两条入口，同一段取数与清洗：活物那一拍「一轮结束」自己试一次（`autoTitle`），用户点名
 * 「重新读一遍再起一个」走 `retitle`。起名是一趟一次性调用，用行上那台模型（配置里点名了
 * `namingModel` 就用那一台）；它不碰会话的队列与历史，也不在历史里留下任何一条消息。
 *
 * 自动那一条先看配置里那一格开着没有（`config.autoTitle`，旧版 `auto-name.ts:116`）：关着就一次
 * 请求都不发。用户点名那一条不看它 —— 那一次是用户自己动的手。
 *
 * 这里会出什么错：起名失败被当成那一轮的失败 —— 用户看到一条本该正常的回话变成一次错误，
 * 而真正的原因（模型答了一句不能当名字的东西）谁也查不到。
 */
import { AgentNS } from "@ai-zen/agents-core";
import { z } from "zod";

import type { App } from "../../app/App.js";
import { EndpointModel } from "../models/EndpointModel.js";
import { modelById, resolveModel } from "../models/resolveModel.js";
import { describe } from "../../app/document.js";
import { HostError } from "../../link/hostError.js";
import type { SessionRow } from "./records.js";
import { blocksOf } from "./updates.js";

export type TitleDeps = Pick<
  App,
  "sessions" | "store" | "config" | "settings" | "definitions" | "assets" | "clock" | "ids" | "log" | "fetch"
>;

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
 * 一轮正常收工时由活物叫一次。四条都成立才动：自动起名那一格开着（`config.autoTitle`）、
 * 名字还没被谁改过（`nameSource` 是 `default`）、当前名字还是建行那一刻的时刻串、这段会话里用户
 * 恰好说过一句。
 * 它在后台跑，失败只记一句：起名慢一点、错一次，都不该让那一轮回话跟着变。
 * 这里会出什么错：把判据放宽到「名字还不是用户起的」，用户说了第二句之后名字还会再变一次。
 */
export async function autoTitle(app: TitleDeps, sessionId: string): Promise<void> {
  try {
    const row = app.sessions.row(sessionId);
    if (row === undefined || !due(app, row)) return;
    const outcome = await retitle(app, sessionId);
    if (outcome.name === null) {
      app.log.warn(`Cannot title session "${sessionId}": ${outcome.why}`);
    }
  } catch (cause) {
    app.log.warn(`Cannot title session "${sessionId}": ${describe(cause)}`);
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
      `认不出会话「${sessionId}」：库上没有这一行，起不了名`,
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

/**
 * 该不该自动起名：开关开着、名字是占位的、还是那个时刻串，且用户本人只说过一句。
 * 开关按**这一段会话所属那个项目**那一层读（`TRD.md` §18：项目 → 数据根 → 默认）：项目那一份关掉了
 * 自动起名，那一个项目里新开的会话就不自动起名；改完那一格之后下一条会话就不用再说一遍。
 */
function due(app: TitleDeps, row: SessionRow): boolean {
  // 关掉这一格就不发那次请求
  if (!app.settings.scoped({ workspaceId: row.workspaceId }).autoTitle) return false;
  if (row.nameSource !== "default") return false;
  // 占位名就是建行那一刻的时刻串；名字已经被人换过的话，这一格对不上，也就不该再动它
  if (row.name !== new Date(row.createdAt).toISOString()) return false;
  let asked = 0;
  for (const message of app.store.sessionMessages.listBySession(row.id)) {
    if (message.role !== "user") continue;
    asked += 1;
    if (asked > 1) return false;
  }
  return asked === 1;
}

/**
 * 一趟请求：那一台用来起名的模型、最近一段正文、一句指令，交回它说的那句话。
 *
 * 一次不流式、不带工具的请求（`EndpointModel.complete`；旧版同一个位置的 `completeOnce`，
 * `reference/agents/packages/sdk/src/runtime/completeOnce.ts` 的 `chat.completions.create`）：
 * 会话的队列、历史、闸位一概不碰，也没有「流断在半截算不算数」这种收场要处理。这一趟只要一句话，
 * 答不出名字的代价只是名字不换（`cleanName` 交回 `undefined`）。
 * 这里会出什么错：拿整趟执行体（`Agent.runOnce`）发这一句 —— 它带着队列、轮次与工具集，
 * 起跑下来多出一整份「这一轮算不算数」的账，而这一趟一个字都不落库。
 */
async function draft(app: TitleDeps, row: SessionRow): Promise<string> {
  // 哪一台模型起这个名：配置里点名了就用它（旧版 `auto-name.ts:179` 的 `namingModel ?? defaultModel`），
  // 没点名就按三级解析（行上那台 > 全局默认）。两处都用同一个读口造模型与参数。
  // 这两格都按**这一段会话所属那个项目**那一层合成：项目那一份可以自己点名起名用的模型
  const settings = app.settings.scoped({ workspaceId: row.workspaceId });
  const naming = settings.namingModel;
  // 出网标识带的是被起名的那一段的 id：起名也是这段会话的事，与它的 Agent 用同一串 —— 服务方那一侧
  // 看到的是同一段上下文的附带请求，能命中同一份前缀缓存（旧版 `host/src/modules/session/auto-name.ts:186-198`
  // 给 `createClient` 的就是 `sessionId`）
  const resolved =
    naming === null
      ? resolveModel(app, { sessionModelId: row.modelId, providerSessionId: row.id, settings })
      : modelById(app, naming, "配置里的 namingModel", null, row.id);
  const model = resolved.model;
  // 非流式那一趟只有三个面自己有（`EndpointModel.complete`）。`resolveModel` 造出来的都是那三个面，
  // 宿主也能注入一台；别的 `Model` 实现没有这一趟可走 —— 这一处不退回 `runOnce`（那是另一件事），
  // 而是把「哪一台模型没有这一趟」说清楚
  if (!(model instanceof EndpointModel)) {
    throw new HostError(
      "internal",
      "model-not-completable",
      `给会话「${row.id}」起不了名：它解析出来的那台模型（${row.modelId ?? "行上没有 modelId"}）发不了非流式请求`,
      { entity: "session", sessionId: row.id },
    );
  }
  // 参数照交回来的那一份带上：模型那一行的 `defaultParams` 也在里面（`paramsOf` 那一处合）。不带的话
  // 起名这一趟与旧版答出来的是两回事 —— 旧版 `createClientFromConfig` 直接交 `definition.defaultParams`
  // （`reference/.../runtime/createModel.ts:105`），手动写了 JSON 格式要求的那些模型就靠它。
  // 消息按内核那一份形状造（`id` / `createdAt` / `role` 是 `AgentNS.Message` 必填的三格）：起名这一趟
  // 不进任何一段历史，这个 id 只在这一条请求里存在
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

/**
 * 最近这么多个字符的正文：整段历史交给它，起出来的名字会变成一段摘要。
 * 按码位切，不按 UTF-16 单元切 —— 后者会把一个字符切成两半，名字末字就成了乱码。
 */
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

/** 一条消息的正文：这一笔只认文本块，别的块取不出字来（正文可能是字符串，也可能是段数组） */
function readText(content: AgentNS.MessageContent | undefined): string {
  let text = "";
  for (const block of blocksOf(content)) {
    if (block.type === "text") text += block.text;
  }
  return text;
}
