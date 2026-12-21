import type { LifecycleContext } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { lastPromptTokens } from "../../modules/session/usage.js";
import { describe } from "../../app/document.js";
import { askThenHandoff, hasDeclinedHandoff } from "./Ask.js";
import { handoffCellsOf } from "./cells.js";
import { HANDOFF_FAILED_NOTICE_CODE } from "./Document.js";
import { sessionIdOf } from "./Gate.js";
import { thresholdsOf } from "./thresholds.js";

export type AutoHandoffDeps = Pick<
  App,
  | "sessions"
  | "store"
  | "definitions"
  | "notices"
  | "forms"
  | "paths"
  | "log"
  | "clock"
  | "ids"
  | "translator"
  | "handoff"
>;

export interface AutoHandoffTarget {
  readonly sessionId: string;
  readonly agentId: string;
}

export interface AutoHandoffHooks {
  onIdle(ctx: LifecycleContext): void;
}

export function autoHandoffHooks(app: AutoHandoffDeps): AutoHandoffHooks {
  return {
    onIdle: ({ agent }: LifecycleContext) => {
      const sessionId = sessionIdOf(agent);
      if (sessionId === undefined) return;

      const row = app.sessions.row(sessionId);
      if (row === undefined) return undefined;
      const target: AutoHandoffTarget = { sessionId, agentId: row.agentId };

      if (app.sessions.isHandingOff(sessionId)) return undefined;

      const used = lastPromptTokens(agent.messages);
      if (used === undefined) return undefined;

      const lines = thresholdsOf({ definitions: app.definitions, rows: app.sessions }, target);

      if (used <= lines.handoff) return undefined;

      if (lines.guard !== null && used >= lines.guard) return undefined;

      if (!handoffCellsOf(row).autoHandoff) {
        if (!hasDeclinedHandoff(app, sessionId)) {
          reportOnce(app, sessionId, askThenHandoff(app, target));
        }
        return undefined;
      }

      const handoff = app.handoff;
      if (handoff === undefined) {
        throw new Error("根上没有 app.handoff：交接模块未加载，无法获取其服务");
      }
      void handoff
        .startDocument({
          sessionId,
          mode: "self",
          kind: "swap",
        })
        .catch(failure(app, sessionId));
      return undefined;
    },
  };
}

const reported = new WeakSet<Promise<void>>();

function reportOnce(app: AutoHandoffDeps, sessionId: string, trip: Promise<void>): void {
  if (reported.has(trip)) return;
  reported.add(trip);
  void trip.catch(failure(app, sessionId));
}

function failure(app: AutoHandoffDeps, sessionId: string) {
  return (cause: unknown): void => {
    const t = app.translator.at({ workspaceId: app.sessions.row(sessionId)?.workspaceId });
    app.notices.push({
      level: "error",
      code: HANDOFF_FAILED_NOTICE_CODE,
      sessionId,
      durationMs: null,
      message: t("交接失败：{reason}", { reason: describe(cause) }),
    });
  };
}
