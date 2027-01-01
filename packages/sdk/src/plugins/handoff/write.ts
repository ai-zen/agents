import { mkdir, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { AgentNS } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Log } from "../../app/ports.js";
import type { Translator } from "../../app/translator/index.js";
import { WriteTool } from "../builtin-tools/WriteTool.js";
import { EndpointModel } from "../models/EndpointModel.js";
import type { Session } from "../session/Session.js";
import type { HandoffTicket } from "../session/Sessions.js";
import { HostError } from "../../app/errors.js";
import { type SelfHandoffOutcome } from "./Gate.js";
import {
  createHandoffInstruction,
  createHandoffFileName,
  handoffDir,
  handoffTemplateOf,
  HANDOFF_SOURCE_LABEL,
  HandoffCancelledError,
  HandoffGoneError,
  HandoffInterruptedError,
  HandoffNotWrittenError,
  MIN_HANDOFF_BYTES,
  serializeMessages,
  type HandoffMode,
} from "./text.js";

const WRITE_TOOL = new WriteTool();

const HARD_LINE_HOOK = "onInnerLoopStart";

export type DocumentDeps = Pick<
  App,
  "sessions" | "store" | "notices" | "paths" | "log" | "clock" | "ids" | "translator" | "handoff"
>;

export interface DocumentRequest {
  readonly session_id: string;

  readonly mode: HandoffMode;

  readonly ticket?: HandoffTicket;

  readonly now?: () => Date;

  readonly minHandoffBytes?: number;

  readonly handoffPath?: string;

  readonly keepTurn?: boolean;
}

export interface DocumentOutcome {
  readonly handoffPath: string;
  readonly mode: HandoffMode;

  readonly bytes: number;
}

export async function handoffPlan(
  app: DocumentDeps,
  request: DocumentRequest,
): Promise<{ handoffPath: string; minBytes: number }> {
  const row = await app.sessions.row(request.session_id);
  if (row === undefined) {
    throw new HostError(
      "session-missing",
      app.translator.t("无法为会话「{session_id}」生成交接文档：存储中没有该记录", {
        session_id: request.session_id,
      }),
      { entity: "session", session_id: request.session_id },
    );
  }
  const dir = await handoffDir(app.store, row, app.translator.t);

  const now = request.now ?? (() => new Date());
  return {
    handoffPath: request.handoffPath ?? join(dir, createHandoffFileName(now())),
    minBytes: request.minHandoffBytes ?? MIN_HANDOFF_BYTES,
  };
}

export async function writeDocument(
  app: DocumentDeps,
  request: DocumentRequest,
  plan?: { readonly handoffPath: string; readonly minBytes: number },
): Promise<DocumentOutcome> {
  const { handoffPath, minBytes } = plan ?? (await handoffPlan(app, request));

  if (request.mode === "self") {
    await writeBySelf(app, request, handoffPath, minBytes);
  } else {
    const document = await summarize(app, request, handoffPath);
    throwIfCancelled(request.ticket);
    await persist(handoffPath, document, minBytes, app.translator.t);
  }

  const bytes = await writtenBytes(handoffPath, minBytes, app.translator.t);

  throwIfCancelled(request.ticket);
  return { handoffPath, mode: request.mode, bytes };
}

async function summarize(
  app: DocumentDeps,
  request: DocumentRequest,
  handoffPath: string,
): Promise<string> {
  const session = await liveSession(app, request.session_id);
  const instruction = createHandoffInstruction({
    skillContent: await handoffTemplateOf(app, request.session_id),
    handoffPath,

    toolsAvailable: false,
  });
  const history = serializeMessages(session.agent.messages);

  const model = session.agent.model;
  if (!(model instanceof EndpointModel)) {
    throw new HostError(
      "model-not-completable",
      app.translator.t(
        "无法为会话「{session_id}」生成交接摘要：该会话使用的模型（{model_id}）不支持非流式请求",
        { session_id: request.session_id, model_id: model.id },
      ),
      { entity: "session", session_id: request.session_id },
    );
  }

  const document = await model
    .complete(
      {
        params: session.agent.params,
        messages: [
          {
            id: app.ids.next(),
            created_at: app.clock.now(),
            role: AgentNS.Role.User,
            content: `${instruction}\n\n---\n\n## Session history\n\n${history}`,
          },
        ],
        tools: [],
      },
      request.ticket?.signal,
    )
    .catch((cause: unknown) => {
      throwIfCancelled(request.ticket);
      throw cause;
    });
  throwIfCancelled(request.ticket);
  if (document.trim() === "") {
    throw new HandoffNotWrittenError(
      app.translator.t(
        "未生成可用的交接文档：该次调用没有返回任何正文（未向 {handoffPath} 写入内容）",
        { handoffPath },
      ),
    );
  }
  return document;
}

async function writeBySelf(
  app: DocumentDeps,
  request: DocumentRequest,
  handoffPath: string,
  minBytes: number,
): Promise<void> {
  const session = await liveSession(app, request.session_id);
  const agent = session.agent;

  if (!agent.tools.some((tool) => tool.name === WRITE_TOOL.name)) {
    throw new HostError(
      "handoff-no-write-tool",
      app.translator.t(
        "该会话无法生成交接文档：会话中没有 {toolName} 工具，无法将文档写入磁盘。未改用其他执行者继续撰写——如需单独生成摘要，请明确指定。",
        { toolName: WRITE_TOOL.name },
      ),
      { entity: "session", session_id: request.session_id, reason: "no-write-tool" },
    );
  }

  // 交接是用户明确要求继续的那一步：输出闸关着就先翻开，让交接轮次跑得起来
  agent.resumeInboxOutput();
  throwIfCancelled(request.ticket);

  const instruction = createHandoffInstruction({
    skillContent: await handoffTemplateOf(app, request.session_id),
    handoffPath,
    toolsAvailable: true,
  });

  // `Document` 只应由 handoff 插件注册的调用路径使用：能走到这里就意味着 app.handoff 已经在了。
  const gates = app.handoff;
  const watch = gates.arm(request.session_id, handoffPath, agent.cwd);

  const blocked: string[] = [];
  const stopWatchingDenials = agent.on("denied", ({ hook, reason }) => {
    if (hook !== HARD_LINE_HOOK) return;
    blocked.push(reason);
  });

  let kept = false;

  let pushed: { message_id: string } | undefined;

  try {
    pushed = await session.push({
      content: instruction,
      priority: "low",
      source: { kind: "system", label: HANDOFF_SOURCE_LABEL },
    });

    const outcome = await raceSignal<SelfHandoffOutcome | "cancelled">(
      watch.outcome,
      request.ticket?.signal,
      "cancelled",
    );

    if (outcome === "cancelled") throw new HandoffCancelledError();
    if (outcome === "interrupted") throw new HandoffInterruptedError(app.translator.t);

    if (outcome === "gone") {
      throw new HandoffGoneError(
        app.translator.t(
          "该会话已不存在：在交接轮次中被关闭或强制终止，无法继续写入该文档（{handoffPath} 中没有产出）",
          { handoffPath },
        ),
      );
    }

    if (outcome === "written") await raceSignal(watch.over, request.ticket?.signal, undefined);
    throwIfCancelled(request.ticket);

    const bytes = await writtenBytes(handoffPath, minBytes, app.translator.t).catch(
      () => undefined,
    );
    settleOutcome(outcome, bytes, {
      handoffPath,
      minBytes,
      session_id: request.session_id,
      blocked,
      log: app.log,
      t: app.translator.t,
    });

    kept = request.keepTurn === true;
  } finally {
    stopWatchingDenials();

    gates.disarm(request.session_id);
    if (!kept && pushed !== undefined) agent.rewind(pushed.message_id);
  }
}

function settleOutcome(
  outcome: SelfHandoffOutcome,
  bytes: number | undefined,
  input: {
    readonly handoffPath: string;
    readonly minBytes: number;
    readonly session_id: string;
    readonly blocked: readonly string[];
    readonly log: Log;
    readonly t: Translator;
  },
): void {
  if (outcome === "written" && bytes === undefined) {
    noteDisagreement(input.log, input.session_id, "written", bytes, input.handoffPath, input.t);
    throw notWrittenError(input.handoffPath, input.minBytes, input.blocked, input.t);
  }
  if (outcome === "missing" && bytes === undefined) {
    throw notWrittenError(input.handoffPath, input.minBytes, input.blocked, input.t);
  }
  if (outcome === "missing") {
    noteDisagreement(input.log, input.session_id, "missing", bytes, input.handoffPath, input.t);
  }
}

export async function liveSession(app: DocumentDeps, session_id: string): Promise<Session> {
  const session = await app.sessions.liveOf(session_id, app.translator.t("它的交接文档无法写入"));
  if (session === undefined) {
    throw new HostError(
      "session-missing",
      app.translator.t("无法为会话「{session_id}」生成交接文档：该会话未在运行，请先唤醒该会话", {
        session_id,
      }),
      { entity: "session", session_id, reason: "no-agent" },
    );
  }
  return session;
}

function raceSignal<T>(fact: Promise<T>, signal: AbortSignal | undefined, onAbort: T): Promise<T> {
  if (signal === undefined) return fact;
  if (signal.aborted) return Promise.resolve(onAbort);
  return new Promise<T>((resolve) => {
    const onSignal = () => resolve(onAbort);
    signal.addEventListener("abort", onSignal, { once: true });
    void fact.then((value) => {
      signal.removeEventListener("abort", onSignal);
      resolve(value);
    });
  });
}

function notWrittenError(
  handoffPath: string,
  minBytes: number,
  blocked: readonly string[],
  t: Translator,
): HandoffNotWrittenError {
  const blockedReason = blocked[0];
  if (blockedReason !== undefined) {
    return new HandoffNotWrittenError(
      t("未生成可用的交接文档：本轮请求被防护线拦截，模型无法输出任何内容——{reason}", {
        reason: blockedReason,
      }),
    );
  }
  return new HandoffNotWrittenError(
    t(
      "未生成可用的交接文档：本轮未将文档写入 {handoffPath}（模型未调用 write，或写入内容不足 {minBytes} 字节）",
      { handoffPath, minBytes },
    ),
  );
}

function noteDisagreement(
  log: Log,
  session_id: string,
  outcome: SelfHandoffOutcome,
  bytes: number | undefined,
  handoffPath: string,
  t: Translator,
): void {
  const disk =
    bytes === undefined ? t("磁盘上没有可用的文档") : t("磁盘上的文档为 {bytes} 字节", { bytes });
  log.warn(
    t("会话「{session_id}」的交接：闸门报告的是「{outcome}」，但{disk}（{path}）；以磁盘上的为准", {
      session_id,
      outcome,
      disk,
      path: handoffPath,
    }),
  );
}

async function persist(
  handoffPath: string,
  document: string,
  minBytes: number,
  t: Translator,
): Promise<void> {
  const bytes = Buffer.byteLength(document, "utf-8");
  if (bytes < minBytes) {
    throw new HandoffNotWrittenError(
      t(
        "未生成可用的交接文档：模型仅输出 {bytes} 字节，不足 {minBytes} 字节（未向 {handoffPath} 写入任何内容）",
        { bytes, minBytes, handoffPath },
      ),
    );
  }
  await mkdir(dirname(handoffPath), { recursive: true });
  await writeFile(handoffPath, document, "utf-8");
}

async function writtenBytes(handoffPath: string, minBytes: number, t: Translator): Promise<number> {
  let info: Awaited<ReturnType<typeof stat>> | undefined;
  try {
    info = await stat(handoffPath);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") throw cause;
  }
  if (info !== undefined && info.isFile() && Number(info.size) >= minBytes)
    return Number(info.size);
  await unlink(handoffPath).catch(() => undefined);
  throw new HandoffNotWrittenError(
    t("未生成可用的交接文档：磁盘上不存在 {handoffPath}，或其大小不足 {minBytes} 字节", {
      handoffPath,
      minBytes,
    }),
  );
}

function throwIfCancelled(ticket: HandoffTicket | undefined): void {
  if (ticket?.signal.aborted === true) throw new HandoffCancelledError();
}
