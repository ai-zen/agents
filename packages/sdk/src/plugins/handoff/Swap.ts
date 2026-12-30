import { access, unlink } from "node:fs/promises";

import { AgentNS, Message } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { describe } from "../../app/document.js";
import type { Translator } from "../../app/translator/index.js";
import type { Session } from "../session/Session.js";
import type { SessionRow } from "../session/records.js";
import { memoryMessage, sessionIdMessage } from "../session/memory.js";
import { isPromptRow, promptCopyOf, promptHeadCountOf } from "../session/prompt.js";
import { toolsRecordOf } from "../session/tools.js";
import { HostError } from "../../app/errors.js";
import { extWithHandoff } from "./cells.js";

export type SwapDeps = Pick<
  App,
  "sessions" | "store" | "log" | "clock" | "ids" | "paths" | "translator"
>;

export function buildArchiveRow(row: SessionRow, swapped_at: number, id: string): SessionRow {
  return {
    id,
    workspace_id: row.workspace_id,
    name: row.name,
    name_source: "handoff",
    pinned: false,
    agent_id: row.agent_id,
    model_id: row.model_id,
    reasoning_level: row.reasoning_level,
    lineage: row.lineage,
    handoff_from: row.handoff_from ?? null,
    archived_at: swapped_at,
    created_at: swapped_at,
    updated_at: swapped_at,

    ext: extWithHandoff(row.ext, { auto_handoff: "off" }),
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

export const ARCHIVE_SOURCE_LABEL = "存档";

export function archiveNoteMessage(archived_session_id: string, t: Translator): AgentNS.Message {
  return new Message({
    role: AgentNS.Role.System,
    content: t("该会话已存档，会话 id 为 {session_id}。", { session_id: archived_session_id }),
    status: AgentNS.MessageStatus.Completed,
    source: { kind: "system", label: ARCHIVE_SOURCE_LABEL },
  });
}

export interface ResumeArchiveFacts {
  readonly archived_session_id: string;
  readonly earlier: readonly string[];
}

export function createResumeInstruction(handoffPath: string, archive?: ResumeArchiveFacts): string {
  const lines = [
    "The handoff is complete: this session's memory was replaced, the work of the previous session is now an archived session, and the handoff document is at the path below.",
  ];
  if (archive !== undefined) {
    lines.push(
      `The archived session is ${archive.archived_session_id}: its full history is preserved.`,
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

export async function earlierArchivesOf(
  app: SwapDeps,
  archived_session_id: string,
): Promise<string[]> {
  const earlier: string[] = [];
  const seen = new Set<string>([archived_session_id]);
  let next = (await app.sessions.row(archived_session_id))?.handoff_from ?? null;
  while (next !== null && !seen.has(next)) {
    earlier.push(next);
    seen.add(next);
    next = (await app.sessions.row(next))?.handoff_from ?? null;
  }
  return earlier;
}

export interface SwapInput {
  readonly session: Session;

  readonly handoffPath: string;

  readonly swapped_at?: number;

  readonly archive_id?: string;
}

export interface SwapOutcome {
  readonly archived_session_id: string;

  readonly moved: number;
}

export async function commitSwap(app: SwapDeps, input: SwapInput): Promise<SwapOutcome> {
  const session = input.session;
  const session_id = session.id;
  const row = await app.sessions.row(session_id);
  if (row === undefined) {
    throw new HostError(
      "session-missing",
      app.translator.t("无法转移会话「{session_id}」的记忆：存储中没有该记录", { session_id }),
      {
        entity: "session",
        session_id,
      },
    );
  }

  const archive_id = input.archive_id ?? app.ids.next();

  const before = await app.store.sessionMessages.listBySession(session_id);
  const head = before.filter((message) => isPromptRow(message));
  const kept = head.map((message) => message.id);
  const swapped_at = input.swapped_at ?? app.clock.now();

  const archived = buildArchiveRow(row, swapped_at, archive_id);
  const breakpoint = breakpointMessage(input.handoffPath);

  const memory = row.lineage === null ? [memoryMessage(app.paths.memoryFile, app.log)] : [];
  const identity = sessionIdMessage(session_id);
  const archiveNote = archiveNoteMessage(archived.id, app.translator.t);
  const tools = toolsRecordOf(session.agent.tools);

  const moved = await app.store.batch(async () => {
    await app.sessions.register(archived);
    await app.sessions.patch(session_id, { handoff_from: archived.id });

    for (const message of head)
      await app.store.sessionMessages.upsert(archived.id, promptCopyOf(message));

    const moved = await app.store.sessionMessages.reassign(session_id, archived.id, { keep: kept });
    await app.store.sessionMessages.upsert(archived.id, archiveNote);

    await app.store.sessionMessages.upsert(session_id, breakpoint);
    for (const message of memory) await app.store.sessionMessages.upsert(session_id, message);
    await app.store.sessionMessages.upsert(session_id, identity);
    // 换手后是全新的上下文，冻结的首启工具清单必须跟着换：不然交接前的「工具变更」消息已被归档，模型只剩旧表
    await app.store.sessionTools.put(session_id, {
      sent: tools,
      told: tools.map((one) => ({ ...one })),
    });
    return moved;
  });

  const messages = session.agent.messages;
  const from = Math.min(promptHeadCountOf(messages), messages.length);
  messages.splice(from, messages.length - from, breakpoint, ...memory, identity);
  session.agent.sent_tools.splice(0, session.agent.sent_tools.length, ...tools);

  try {
    const firstMoved = before.find((message) => !isPromptRow(message));
    if (firstMoved !== undefined && moved > 0) {
      session.emitUpdate({
        sessionUpdate: "_message_removed",
        message_id: firstMoved.id,
        removed: moved,
      });
    }
  } catch (cause) {
    app.log.warn(
      app.translator.t("无法宣布会话「{session_id}」的记忆换班：{why}", {
        session_id,
        why: cause instanceof Error ? cause.message : String(cause),
      }),
    );
  }
  return { archived_session_id: archived.id, moved };
}

export interface SwapTrace {
  readonly session_id: string;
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
  session_id: string,
  handoffPath: string,
): Promise<SwapTrace> {
  const session = await liveOf(app, session_id);
  return {
    session_id,
    handoffPath,

    messagesBefore: session?.agent.messages.length ?? 0,
    existedBefore: await fileExists(handoffPath),
  };
}

export async function rollbackSwap(app: SwapDeps, rollback: SwapRollback): Promise<void> {
  const { trace } = rollback;
  const session = await liveOf(app, trace.session_id);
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

async function liveOf(app: SwapDeps, session_id: string): Promise<Session | undefined> {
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

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
