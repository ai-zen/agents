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

async function handoffTemplateOf(app: DocumentDeps, sessionId: string): Promise<string> {
  const row: SessionRow | undefined = app.sessions.row(sessionId);
  const cwd = row === undefined ? undefined : app.store.workspaces.get(row.workspaceId)?.cwd;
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
  const workspace = store.workspaces.get(row.workspaceId);
  if (workspace === undefined) {
    throw new HostError(
      "workspace-missing",
      t(
        "无法为会话「{sessionId}」生成交接文档：该会话指向项目「{workspaceId}」，而该项目已不存在",
        { sessionId: row.id, workspaceId: row.workspaceId },
      ),
      { entity: "workspace", workspaceId: row.workspaceId, sessionId: row.id },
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
  readonly sessionId: string;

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
  const row = app.sessions.row(request.sessionId);
  if (row === undefined) {
    throw new HostError(
      "session-missing",
      app.translator.t("无法为会话「{sessionId}」生成交接文档：存储中没有该记录", {
        sessionId: request.sessionId,
      }),
      { entity: "session", sessionId: request.sessionId },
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
  const session = await liveSession(app, request.sessionId);
  const instruction = createHandoffInstruction({
    skillContent: await handoffTemplateOf(app, request.sessionId),
    handoffPath,

    toolsAvailable: false,
  });
  const history = serializeMessages(session.agent.messages);

  const model = session.agent.model;
  if (!(model instanceof EndpointModel)) {
    throw new HostError(
      "model-not-completable",
      app.translator.t(
        "无法为会话「{sessionId}」生成交接摘要：该会话使用的模型（{modelId}）不支持非流式请求",
        { sessionId: request.sessionId, modelId: model.id },
      ),
      { entity: "session", sessionId: request.sessionId },
    );
  }

  const document = await model
    .complete(
      {
        params: session.agent.params,
        messages: [
          {
            id: app.ids.next(),
            createdAt: app.clock.now(),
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
  const session = await liveSession(app, request.sessionId);
  const agent = session.agent;

  if (!agent.tools.some((tool) => tool.name === WRITE_TOOL.name)) {
    throw new HostError(
      "handoff-no-write-tool",
      app.translator.t(
        "该会话无法生成交接文档：会话中没有 {toolName} 工具，无法将文档写入磁盘。未改用其他执行者继续撰写——如需单独生成摘要，请明确指定。",
        { toolName: WRITE_TOOL.name },
      ),
      { entity: "session", sessionId: request.sessionId, reason: "no-write-tool" },
    );
  }

  if (agent.isInboxOutputPaused) {
    throw new HostError(
      "handoff-output-paused",
      app.translator.t(
        "该会话无法生成交接文档：输出开关已关闭，当前不处理新任务，投递的指令只会留在队列中。未改用其他执行者继续撰写。",
      ),
      { entity: "session", sessionId: request.sessionId, reason: "output-paused" },
    );
  }
  throwIfCancelled(request.ticket);

  const instruction = createHandoffInstruction({
    skillContent: await handoffTemplateOf(app, request.sessionId),
    handoffPath,
    toolsAvailable: true,
  });

  // `Document` 只应由 handoff 插件注册的调用路径使用：能走到这里就意味着 app.handoff 已经在了。
  const gates = app.handoff;
  const watch = gates.arm(request.sessionId, handoffPath, agent.cwd);

  const blocked: string[] = [];
  const stopWatchingDenials = agent.on("denied", ({ hook, reason }) => {
    if (hook !== HARD_LINE_HOOK) return;
    blocked.push(reason);
  });

  let kept = false;

  let pushed: { messageId: string } | undefined;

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
      noteDisagreement(app.log, request.sessionId, "written", bytes, handoffPath, app.translator.t);
      throw notWrittenError(handoffPath, minBytes, blocked, app.translator.t);
    }
    if (outcome === "missing" && bytes === undefined) {
      throw notWrittenError(handoffPath, minBytes, blocked, app.translator.t);
    }
    if (outcome === "missing") {
      noteDisagreement(app.log, request.sessionId, "missing", bytes, handoffPath, app.translator.t);
    }

    kept = request.keepTurn === true;
  } finally {
    stopWatchingDenials();

    gates.disarm(request.sessionId);
    if (!kept && pushed !== undefined) agent.rewind(pushed.messageId);
  }
}

async function liveSession(app: DocumentDeps, sessionId: string): Promise<Session> {
  const live = app.sessions.get(sessionId);
  const session =
    live === undefined
      ? undefined
      : await app.sessions.liveIfAssembled(
          sessionId,
          live,
          app.translator.t("它的交接文档无法写入"),
        );
  if (session === undefined) {
    throw new HostError(
      "session-missing",
      app.translator.t("无法为会话「{sessionId}」生成交接文档：该会话未在运行，请先唤醒该会话", {
        sessionId,
      }),
      { entity: "session", sessionId, reason: "no-agent" },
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
  sessionId: string,
  outcome: SelfHandoffOutcome,
  bytes: number | undefined,
  handoffPath: string,
  t: Translator,
): void {
  const disk =
    bytes === undefined ? t("磁盘上没有可用的文档") : t("磁盘上的文档为 {bytes} 字节", { bytes });
  log.warn(
    t("会话「{sessionId}」的交接：闸门报告的是「{outcome}」，但{disk}（{path}）；以磁盘上的为准", {
      sessionId,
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
  try {
    const info = await stat(handoffPath);
    if (info.isFile() && info.size >= minBytes) return info.size;
  } catch {}
  await unlink(handoffPath).catch(() => undefined);
  throw new HandoffNotWrittenError(
    t("未生成可用的交接文档：磁盘上不存在 {handoffPath}，或其大小不足 {minBytes} 字节", {
      handoffPath,
      minBytes,
    }),
  );
}

function throwIfCancelled(ticket: HandoffTicket | undefined): void {
  if (ticket?.cancelled === true) throw new HandoffCancelledError();
}

export async function startDocument(
  app: DocumentDeps,
  input: {
    readonly sessionId: string;
    readonly mode?: HandoffMode;
    readonly kind?: HandoffKind;
    readonly now?: () => Date;
    readonly minHandoffBytes?: number;
  },
): Promise<{ sessionId: string; mode: HandoffMode; kind: HandoffKind }> {
  const kind = kindOf(input);
  const mode = input.mode ?? "self";
  await assertStartable(app, input.sessionId, mode);

  const ticket = app.sessions.beginHandoff(input.sessionId, {
    suppressPersist: kind === "swap",
  });

  await emitHandoff(app, input.sessionId, true);
  const request: DocumentRequest = {
    sessionId: input.sessionId,
    mode,
    kind,
    ticket,
    ...(input.now === undefined ? {} : { now: input.now }),
    ...(input.minHandoffBytes === undefined ? {} : { minHandoffBytes: input.minHandoffBytes }),
  };
  void runDocument(app, request).catch((cause: unknown) => {
    app.log.warn(
      app.translator.t("无法完成会话「{sessionId}」的交接：{why}", {
        sessionId: input.sessionId,
        why: describe(cause),
      }),
    );
  });
  return { sessionId: input.sessionId, mode, kind };
}

async function assertStartable(
  app: DocumentDeps,
  sessionId: string,
  mode: HandoffMode,
): Promise<void> {
  const row = app.sessions.row(sessionId);
  if (row === undefined) {
    throw new HostError(
      "session-missing",
      app.translator.t("无法为会话「{sessionId}」发起交接：存储中没有该记录", { sessionId }),
      {
        entity: "session",
        sessionId,
      },
    );
  }
  const session = await liveSession(app, sessionId);
  if (session.agent.state === "working") {
    throw new HostError(
      "handoff-busy",
      app.translator.t("会话「{sessionId}」当前无法交接：本轮仍在运行，请等待本轮结束", {
        sessionId,
      }),
      { entity: "session", sessionId, reason: "working" },
    );
  }
  if (session.agent.inboxSize > 0) {
    throw new HostError(
      "handoff-busy",
      app.translator.t(
        "会话「{sessionId}」当前无法交接：还有 {count} 条消息在队列中等待处理，请等待其完成",
        { sessionId, count: session.agent.inboxSize },
      ),
      { entity: "session", sessionId, reason: "queued" },
    );
  }

  if (mode === "self" && session.agent.isInboxOutputPaused) {
    throw new HostError(
      "handoff-output-paused",
      app.translator.t("会话「{sessionId}」当前无法交接：输出开关已关闭，请先将其重新开启", {
        sessionId,
      }),
      { entity: "session", sessionId, reason: "output-paused" },
    );
  }
}

async function runDocument(app: DocumentDeps, request: DocumentRequest): Promise<void> {
  const kind = kindOf(request);

  const t = app.translator.at({ workspaceId: app.sessions.row(request.sessionId)?.workspaceId });

  let closedGate = false;

  let interrupted = false;

  let stopWatchingRound: (() => void) | undefined;

  let trace: SwapTrace | undefined;

  let swapped: { readonly archivedSessionId: string; readonly handoffPath: string } | undefined;
  try {
    stopWatchingRound = await closeGateForTrip(app, request, kind, () => {
      closedGate = true;
    });
    const outcome = await runTrip(app, request, kind, {
      onTrace: (made) => {
        trace = made;
      },
      onSwapped: (archivedSessionId, handoffPath) => {
        swapped = { archivedSessionId, handoffPath };
      },
    });
    app.notices.push({
      level: "success",
      code: HANDOFF_DOCUMENT_NOTICE_CODE,
      sessionId: request.sessionId,

      durationMs: null,

      message:
        swapped === undefined
          ? t("交接文档已写入 {path}", { path: outcome.handoffPath })
          : t("交接文档已写入 {path}；记忆已转移，原记忆保留为存档会话 {sessionId}", {
              path: outcome.handoffPath,
              sessionId: swapped.archivedSessionId,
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
          app.translator.t("无法回退会话「{sessionId}」的交接：{why}", {
            sessionId: request.sessionId,
            why: describe(failure),
          }),
        );
      });
    }
    if (cancelled) {
      app.notices.push({
        level: "info",
        code: HANDOFF_CANCELLED_NOTICE_CODE,
        sessionId: request.sessionId,
        durationMs: null,
        message: t("交接已取消：本会话未产出文档"),
      });
      return;
    }

    app.notices.push({
      level: "error",
      code: HANDOFF_FAILED_NOTICE_CODE,
      sessionId: request.sessionId,

      durationMs: null,
      message: t("交接失败：{reason}", { reason: describe(cause) }),
    });
  } finally {
    stopWatchingRound?.();

    if (closedGate && !interrupted) await openOutputGate(app, request.sessionId);
    app.sessions.endHandoff(request.sessionId);

    if (swapped !== undefined) {
      await pushResumeInstruction(
        app,
        request.sessionId,
        swapped.handoffPath,
        swapped.archivedSessionId,
      );
    }
    await emitHandoff(app, request.sessionId, false);
  }
}

interface TripReport {
  readonly onTrace: (trace: SwapTrace) => void;

  readonly onSwapped: (archivedSessionId: string, handoffPath: string) => void;
}

async function pushResumeInstruction(
  app: DocumentDeps,
  sessionId: string,
  handoffPath: string,
  archivedSessionId: string,
): Promise<void> {
  const session = await liveSessionOf(app, sessionId);
  if (session === undefined) return;
  try {
    session.push({
      content: createResumeInstruction(handoffPath, {
        archivedSessionId,
        earlier: earlierArchivesOf(app, archivedSessionId),
      }),
      priority: "high",
      source: { kind: "system", label: HANDOFF_RESUME_SOURCE_LABEL },
    });
  } catch (cause) {
    app.log.warn(
      app.translator.t("无法推送会话「{sessionId}」的继续指令：{why}", {
        sessionId,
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
  const trace = await traceBeforeSwap(app, request.sessionId, plan.handoffPath);
  report.onTrace(trace);

  const outcome = await writeDocument(app, {
    ...request,
    handoffPath: plan.handoffPath,
    keepTurn: true,
  });

  const session = await liveSession(app, request.sessionId);
  const made = commitSwap(app, {
    session,
    handoffPath: outcome.handoffPath,
    ...(request.now === undefined ? {} : { swappedAt: request.now().getTime() }),
  });
  report.onSwapped(made.archivedSessionId, outcome.handoffPath);
  return outcome;
}

async function closeGateForTrip(
  app: DocumentDeps,
  request: DocumentRequest,
  kind: HandoffKind,
  onClosed: () => void,
): Promise<() => void> {
  const session = await liveSessionOf(app, request.sessionId);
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

async function openOutputGate(app: DocumentDeps, sessionId: string): Promise<void> {
  const session = await liveSessionOf(app, sessionId);
  session?.agent.resumeInboxOutput();
}

async function emitHandoff(
  app: DocumentDeps,
  sessionId: string,
  handingOff: boolean,
): Promise<void> {
  const session = await liveSessionOf(app, sessionId);
  session?.emitUpdate({ sessionUpdate: "_handoff", handingOff });
}

async function liveSessionOf(app: DocumentDeps, sessionId: string): Promise<Session | undefined> {
  const live = app.sessions.get(sessionId);
  if (live === undefined) return undefined;
  return live.catch(() => undefined);
}

export function cancelDocument(app: DocumentDeps, sessionId: string): boolean {
  return app.sessions.cancelHandoff(sessionId);
}
