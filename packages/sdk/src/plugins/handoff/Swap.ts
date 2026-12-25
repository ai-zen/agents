import { access, unlink } from "node:fs/promises";

import { AgentNS, Message } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Session } from "../session/Session.js";
import type { SessionRow } from "../session/records.js";
import { memoryMessage } from "../session/memory.js";
import { isPromptRow, promptCopyOf, promptHeadCountOf } from "../session/prompt.js";
import { toolsRecordOf } from "../session/tools.js";
import { HostError } from "../../app/errors.js";
import { extWithHandoff } from "./cells.js";

export type SwapDeps = Pick<
  App,
  "sessions" | "store" | "log" | "clock" | "ids" | "paths" | "translator"
>;

export function buildArchiveRow(row: SessionRow, swappedAt: number, id: string): SessionRow {
  return {
    id,
    workspaceId: row.workspaceId,
    name: row.name,
    nameSource: "handoff",
    pinned: false,
    agentId: row.agentId,
    modelId: row.modelId,
    thinkingLevel: row.thinkingLevel,
    lineage: row.lineage,
    handoffFrom: row.handoffFrom ?? null,
    archivedAt: swappedAt,
    createdAt: swappedAt,
    updatedAt: swappedAt,

    ext: extWithHandoff(row.ext, { autoHandoff: false }),
  };
}

export function breakpointMessage(handoffPath: string): AgentNS.Message {
  return new Message({
    role: AgentNS.Role.System,
    content: handoffPath,
    status: AgentNS.MessageStatus.Completed,
    hidden: true,
  });
}

export const HANDOFF_RESUME_SOURCE_LABEL = "handoff-resume";

export interface ResumeArchiveFacts {
  readonly archivedSessionId: string;
  readonly earlier: readonly string[];
}

export function createResumeInstruction(handoffPath: string, archive?: ResumeArchiveFacts): string {
  const lines = [
    "The handoff is complete: this session's memory was replaced, the work of the previous session is now an archived session, and the handoff document is at the path below.",
  ];
  if (archive !== undefined) {
    lines.push(
      `The archived session is ${archive.archivedSessionId}: its full history is preserved.`,
    );
    if (archive.earlier.length > 0) {
      lines.push(
        `Earlier archived sessions in this lineage (newest first): ${archive.earlier.join(", ")}.`,
      );
    }
    lines.push(
      "The tools find_session_content and read_session_content search and read those archived sessions.",
    );
  }
  lines.push(
    `Read the handoff document at ${handoffPath} with the read tool before doing anything else.`,
    "Then continue the work from where it left off. Do not restate the document; reply with a short statement of what you are picking up and what you will do next.",
  );
  return lines.join("\n");
}

export function earlierArchivesOf(app: SwapDeps, archivedSessionId: string): string[] {
  const earlier: string[] = [];
  const seen = new Set<string>([archivedSessionId]);
  let next = app.sessions.row(archivedSessionId)?.handoffFrom ?? null;
  while (next !== null && !seen.has(next)) {
    earlier.push(next);
    seen.add(next);
    next = app.sessions.row(next)?.handoffFrom ?? null;
  }
  return earlier;
}

export interface SwapInput {
  readonly session: Session;

  readonly handoffPath: string;

  readonly swappedAt?: number;

  readonly archiveId?: string;
}

export interface SwapOutcome {
  readonly archivedSessionId: string;

  readonly moved: number;
}

export function commitSwap(app: SwapDeps, input: SwapInput): SwapOutcome {
  const session = input.session;
  const sessionId = session.id;
  const row = app.sessions.row(sessionId);
  if (row === undefined) {
    throw new HostError(
      "session-missing",
      app.translator.t("无法转移会话「{sessionId}」的记忆：存储中没有该记录", { sessionId }),
      {
        entity: "session",
        sessionId,
      },
    );
  }

  const archiveId = input.archiveId ?? app.ids.next();

  const before = app.store.sessionMessages.listBySession(sessionId);
  const head = before.filter((message) => isPromptRow(message));
  const kept = head.map((message) => message.id);
  const swappedAt = input.swappedAt ?? app.clock.now();

  const archived = buildArchiveRow(row, swappedAt, archiveId);
  const breakpoint = breakpointMessage(input.handoffPath);

  const memory = row.lineage === null ? [memoryMessage(app.paths.memoryFile, app.log)] : [];
  const tools = toolsRecordOf(session.agent.tools);

  const moved = app.store.batch(() => {
    app.sessions.register(archived);
    app.sessions.patch(sessionId, { handoffFrom: archived.id });

    for (const message of head)
      app.store.sessionMessages.upsert(archived.id, promptCopyOf(message));

    const moved = app.store.sessionMessages.reassign(sessionId, archived.id, { keep: kept });

    app.store.sessionMessages.upsert(sessionId, breakpoint);
    for (const message of memory) app.store.sessionMessages.upsert(sessionId, message);
    // 换手后是全新的上下文，冻结的首启工具清单必须跟着换：不然交接前的「工具变更」消息已被归档，模型只剩旧表
    app.store.sessionTools.put(sessionId, { sent: tools, told: tools.map((one) => ({ ...one })) });
    return moved;
  });

  const messages = session.agent.messages;
  const from = Math.min(promptHeadCountOf(messages), messages.length);
  messages.splice(from, messages.length - from, breakpoint, ...memory);
  session.agent.sentTools.splice(0, session.agent.sentTools.length, ...tools);

  try {
    const firstMoved = before.find((message) => !isPromptRow(message));
    if (firstMoved !== undefined && moved > 0) {
      session.emitUpdate({
        sessionUpdate: "_message_removed",
        messageId: firstMoved.id,
        removed: moved,
      });
    }
  } catch (cause) {
    app.log.warn(
      app.translator.t("无法宣布会话「{sessionId}」的记忆换班：{why}", {
        sessionId,
        why: cause instanceof Error ? cause.message : String(cause),
      }),
    );
  }
  return { archivedSessionId: archived.id, moved };
}

export interface SwapTrace {
  readonly sessionId: string;
  readonly handoffPath: string;

  readonly messagesBefore: number;

  readonly existedBefore: boolean;
}

export interface SwapRollback {
  readonly trace: SwapTrace;

  readonly discardDocument: boolean;
}

export async function traceBeforeSwap(
  app: SwapDeps,
  sessionId: string,
  handoffPath: string,
): Promise<SwapTrace> {
  const session = await liveOf(app, sessionId);
  return {
    sessionId,
    handoffPath,

    messagesBefore: session?.agent.messages.length ?? 0,
    existedBefore: await fileExists(handoffPath),
  };
}

export async function rollbackSwap(app: SwapDeps, rollback: SwapRollback): Promise<void> {
  const { trace } = rollback;
  const session = await liveOf(app, trace.sessionId);
  if (session !== undefined) {
    const messages = session.agent.messages;
    if (messages.length > trace.messagesBefore) {
      const head = messages[trace.messagesBefore];
      if (head !== undefined) session.agent.rewind(head.id);
    }
  }
  if (!rollback.discardDocument || trace.existedBefore) return;
  await unlink(trace.handoffPath).catch(() => undefined);
}

async function liveOf(app: SwapDeps, sessionId: string): Promise<Session | undefined> {
  const live = app.sessions.get(sessionId);
  if (live === undefined) return undefined;
  return live.catch(() => undefined);
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
