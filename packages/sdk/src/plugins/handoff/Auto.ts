import type { LifecycleContext } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { lastPromptTokens } from "../session/usage.js";
import { describe } from "../../app/document.js";
import { handoffCellsOf } from "./cells.js";
import { HANDOFF_FAILED_NOTICE_CODE } from "./Document.js";
import { sessionIdOf } from "./Gate.js";
import { thresholdsOf } from "./thresholds.js";

export type AutoHandoffDeps = Pick<
  App,
  "sessions" | "agents" | "notices" | "translator" | "handoff"
>;

export interface AutoHandoffTarget {
  readonly session_id: string;
  readonly agent_id: string;
}

export interface AutoHandoffHooks {
  onIdle(ctx: LifecycleContext): Promise<void>;
}

export function autoHandoffHooks(app: AutoHandoffDeps): AutoHandoffHooks {
  const reported = new WeakSet<Promise<void>>();

  const reportOnce = (session_id: string, trip: Promise<void>): void => {
    if (reported.has(trip)) return;
    reported.add(trip);
    void trip.catch((cause: unknown) => {
      void failure(app, session_id)(cause);
    });
  };

  return {
    onIdle: async ({ agent }: LifecycleContext) => {
      const session_id = sessionIdOf(agent);
      if (session_id === undefined) return;

      const row = await app.sessions.row(session_id);
      if (row === undefined) return undefined;
      const target: AutoHandoffTarget = { session_id, agent_id: row.agent_id };

      if (app.sessions.isHandingOff(session_id)) return undefined;

      const used = lastPromptTokens(agent.messages);
      if (used === undefined) return undefined;

      const lines = await thresholdsOf(app, target);

      if (used <= lines.handoff) return undefined;

      if (lines.guard !== null && used >= lines.guard) return undefined;

      const mode = handoffCellsOf(row).auto_handoff;
      if (mode === "off" || (mode === "smart" && app.sessions.isAttended(session_id))) {
        if (!app.handoff.hasDeclinedHandoff(session_id)) {
          reportOnce(
            session_id,
            app.handoff.askThenHandoff({ ...target, workspace_id: row.workspace_id }),
          );
        }
        return undefined;
      }

      const handoff = app.handoff;
      void handoff
        .startDocument({
          session_id,
          mode: "self",
        })
        .catch(failure(app, session_id));
      return undefined;
    },
  };
}

function failure(app: AutoHandoffDeps, session_id: string) {
  return async (cause: unknown): Promise<void> => {
    const t = app.translator.at({
      workspace_id: (await app.sessions.row(session_id))?.workspace_id,
    });
    await app.notices.push({
      level: "error",
      code: HANDOFF_FAILED_NOTICE_CODE,
      session_id,
      duration_ms: null,
      message: t("Handoff failed: {reason}", { reason: describe(cause) }),
    });
  };
}
