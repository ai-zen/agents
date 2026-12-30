import type { Agent } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { thresholdsOf, type ThresholdsDeps } from "../handoff/thresholds.js";
import { type SessionWireRow, sessionWireRowOf } from "../session/records.js";
import { lastPromptTokens } from "../session/usage.js";
import { DEFAULT_GUARD_LINE } from "./cells.js";
import { blockedSentence } from "./hardLine.js";
import type { NoticeRow } from "../notice/records.js";

export const GUARD_BLOCKED_NOTICE_CODE = "guard-blocked";

export type GuardDeps = Pick<App, "notices" | "sessions" | "rows" | "agents" | "translator">;

export interface ThresholdWrites {
  readonly handoff_threshold: number | null;
  readonly guard_threshold: number | null;
}

export class Guard {
  private readonly lines: ThresholdsDeps;

  constructor(private readonly app: GuardDeps) {
    this.lines = { agents: app.agents, rows: app.sessions };
  }

  async judge(agent: Agent): Promise<string | undefined> {
    const session_id = sessionIdOf(agent);

    const line =
      (
        await thresholdsOf(this.lines, {
          session_id,
          agent_id: await definitionOf(this.app, session_id),
        })
      ).guard ?? DEFAULT_GUARD_LINE;

    const used = lastPromptTokens(agent.messages);
    if (used === undefined) return undefined;

    if (used < line) return undefined;

    const sentence = blockedSentence(
      this.app.translator.at({
        workspace_id: (await this.app.sessions.row(session_id))?.workspace_id,
      }),
      used,
      line,
    );

    if (!(await this.app.notices.list(session_id)).some((notice) => sameNotice(notice, sentence))) {
      await this.app.notices.push({
        level: "warning",
        code: GUARD_BLOCKED_NOTICE_CODE,
        session_id,

        duration_ms: null,
        message: sentence,
      });
    }
    return sentence;
  }

  async updateThresholds(session_id: string, writes: ThresholdWrites): Promise<SessionWireRow> {
    const row = await this.app.sessions.patch(session_id, {
      ext: {
        key: "handoff",
        changes: {
          handoff_threshold: writes.handoff_threshold,
          guard_threshold: writes.guard_threshold,
        },
      },
    });
    return sessionWireRowOf(this.app.rows.claims("session"), row);
  }
}

function sameNotice(notice: NoticeRow, sentence: string): boolean {
  return (
    notice.code === GUARD_BLOCKED_NOTICE_CODE &&
    notice.duration_ms === null &&
    notice.message === sentence
  );
}

function sessionIdOf(agent: Agent): string {
  const session_id = agent.session_id;
  if (session_id === undefined) {
    throw new Error(
      "the guard line is bound to an executor that belongs to no session: it has no session_id, so the session's two thresholds cannot be decided (`app.pipelines.hooks()` must be given a session executor only)",
    );
  }
  return session_id;
}

async function definitionOf(app: GuardDeps, session_id: string): Promise<string> {
  const row = await app.sessions.row(session_id);
  if (row === undefined) {
    throw new Error(
      `cannot read session "${session_id}" while deciding its guard line: the session has no usable definition, so the two thresholds cannot be derived`,
    );
  }
  return row.agent_id;
}
