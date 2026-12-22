import type { Agent } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { thresholdsOf, type ThresholdsDeps } from "../handoff/thresholds.js";
import { type SessionWireRow, sessionWireRowOf } from "../session/records.js";
import { lastPromptTokens } from "../session/usage.js";
import { DEFAULT_GUARD_LINE } from "./cells.js";
import { blockedSentence } from "./hardLine.js";
import type { NoticeRow } from "../notice/records.js";

export const GUARD_BLOCKED_NOTICE_CODE = "guard-blocked";

export type GuardDeps = Pick<App, "notices" | "sessions" | "rows" | "definitions" | "translator">;

export interface ThresholdWrites {
  readonly handoffThreshold: number | null;
  readonly guardThreshold: number | null;
}

interface Book {
  readonly body: string;

  reported?: { readonly used: number; readonly guard: number };
}

export class Guard {
  private readonly books = new Map<string, Book>();

  private readonly lines: ThresholdsDeps;

  constructor(private readonly app: GuardDeps) {
    this.lines = { definitions: app.definitions, rows: app.sessions };
  }

  judge(agent: Agent): string | undefined {
    const sessionId = sessionIdOf(agent);
    const book = this.bookOf(sessionId, agent.id);

    const line =
      thresholdsOf(this.lines, { sessionId, agentId: definitionOf(this.app, sessionId) }).guard ??
      DEFAULT_GUARD_LINE;

    const used = lastPromptTokens(agent.messages);
    if (used === undefined) return undefined;

    if (used < line) {
      book.reported = undefined;
      return undefined;
    }

    const sentence = blockedSentence(
      this.app.translator.at({ workspaceId: this.app.sessions.row(sessionId)?.workspaceId }),
      used,
      line,
    );

    if (book.reported?.used !== used || book.reported.guard !== line) {
      book.reported = { used, guard: line };

      if (!this.app.notices.list(sessionId).some((notice) => sameNotice(notice, sentence))) {
        this.app.notices.push({
          level: "warning",
          code: GUARD_BLOCKED_NOTICE_CODE,
          sessionId,

          durationMs: null,
          message: sentence,
        });
      }
    }
    return sentence;
  }

  updateThresholds(sessionId: string, writes: ThresholdWrites): SessionWireRow {
    const row = this.app.sessions.patch(sessionId, {
      ext: {
        key: "handoff",
        changes: {
          handoffThreshold: writes.handoffThreshold,
          guardThreshold: writes.guardThreshold,
        },
      },
    });
    return sessionWireRowOf(this.app.rows.claims("session"), row);
  }

  private bookOf(sessionId: string, body: string): Book {
    const taken = this.books.get(sessionId);
    if (taken !== undefined && taken.body === body) return taken;
    if (taken === undefined) this.forgetDead();
    const fresh: Book = { body };
    this.books.set(sessionId, fresh);
    return fresh;
  }

  private forgetDead(): void {
    for (const sessionId of [...this.books.keys()]) {
      if (this.app.sessions.get(sessionId) === undefined) this.books.delete(sessionId);
    }
  }
}

function sameNotice(notice: NoticeRow, sentence: string): boolean {
  return (
    notice.code === GUARD_BLOCKED_NOTICE_CODE &&
    notice.durationMs === null &&
    notice.message === sentence
  );
}

function sessionIdOf(agent: Agent): string {
  const sessionId = agent.sessionId;
  if (sessionId === undefined) {
    throw new Error(
      "the guard line is bound to an executor that belongs to no session: it has no sessionId, so the session's two thresholds cannot be decided (`app.pipelines.hooks()` must be given a session executor only)",
    );
  }
  return sessionId;
}

function definitionOf(app: GuardDeps, sessionId: string): string {
  const row = app.sessions.row(sessionId);
  if (row === undefined) {
    throw new Error(
      `cannot read session "${sessionId}" while deciding its guard line: the session has no usable definition, so the two thresholds cannot be derived`,
    );
  }
  return row.agentId;
}
