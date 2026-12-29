import { mkdir, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { AgentNS } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Log } from "../../app/ports.js";
import type { Translator } from "../../app/translator/index.js";
import { WriteTool } from "../builtin-tools/WriteTool.js";
import { EndpointModel } from "../models/EndpointModel.js";
import { discoverSkills } from "../skills/discover.js";
import { skillDirs } from "../skills/SkillSource.js";
import type { Session } from "../session/Session.js";
import type { HandoffTicket } from "../session/Sessions.js";
import type { SessionRow } from "../session/records.js";
import { describe } from "../../app/document.js";
import { HostError } from "../../app/errors.js";
import type { Store } from "../../store/Store.js";
import { type SelfHandoffOutcome } from "./Gate.js";
import {
  commitSwap,
  createResumeInstruction,
  earlierArchivesOf,
  HANDOFF_RESUME_SOURCE_LABEL,
  rollbackSwap,
  traceBeforeSwap,
  type SwapTrace,
} from "./Swap.js";

export type HandoffMode = "self" | "summary";

export type HandoffKind = "document" | "swap";

const DEFAULT_HANDOFF_KIND: HandoffKind = "swap";

function kindOf(input: { readonly kind?: HandoffKind }): HandoffKind {
  return input.kind ?? DEFAULT_HANDOFF_KIND;
}

export const MIN_HANDOFF_BYTES = 400;

export const HANDOFF_SOURCE_LABEL = "handoff";

export function isHandoffEntry(entry: AgentNS.InboxEntry): boolean {
  if (entry.content === undefined) return false;
  const source = entry.source;
  return source.kind === "system" && source.label === HANDOFF_SOURCE_LABEL;
}

export const HANDOFF_DOCUMENT_NOTICE_CODE = "handoff-document";

export const HANDOFF_FAILED_NOTICE_CODE = "handoff-failed";

export const HANDOFF_CANCELLED_NOTICE_CODE = "handoff-cancelled";

const WRITE_TOOL = new WriteTool();

const HARD_LINE_HOOK = "onInnerLoopStart";

const HANDOFF_SKILL_ID = "handoff";

export const FALLBACK_HANDOFF_TEMPLATE = [
  "# Handoff Document",
  "",
  "Stop work immediately: implement no further features, do not continue unfinished tasks, and do not ask the user questions.",
  "Your only task is: verify the actual current state → write the handoff document to the path given by the handoff parameters.",
  "",
  "## 💬 Conversation Breakpoint",
  "## 🎯 Task Goal",
  "## 📊 Current State",
  "## ✅ Completed",
  "## 📋 Not Completed",
  "## 🧠 Key Decisions",
  "## ⚠️ Constraints and Preferences",
  "## 📁 File Index",
  "## 🔔 First Step for the Next Agent",
  "",
  'For anything you cannot verify, write "⚠️ Unverified"; speculation is forbidden.',
].join("\n");

async function handoffTemplateOf(app: DocumentDeps, session_id: string): Promise<string> {
  const row: SessionRow | undefined = app.sessions.row(session_id);
  const cwd = row === undefined ? undefined : app.store.workspaces.get(row.workspace_id)?.cwd;
  if (cwd === undefined) return FALLBACK_HANDOFF_TEMPLATE;
  const skills = await discoverSkills(skillDirs(cwd, app.paths), app.log, app.translator.t);
  return skills.find((one) => one.id === HANDOFF_SKILL_ID)?.content ?? FALLBACK_HANDOFF_TEMPLATE;
}

export function createHandoffFileName(date: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp =
    `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}` +
    `-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
  return `${stamp}.md`;
}

export function createHandoffInstruction(params: {
  readonly skillContent: string;
  readonly handoffPath: string;

  readonly toolsAvailable: boolean;
}): string {
  const { skillContent, handoffPath, toolsAvailable } = params;
  const tail = toolsAvailable
    ? [
        "Start writing now: use the write tool to put the complete document at the path given above (use the path exactly as given, do not rename it and do not move it to another directory).",
        "After writing, read it back once with the read tool to confirm it is complete, then reply with a single confirmation of no more than 40 words, **do not restate the document content**.",
      ]
    : [
        "Output the complete document body directly: no explanations, do not wrap it in a code block, the caller will persist it to disk itself.",
      ];

  return [
    "You are now to write a task handoff document for this session. The following handoff rules are mandatory.",
    "",
    "---",
    "",
    skillContent.trim(),
    "",
    "---",
    "",
    "## Handoff parameters",
    `- Handoff document absolute path: ${handoffPath}`,
    `- Tools available: ${
      toolsAvailable
        ? "yes (read / exec, etc., use them to verify the actual state)"
        : "no (you cannot inspect the disk, so for any state information always write '⚠️ Unverified', never speculate)"
    }`,
    "",
    ...tail,
  ].join("\n");
}

export function serializeMessages(messages: readonly AgentNS.Message[]): string {
  return messages
    .map((message) => {
      const role = message.role ?? "unknown";
      const content =
        typeof message.content === "string" ? message.content : JSON.stringify(message.content);
      return `[${role}]: ${content}`;
    })
    .join("\n\n");
}

export function handoffDir(store: Store, row: SessionRow, t: Translator): string {
  const workspace = store.workspaces.get(row.workspace_id);
  if (workspace === undefined) {
    throw new HostError(
      "workspace-missing",
      t(
        "无法为会话「{session_id}」生成交接文档：该会话指向项目「{workspace_id}」，而该项目已不存在",
        { session_id: row.id, workspace_id: row.workspace_id },
      ),
      { entity: "workspace", workspace_id: row.workspace_id, session_id: row.id },
    );
  }
  return join(workspace.cwd, ".ai-zen", "handoffs");
}

export class HandoffNotWrittenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HandoffNotWrittenError";
  }
}

export class HandoffGoneError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HandoffGoneError";
  }
}

export class HandoffCancelledError extends Error {
  constructor() {
    super("Handoff cancelled");
    this.name = "HandoffCancelledError";
  }
}

class HandoffInterruptedError extends Error {
  constructor(t: Translator) {
    super(t("本轮被中止"));
    this.name = "HandoffInterruptedError";
  }
}

export type DocumentDeps = Pick<
  App,
  "sessions" | "store" | "notices" | "paths" | "log" | "clock" | "ids" | "translator" | "handoff"
>;

export interface DocumentRequest {
  readonly session_id: string;

  readonly mode: HandoffMode;

  readonly kind?: HandoffKind;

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

export function handoffPlan(
  app: DocumentDeps,
  request: DocumentRequest,
): { handoffPath: string; minBytes: number } {
  const row = app.sessions.row(request.session_id);
  if (row === undefined) {
    throw new HostError(
      "session-missing",
      app.translator.t("无法为会话「{session_id}」生成交接文档：存储中没有该记录", {
        session_id: request.session_id,
      }),
      { entity: "session", session_id: request.session_id },
    );
  }
  const dir = handoffDir(app.store, row, app.translator.t);

  const now = request.now ?? (() => new Date());
  return {
    handoffPath: request.handoffPath ?? join(dir, createHandoffFileName(now())),
    minBytes: request.minHandoffBytes ?? MIN_HANDOFF_BYTES,
  };
}

export async function writeDocument(
  app: DocumentDeps,
  request: DocumentRequest,
): Promise<DocumentOutcome> {
  const { handoffPath, minBytes } = handoffPlan(app, request);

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

  if (agent.isInboxOutputPaused) {
    throw new HostError(
      "handoff-output-paused",
      app.translator.t(
        "该会话无法生成交接文档：输出开关已关闭，当前不处理新任务，投递的指令只会留在队列中。未改用其他执行者继续撰写。",
      ),
      { entity: "session", session_id: request.session_id, reason: "output-paused" },
    );
  }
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
    pushed = session.push({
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
    if (outcome === "written" && bytes === undefined) {
      noteDisagreement(
        app.log,
        request.session_id,
        "written",
        bytes,
        handoffPath,
        app.translator.t,
      );
      throw notWrittenError(handoffPath, minBytes, blocked, app.translator.t);
    }
    if (outcome === "missing" && bytes === undefined) {
      throw notWrittenError(handoffPath, minBytes, blocked, app.translator.t);
    }
    if (outcome === "missing") {
      noteDisagreement(
        app.log,
        request.session_id,
        "missing",
        bytes,
        handoffPath,
        app.translator.t,
      );
    }

    kept = request.keepTurn === true;
  } finally {
    stopWatchingDenials();

    gates.disarm(request.session_id);
    if (!kept && pushed !== undefined) agent.rewind(pushed.message_id);
  }
}

async function liveSession(app: DocumentDeps, session_id: string): Promise<Session> {
  const live = app.sessions.get(session_id);
  const session =
    live === undefined
      ? undefined
      : await app.sessions.liveIfAssembled(
          session_id,
          live,
          app.translator.t("它的交接文档无法写入"),
        );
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

export async function startDocument(
  app: DocumentDeps,
  input: {
    readonly session_id: string;
    readonly mode?: HandoffMode;
    readonly kind?: HandoffKind;
    readonly now?: () => Date;
    readonly minHandoffBytes?: number;
  },
): Promise<{ session_id: string; mode: HandoffMode; kind: HandoffKind }> {
  const kind = kindOf(input);
  const mode = input.mode ?? "self";
  await assertStartable(app, input.session_id, mode);

  const ticket = app.sessions.beginHandoff(input.session_id, {
    suppressPersist: kind === "swap",
  });

  await emitHandoff(app, input.session_id, true);
  const request: DocumentRequest = {
    session_id: input.session_id,
    mode,
    kind,
    ticket,
    ...(input.now === undefined ? {} : { now: input.now }),
    ...(input.minHandoffBytes === undefined ? {} : { minHandoffBytes: input.minHandoffBytes }),
  };
  void runDocument(app, request).catch((cause: unknown) => {
    app.log.warn(
      app.translator.t("无法完成会话「{session_id}」的交接：{why}", {
        session_id: input.session_id,
        why: describe(cause),
      }),
    );
  });
  return { session_id: input.session_id, mode, kind };
}

async function assertStartable(
  app: DocumentDeps,
  session_id: string,
  mode: HandoffMode,
): Promise<void> {
  const row = app.sessions.row(session_id);
  if (row === undefined) {
    throw new HostError(
      "session-missing",
      app.translator.t("无法为会话「{session_id}」发起交接：存储中没有该记录", { session_id }),
      {
        entity: "session",
        session_id,
      },
    );
  }
  const session = await liveSession(app, session_id);
  if (session.agent.state === "working") {
    throw new HostError(
      "handoff-busy",
      app.translator.t("会话「{session_id}」当前无法交接：本轮仍在运行，请等待本轮结束", {
        session_id,
      }),
      { entity: "session", session_id, reason: "working" },
    );
  }
  if (session.agent.inboxSize > 0) {
    throw new HostError(
      "handoff-busy",
      app.translator.t(
        "会话「{session_id}」当前无法交接：还有 {count} 条消息在队列中等待处理，请等待其完成",
        { session_id, count: session.agent.inboxSize },
      ),
      { entity: "session", session_id, reason: "queued" },
    );
  }

  if (mode === "self" && session.agent.isInboxOutputPaused) {
    throw new HostError(
      "handoff-output-paused",
      app.translator.t("会话「{session_id}」当前无法交接：输出开关已关闭，请先将其重新开启", {
        session_id,
      }),
      { entity: "session", session_id, reason: "output-paused" },
    );
  }
}

async function runDocument(app: DocumentDeps, request: DocumentRequest): Promise<void> {
  const kind = kindOf(request);

  const t = app.translator.at({ workspace_id: app.sessions.row(request.session_id)?.workspace_id });

  let closedGate = false;

  let interrupted = false;

  let stopWatchingRound: (() => void) | undefined;

  let trace: SwapTrace | undefined;

  let swapped: { readonly archived_session_id: string; readonly handoffPath: string } | undefined;
  try {
    stopWatchingRound = await closeGateForTrip(app, request, kind, () => {
      closedGate = true;
    });
    const outcome = await runTrip(app, request, kind, {
      onTrace: (made) => {
        trace = made;
      },
      onSwapped: (archived_session_id, handoffPath) => {
        swapped = { archived_session_id, handoffPath };
      },
    });
    app.notices.push({
      level: "success",
      code: HANDOFF_DOCUMENT_NOTICE_CODE,
      session_id: request.session_id,

      duration_ms: null,

      message:
        swapped === undefined
          ? t("交接文档已写入 {path}", { path: outcome.handoffPath })
          : t("交接文档已写入 {path}；记忆已转移，原记忆保留为存档会话 {session_id}", {
              path: outcome.handoffPath,
              session_id: swapped.archived_session_id,
            }),
    });
  } catch (cause) {
    const cancelled = cause instanceof HandoffCancelledError;
    interrupted = cause instanceof HandoffInterruptedError;
    if (kind === "swap" && trace !== undefined && swapped === undefined) {
      await rollbackSwap(app, {
        trace,
        discardDocument: cancelled,
      }).catch((failure: unknown) => {
        app.log.warn(
          app.translator.t("无法回退会话「{session_id}」的交接：{why}", {
            session_id: request.session_id,
            why: describe(failure),
          }),
        );
      });
    }
    if (cancelled) {
      app.notices.push({
        level: "info",
        code: HANDOFF_CANCELLED_NOTICE_CODE,
        session_id: request.session_id,
        duration_ms: null,
        message: t("交接已取消：本会话未产出文档"),
      });
      return;
    }

    app.notices.push({
      level: "error",
      code: HANDOFF_FAILED_NOTICE_CODE,
      session_id: request.session_id,

      duration_ms: null,
      message: t("交接失败：{reason}", { reason: describe(cause) }),
    });
  } finally {
    stopWatchingRound?.();

    if (closedGate && !interrupted) await openOutputGate(app, request.session_id);
    app.sessions.endHandoff(request.session_id);

    if (swapped !== undefined) {
      await pushResumeInstruction(
        app,
        request.session_id,
        swapped.handoffPath,
        swapped.archived_session_id,
      );
    }
    await emitHandoff(app, request.session_id, false);
  }
}

interface TripReport {
  readonly onTrace: (trace: SwapTrace) => void;

  readonly onSwapped: (archived_session_id: string, handoffPath: string) => void;
}

async function pushResumeInstruction(
  app: DocumentDeps,
  session_id: string,
  handoffPath: string,
  archived_session_id: string,
): Promise<void> {
  const session = await liveSessionOf(app, session_id);
  if (session === undefined) return;
  try {
    session.push({
      content: createResumeInstruction(handoffPath, {
        archived_session_id,
        earlier: earlierArchivesOf(app, archived_session_id),
      }),
      priority: "high",
      source: { kind: "system", label: HANDOFF_RESUME_SOURCE_LABEL },
    });
  } catch (cause) {
    app.log.warn(
      app.translator.t("无法推送会话「{session_id}」的继续指令：{why}", {
        session_id,
        why: describe(cause),
      }),
    );
  }
}

async function runTrip(
  app: DocumentDeps,
  request: DocumentRequest,
  kind: HandoffKind,
  report: TripReport,
): Promise<DocumentOutcome> {
  if (kind !== "swap") {
    return writeDocument(app, request);
  }

  const plan = handoffPlan(app, request);
  const trace = await traceBeforeSwap(app, request.session_id, plan.handoffPath);
  report.onTrace(trace);

  const outcome = await writeDocument(app, {
    ...request,
    handoffPath: plan.handoffPath,
    keepTurn: true,
  });

  const session = await liveSession(app, request.session_id);
  const made = commitSwap(app, {
    session,
    handoffPath: outcome.handoffPath,
    ...(request.now === undefined ? {} : { swapped_at: request.now().getTime() }),
  });
  report.onSwapped(made.archived_session_id, outcome.handoffPath);
  return outcome;
}

async function closeGateForTrip(
  app: DocumentDeps,
  request: DocumentRequest,
  kind: HandoffKind,
  onClosed: () => void,
): Promise<() => void> {
  const session = await liveSessionOf(app, request.session_id);
  if (session === undefined) return () => undefined;

  const close = (): void => {
    if (closeOutputGate(session)) onClosed();
  };
  if (request.mode !== "self") {
    if (kind === "swap") close();
    return () => undefined;
  }
  return session.agent.on("outer-loop-start", ({ entries }) => {
    if (!entries.some((entry) => isHandoffEntry(entry))) return;
    close();
  });
}

function closeOutputGate(session: Session): boolean {
  if (session.agent.isInboxOutputPaused) return false;
  session.agent.pauseInboxOutput();
  return session.agent.isInboxOutputPaused;
}

async function openOutputGate(app: DocumentDeps, session_id: string): Promise<void> {
  const session = await liveSessionOf(app, session_id);
  session?.agent.resumeInboxOutput();
}

async function emitHandoff(
  app: DocumentDeps,
  session_id: string,
  handing_off: boolean,
): Promise<void> {
  const session = await liveSessionOf(app, session_id);
  session?.emitUpdate({ sessionUpdate: "_handoff", handing_off });
}

async function liveSessionOf(app: DocumentDeps, session_id: string): Promise<Session | undefined> {
  const live = app.sessions.get(session_id);
  if (live === undefined) return undefined;
  try {
    return await live;
  } catch (cause) {
    app.log.warn(
      app.translator.t("会话「{session_id}」未能组装：{why}", {
        session_id,
        why: describe(cause),
      }),
    );
    return undefined;
  }
}

export function cancelDocument(app: DocumentDeps, session_id: string): boolean {
  return app.sessions.cancelHandoff(session_id);
}
