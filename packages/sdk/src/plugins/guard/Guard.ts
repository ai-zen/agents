import type { Agent } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { thresholdsOf, type ThresholdsDeps } from "../handoff/thresholds.js";
import { type SessionWireRow, sessionWireRowOf } from "../../modules/session/records.js";
import { lastPromptTokens } from "../../modules/session/usage.js";
import { DEFAULT_GUARD_LINE } from "./cells.js";
import { blockedSentence } from "./hardLine.js";
import type { NoticeRow } from "../../modules/notice/records.js";

export const GUARD_BLOCKED_NOTICE_CODE = "guard_blocked";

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

  static of(app: Pick<App, "module">): Guard {
    const service = app.module<Guard>("guard");
    if (service === undefined) throw new Error("guard 插件未安装：无法获取其服务");
    return service;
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
      "防护线绑定到了一个不属于任何会话的执行体：该执行体没有 sessionId，无法判断该会话的两条阈值（`app.pipelines.hooks()` 只应交给会话执行体）",
    );
  }
  return sessionId;
}

function definitionOf(app: GuardDeps, sessionId: string): string {
  const row = app.sessions.row(sessionId);
  if (row === undefined) {
    throw new Error(
      `判断会话「${sessionId}」的防护线时无法读取该会话记录：该会话没有可用的定义，无法得出两条阈值`,
    );
  }
  return row.agentId;
}
