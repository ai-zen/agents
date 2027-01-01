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

  readonly minHandoffBytes?: number;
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
      app.translator.t(
        'Cannot write a handoff document for session "{session_id}": the store holds no such record',
        {
          session_id: request.session_id,
        },
      ),
      { entity: "session", session_id: request.session_id },
    );
  }
  const dir = await handoffDir(app.store, row, app.translator.t);

  return {
    handoffPath: join(dir, createHandoffFileName(new Date())),
    minBytes: request.minHandoffBytes ?? MIN_HANDOFF_BYTES,
  };
}

export async function writeDocument(
  app: DocumentDeps,
  request: DocumentRequest,
  plan?: { readonly handoffPath: string; readonly minBytes: number },
  keepTurn = false,
): Promise<DocumentOutcome> {
  const { handoffPath, minBytes } = plan ?? (await handoffPlan(app, request));

  if (request.mode === "self") {
    await writeBySelf(app, request, handoffPath, minBytes, keepTurn);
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
        'Cannot write a handoff summary for session "{session_id}": the model this session uses ({model_id}) does not support non-streaming requests',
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
        "No usable handoff document was produced: the call returned no body at all (nothing was written to {handoffPath})",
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
  keepTurn: boolean,
): Promise<void> {
  const session = await liveSession(app, request.session_id);
  const agent = session.agent;

  if (!agent.tools.some((tool) => tool.name === WRITE_TOOL.name)) {
    throw new HostError(
      "handoff-no-write-tool",
      app.translator.t(
        "This session cannot produce a handoff document: it has no {toolName} tool, so the document cannot be written to disk. No other executor was used to continue writing — name a separate summary explicitly if that is what you want.",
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
          "The session no longer exists: it was closed or forcibly terminated during the handoff round, so the document can no longer be written (nothing was produced at {handoffPath})",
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

    kept = keepTurn;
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
  const session = await app.sessions.liveOf(
    session_id,
    app.translator.t("its handoff document cannot be written"),
  );
  if (session === undefined) {
    throw new HostError(
      "session-missing",
      app.translator.t(
        'Cannot write a handoff document for session "{session_id}": the session is not running, so wake it first',
        {
          session_id,
        },
      ),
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
      t(
        "No usable handoff document was produced: this round's request was blocked by the guard line, so the model could output nothing — {reason}",
        {
          reason: blockedReason,
        },
      ),
    );
  }
  return new HandoffNotWrittenError(
    t(
      "No usable handoff document was produced: this round did not write the document to {handoffPath} (the model never called write, or wrote fewer than {minBytes} bytes)",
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
    bytes === undefined
      ? t("there is no usable document on disk")
      : t("the document on disk is {bytes} bytes", { bytes });
  log.warn(
    t(
      'Handoff of session "{session_id}": the gate reported "{outcome}" but {disk} ({path}); taking the disk as the truth',
      {
        session_id,
        outcome,
        disk,
        path: handoffPath,
      },
    ),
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
        "No usable handoff document was produced: the model output only {bytes} bytes, fewer than the {minBytes} required (nothing was written to {handoffPath})",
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
    t(
      "No usable handoff document was produced: {handoffPath} does not exist on disk, or it is smaller than {minBytes} bytes",
      {
        handoffPath,
        minBytes,
      },
    ),
  );
}

function throwIfCancelled(ticket: HandoffTicket | undefined): void {
  if (ticket?.signal.aborted === true) throw new HandoffCancelledError();
}
