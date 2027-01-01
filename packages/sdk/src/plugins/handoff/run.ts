import { describe } from "../../app/document.js";
import { HostError } from "../../app/errors.js";
import type { Session } from "../session/Session.js";
import {
  commitSwap,
  createResumeInstruction,
  earlierArchivesOf,
  HANDOFF_RESUME_SOURCE_LABEL,
  rollbackSwap,
  traceBeforeSwap,
  type SwapTrace,
} from "./Swap.js";
import {
  isHandoffEntry,
  HandoffCancelledError,
  HANDOFF_CANCELLED_NOTICE_CODE,
  HANDOFF_DOCUMENT_NOTICE_CODE,
  HANDOFF_FAILED_NOTICE_CODE,
  HandoffInterruptedError,
  type HandoffMode,
} from "./text.js";
import {
  handoffPlan,
  liveSession,
  writeDocument,
  type DocumentDeps,
  type DocumentOutcome,
  type DocumentRequest,
} from "./write.js";

export async function startDocument(
  app: DocumentDeps,
  input: {
    readonly session_id: string;
    readonly mode?: HandoffMode;
    readonly minHandoffBytes?: number;
  },
): Promise<{ session_id: string; mode: HandoffMode }> {
  const mode = input.mode ?? "self";
  await assertStartable(app, input.session_id);

  const ticket = app.sessions.beginHandoff(input.session_id);

  await emitHandoff(app, input.session_id, true);
  const request: DocumentRequest = {
    session_id: input.session_id,
    mode,
    ticket,
    ...(input.minHandoffBytes === undefined ? {} : { minHandoffBytes: input.minHandoffBytes }),
  };
  void runDocument(app, request).catch((cause: unknown) => {
    app.log.warn(
      app.translator.t('Cannot finish the handoff of session "{session_id}": {why}', {
        session_id: input.session_id,
        why: describe(cause),
      }),
    );
  });
  return { session_id: input.session_id, mode };
}

async function assertStartable(app: DocumentDeps, session_id: string): Promise<void> {
  const row = await app.sessions.row(session_id);
  if (row === undefined) {
    throw new HostError(
      "session-missing",
      app.translator.t(
        'Cannot start a handoff for session "{session_id}": the store holds no such record',
        { session_id },
      ),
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
      app.translator.t(
        'Session "{session_id}" cannot be handed off now: a round is still running, so wait for it to end',
        {
          session_id,
        },
      ),
      { entity: "session", session_id, reason: "working" },
    );
  }
  if (session.agent.inboxSize > 0) {
    throw new HostError(
      "handoff-busy",
      app.translator.t(
        'Session "{session_id}" cannot be handed off now: {count} messages are still waiting in the queue, so wait for them to finish',
        { session_id, count: session.agent.inboxSize },
      ),
      { entity: "session", session_id, reason: "queued" },
    );
  }
}

async function runDocument(app: DocumentDeps, request: DocumentRequest): Promise<void> {
  const t = app.translator.at({
    workspace_id: (await app.sessions.row(request.session_id))?.workspace_id,
  });

  let closedGate = false;

  let interrupted = false;

  let stopWatchingRound: (() => void) | undefined;

  let trace: SwapTrace | undefined;

  let swapped: { readonly archived_session_id: string; readonly handoffPath: string } | undefined;
  try {
    stopWatchingRound = await closeGateForTrip(app, request, () => {
      closedGate = true;
    });
    const trip = await runTrip(app, request, (made) => {
      trace = made;
    });
    swapped = {
      archived_session_id: trip.archived_session_id,
      handoffPath: trip.outcome.handoffPath,
    };
    await app.notices.push({
      level: "success",
      code: HANDOFF_DOCUMENT_NOTICE_CODE,
      session_id: request.session_id,

      duration_ms: null,

      message: t(
        "The handoff document has been written to {path}; memory was transferred, and the previous memory is kept as the archived session {session_id}",
        {
          path: swapped.handoffPath,
          session_id: swapped.archived_session_id,
        },
      ),
    });
  } catch (cause) {
    const cancelled = cause instanceof HandoffCancelledError;
    interrupted = cause instanceof HandoffInterruptedError;
    if (trace !== undefined && swapped === undefined) {
      await rollbackSwap(app, {
        trace,
        discardDocument: cancelled,
      }).catch((failure: unknown) => {
        app.log.warn(
          app.translator.t('Cannot roll back the handoff of session "{session_id}": {why}', {
            session_id: request.session_id,
            why: describe(failure),
          }),
        );
      });
    }
    if (cancelled) {
      await app.notices.push({
        level: "info",
        code: HANDOFF_CANCELLED_NOTICE_CODE,
        session_id: request.session_id,
        duration_ms: null,
        message: t("Handoff cancelled: this session produced no document"),
      });
      return;
    }

    await app.notices.push({
      level: "error",
      code: HANDOFF_FAILED_NOTICE_CODE,
      session_id: request.session_id,

      duration_ms: null,
      message: t("Handoff failed: {reason}", { reason: describe(cause) }),
    });
  } finally {
    stopWatchingRound?.();

    // 换手过就必须把输出闸翻开：新上下文等着继续指令，哪怕交接前闸是关的
    if (swapped !== undefined || (closedGate && !interrupted))
      await openOutputGate(app, request.session_id);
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

async function pushResumeInstruction(
  app: DocumentDeps,
  session_id: string,
  handoffPath: string,
  archived_session_id: string,
): Promise<void> {
  const session = await app.sessions.liveOrUndefined(session_id);
  if (session === undefined) return;
  try {
    await session.push({
      content: createResumeInstruction(handoffPath, {
        archived_session_id,
        earlier: await earlierArchivesOf(app, archived_session_id),
      }),
      priority: "high",
      source: { kind: "system", label: HANDOFF_RESUME_SOURCE_LABEL },
    });
  } catch (cause) {
    app.log.warn(
      app.translator.t('Cannot push the resume instruction of session "{session_id}": {why}', {
        session_id,
        why: describe(cause),
      }),
    );
  }
}

async function runTrip(
  app: DocumentDeps,
  request: DocumentRequest,
  onTrace: (trace: SwapTrace) => void,
): Promise<{ readonly outcome: DocumentOutcome; readonly archived_session_id: string }> {
  const plan = await handoffPlan(app, request);
  const trace = await traceBeforeSwap(app, request.session_id, plan.handoffPath);
  onTrace(trace);

  const outcome = await writeDocument(app, request, plan, true);

  const session = await liveSession(app, request.session_id);
  const made = await commitSwap(app, {
    session,
    handoffPath: outcome.handoffPath,
  });
  return { outcome, archived_session_id: made.archived_session_id };
}

async function closeGateForTrip(
  app: DocumentDeps,
  request: DocumentRequest,
  onClosed: () => void,
): Promise<() => void> {
  const session = await app.sessions.liveOrUndefined(request.session_id);
  if (session === undefined) return () => undefined;

  const close = (): void => {
    if (closeOutputGate(session)) onClosed();
  };
  if (request.mode !== "self") {
    close();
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
  const session = await app.sessions.liveOrUndefined(session_id);
  session?.agent.resumeInboxOutput();
}

async function emitHandoff(
  app: DocumentDeps,
  session_id: string,
  handing_off: boolean,
): Promise<void> {
  const session = await app.sessions.liveOrUndefined(session_id);
  session?.emitUpdate({ sessionUpdate: "_handoff", handing_off });
}

export function cancelDocument(app: DocumentDeps, session_id: string): boolean {
  return app.sessions.cancelHandoff(session_id);
}
