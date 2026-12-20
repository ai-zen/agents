import { mkdir, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { AgentNS } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Log } from "../../app/ports.js";
import { WriteTool } from "../builtin-tools/WriteTool.js";
import { EndpointModel } from "../../modules/models/EndpointModel.js";
import { discoverSkills } from "../skills/discover.js";
import { skillDirs } from "../skills/SkillSource.js";
import type { Session } from "../../modules/session/Session.js";
import type { SessionRow } from "../../modules/session/records.js";
import { describe } from "../../app/document.js";
import { HostError } from "../../link/hostError.js";
import type { Store } from "../../store/Store.js";
import { gatesOf, type SelfHandoffOutcome, type SelfHandoffWatch } from "./Gate.js";
import {
  commitSwap,
  createResumeInstruction,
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

export const HANDOFF_DOCUMENT_NOTICE_CODE = "handoff_document";

export const HANDOFF_FAILED_NOTICE_CODE = "handoff_failed";

export const HANDOFF_CANCELLED_NOTICE_CODE = "handoff_cancelled";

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
  const skills = await discoverSkills(skillDirs(cwd, app.paths), app.log);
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

export function handoffDir(store: Store, row: SessionRow): string {
  const workspace = store.workspaces.get(row.workspaceId);
  if (workspace === undefined) {
    throw new HostError(
      "not-found",
      "workspace-missing",
      `写不了会话「${row.id}」的交接文档：它的行指到项目「${row.workspaceId}」，那个项目已经不在了`,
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

export type DocumentDeps = Pick<App, "sessions" | "store" | "notices" | "paths" | "log" | "clock" | "ids" | "translator">;

export interface DocumentRequest {
  readonly sessionId: string;

  readonly mode: HandoffMode;

  readonly kind?: HandoffKind;

  readonly signal?: AbortSignal;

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
      "not-found",
      "session-missing",
      `写不了会话「${request.sessionId}」的交接文档：库上没有这一行`,
      { entity: "session", sessionId: request.sessionId },
    );
  }
  const dir = handoffDir(app.store, row);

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
    throwIfCancelled(request.signal);
    await persist(handoffPath, document, minBytes);
  }

  const bytes = await writtenBytes(handoffPath, minBytes);

  throwIfCancelled(request.signal);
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
      "internal",
      "model-not-completable",
      `写不出会话「${request.sessionId}」的交接摘要：它跑的这台模型（${model.id}）发不了非流式请求`,
      { entity: "session", sessionId: request.sessionId },
    );
  }

  const document = await model.complete(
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
    request.signal,
  );
  throwIfCancelled(request.signal);
  if (document.trim() === "") {
    throw new HandoffNotWrittenError(
      `没写出可用的文档：那一次调用一条正文都没有回来（${handoffPath} 上什么都没有写）`,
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
      "unsupported",
      "handoff-no-write-tool",
      `这一段写不了交接文档：它手上没有 ${WRITE_TOOL.name} 这把工具，文档没有落到盘上的路子。没有换一个执行者接着写 —— 要的是那份单独的摘要，就明确地要它。`,
      { entity: "session", sessionId: request.sessionId, reason: "no-write-tool" },
    );
  }

  if (agent.isInboxOutputPaused) {
    throw new HostError(
      "busy",
      "handoff-output-paused",
      `这一段写不了交接文档：取走那一道闸关着，它此刻不接新活，投进去的指令只会排在队里。没有换一个执行者接着写。`,
      { entity: "session", sessionId: request.sessionId, reason: "output-paused" },
    );
  }
  throwIfCancelled(request.signal);

  const instruction = createHandoffInstruction({

    skillContent: await handoffTemplateOf(app, request.sessionId),
    handoffPath,
    toolsAvailable: true,
  });

  const gates = gatesOf(app);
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

    const outcome = await raceSignal(watch.outcome, request.signal, "interrupted");

    if (outcome === "interrupted") throw new HandoffCancelledError();

    if (outcome === "gone") {
      throw new HandoffGoneError(
        `这一段已经不在了：交接回合里它被关闭或硬杀了，没有地方再写这份文档（${handoffPath} 上没有产出）`,
      );
    }

    if (outcome === "written") await raceSignal(watch.over, request.signal, undefined);
    throwIfCancelled(request.signal);

    const bytes = await writtenBytes(handoffPath, minBytes).catch(() => undefined);
    if (outcome === "written" && bytes === undefined) {

      noteDisagreement(app.log, request.sessionId, "written", bytes, handoffPath);
      throw notWrittenError(handoffPath, minBytes, blocked);
    }
    if (outcome === "missing" && bytes === undefined) {

      throw notWrittenError(handoffPath, minBytes, blocked);
    }
    if (outcome === "missing") {

      noteDisagreement(app.log, request.sessionId, "missing", bytes, handoffPath);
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
          "its handoff document cannot be written",
        );
  if (session === undefined) {
    throw new HostError(
      "not-found",
      "session-missing",
      `写不了会话「${sessionId}」的交接文档：这一段没有在跑，先叫醒它`,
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
): HandoffNotWrittenError {
  const blockedReason = blocked[0];
  if (blockedReason !== undefined) {
    return new HandoffNotWrittenError(
      `没写出可用的文档：这一回合的请求被硬线挡住了，模型一个字都写不了 —— ${blockedReason}`,
    );
  }
  return new HandoffNotWrittenError(
    `没写出可用的文档：这一回合没有把文档写到 ${handoffPath}（模型没有调用 write，或者写出来的不到 ${minBytes} 字节）`,
  );
}

function noteDisagreement(
  log: Log,
  sessionId: string,
  outcome: SelfHandoffOutcome,
  bytes: number | undefined,
  handoffPath: string,
): void {
  const disk =
    bytes === undefined
      ? "there is no usable document on disk"
      : `the document on disk is ${bytes} bytes`;
  log.warn(
    `Handoff of session "${sessionId}": the gate reported "${outcome}" but ${disk} (${handoffPath}); taking the disk as the truth`,
  );
}

async function persist(handoffPath: string, document: string, minBytes: number): Promise<void> {
  const bytes = Buffer.byteLength(document, "utf-8");
  if (bytes < minBytes) {
    throw new HandoffNotWrittenError(
      `没写出可用的文档：模型只回了 ${bytes} 字节，不到 ${minBytes} 字节（${handoffPath} 上一个字节都没写）`,
    );
  }
  await mkdir(dirname(handoffPath), { recursive: true });
  await writeFile(handoffPath, document, "utf-8");
}

async function writtenBytes(handoffPath: string, minBytes: number): Promise<number> {
  try {
    const info = await stat(handoffPath);
    if (info.isFile() && info.size >= minBytes) return info.size;
  } catch {

  }
  await unlink(handoffPath).catch(() => undefined);
  throw new HandoffNotWrittenError(
    `没写出可用的文档：盘上没有 ${handoffPath}，或者它不到 ${minBytes} 字节`,
  );
}

function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted === true) throw new HandoffCancelledError();
}

export function isCancelled(cause: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted === true) return true;
  if (cause instanceof HandoffCancelledError) return true;
  const name = (cause as { name?: string } | null)?.name;
  return name === "AbortError" || name === "APIUserAbortError";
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

  const signal = app.sessions.beginHandoff(input.sessionId, {
    suppressPersist: kind === "swap",
  });

  await emitHandoff(app, input.sessionId, true);
  const request: DocumentRequest = {
    sessionId: input.sessionId,
    mode,
    kind,
    signal,
    ...(input.now === undefined ? {} : { now: input.now }),
    ...(input.minHandoffBytes === undefined ? {} : { minHandoffBytes: input.minHandoffBytes }),
  };
  void runDocument(app, request).catch((cause: unknown) => {

    app.log.warn(`Cannot finish the handoff of session "${input.sessionId}": ${describe(cause)}`);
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
      "not-found",
      "session-missing",
      `发起不了会话「${sessionId}」的交接：库上没有这一行`,
      { entity: "session", sessionId },
    );
  }
  const session = await liveSession(app, sessionId);
  if (session.agent.state === "working") {
    throw new HostError(
      "busy",
      "handoff-busy",
      `会话「${sessionId}」此刻交接不了：这一轮还在跑，等它答完`,
      { entity: "session", sessionId, reason: "working" },
    );
  }
  if (session.agent.inboxSize > 0) {
    throw new HostError(
      "busy",
      "handoff-busy",
      `会话「${sessionId}」此刻交接不了：还有 ${session.agent.inboxSize} 条消息排着队没跑，等它们跑完`,
      { entity: "session", sessionId, reason: "queued" },
    );
  }

  if (mode === "self" && session.agent.isInboxOutputPaused) {
    throw new HostError(
      "busy",
      "handoff-output-paused",
      `会话「${sessionId}」此刻交接不了：取走那一道闸关着，先把它开回来`,
      { entity: "session", sessionId, reason: "output-paused" },
    );
  }
}

async function runDocument(app: DocumentDeps, request: DocumentRequest): Promise<void> {
  const kind = kindOf(request);

  const t = app.translator.at({ workspaceId: app.sessions.row(request.sessionId)?.workspaceId });

  let closedGate = false;

  let ending: "done" | "cancelled" | "failed" = "failed";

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
          ? t("交接文档已写到 {path}", { path: outcome.handoffPath })
          : t("交接文档已写到 {path}；记忆已换手，旧记忆成为存档会话 {sessionId}", {
              path: outcome.handoffPath,
              sessionId: swapped.archivedSessionId,
            }),
    });

    ending = "done";
  } catch (cause) {

    if (kind === "swap" && trace !== undefined && swapped === undefined) {
      await rollbackSwap(app, {
        trace,
        discardDocument: isCancelled(cause, request.signal),
      }).catch((failure: unknown) => {

        app.log.warn(
          `Cannot roll back the handoff of session "${request.sessionId}": ${describe(failure)}`,
        );
      });
    }
    if (isCancelled(cause, request.signal)) {

      ending = swapped === undefined ? "cancelled" : "done";

      const reason = cancelledReason(cause);
      app.notices.push({
        level: "info",
        code: HANDOFF_CANCELLED_NOTICE_CODE,
        sessionId: request.sessionId,
        durationMs: null,
        message:
          reason === undefined
            ? t("交接已取消：这一段没有产出文档")
            : t("交接已取消：这一段没有产出文档（{reason}）", { reason }),
      });
      return;
    }

    ending = "failed";
    app.notices.push({
      level: "error",
      code: HANDOFF_FAILED_NOTICE_CODE,
      sessionId: request.sessionId,

      durationMs: null,
      message: t("交接失败：{reason}", { reason: describe(cause) }),
    });
  } finally {

    stopWatchingRound?.();

    if (closedGate && ending !== "cancelled") await openOutputGate(app, request.sessionId);
    app.sessions.endHandoff(request.sessionId);

    if (swapped !== undefined) {
      await pushResumeInstruction(app, request.sessionId, swapped.handoffPath);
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
): Promise<void> {
  const session = await liveSessionOf(app, sessionId);
  if (session === undefined) return;
  try {
    session.push({
      content: createResumeInstruction(handoffPath),
      priority: "high",
      source: { kind: "system", label: HANDOFF_RESUME_SOURCE_LABEL },
    });
  } catch (cause) {
    app.log.warn(`Cannot push the resume instruction of session "${sessionId}": ${describe(cause)}`);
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
    ...(request.now === undefined ? {} : { at: request.now().getTime() }),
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

function cancelledReason(cause: unknown): string | undefined {
  const rest = describe(cause);
  return rest === "Handoff cancelled" ? undefined : rest;
}

export function cancelDocument(app: DocumentDeps, sessionId: string): boolean {
  return app.sessions.cancelHandoff(sessionId);
}
