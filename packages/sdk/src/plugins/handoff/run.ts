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
    readonly now?: () => Date;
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
  return { session_id: input.session_id, mode };
}

async function assertStartable(app: DocumentDeps, session_id: string): Promise<void> {
  const row = await app.sessions.row(session_id);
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

      message: t("交接文档已写入 {path}；记忆已转移，原记忆保留为存档会话 {session_id}", {
        path: swapped.handoffPath,
        session_id: swapped.archived_session_id,
      }),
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
          app.translator.t("无法回退会话「{session_id}」的交接：{why}", {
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
        message: t("交接已取消：本会话未产出文档"),
      });
      return;
    }

    await app.notices.push({
      level: "error",
      code: HANDOFF_FAILED_NOTICE_CODE,
      session_id: request.session_id,

      duration_ms: null,
      message: t("交接失败：{reason}", { reason: describe(cause) }),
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
  onTrace: (trace: SwapTrace) => void,
): Promise<{ readonly outcome: DocumentOutcome; readonly archived_session_id: string }> {
  const plan = await handoffPlan(app, request);
  const trace = await traceBeforeSwap(app, request.session_id, plan.handoffPath);
  onTrace(trace);

  const outcome = await writeDocument(
    app,
    {
      ...request,
      handoffPath: plan.handoffPath,
      keepTurn: true,
    },
    plan,
  );

  const session = await liveSession(app, request.session_id);
  const made = await commitSwap(app, {
    session,
    handoffPath: outcome.handoffPath,
    ...(request.now === undefined ? {} : { swapped_at: request.now().getTime() }),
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
