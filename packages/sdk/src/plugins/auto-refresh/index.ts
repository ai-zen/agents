import type { Agent } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { reloadWorkspace, type WorkspaceReloadReport } from "../../modules/workspace/reload.js";
import {
  AUTO_REFRESH_CELL,
  AUTO_REFRESH_TIERS,
  autoRefreshSetting,
  type AutoRefreshTier,
} from "./cells.js";

export { AUTO_REFRESH_TIERS } from "./cells.js";
export type { AutoRefreshTier } from "./cells.js";

export const autoRefresh: Plugin = {
  id: "auto-refresh",
  install(app: App): void {

    app.settings.register(autoRefreshSetting);
    const tierOf = tierReader(app);
    const refresher = createRefresher(app);

    app.pipeline("innerLoopStart").use(async (ctx, next) => {
      const tier = await tierOf(ctx.agent);
      if (tier === "inner-loop-start") await refreshOne(app, refresher, ctx.agent);

      return await next();
    });

    app.pipeline("outerLoopStart").use(async (ctx, next) => {
      const tier = await tierOf(ctx.agent);
      if (tier === "outer-loop-start") await refreshOne(app, refresher, ctx.agent);
      return await next();
    });
  },
};

interface Refresher {

  refresh(workspaceId: string): Promise<void>;
}

function createRefresher(app: App): Refresher {
  const inflight = new Map<string, Promise<WorkspaceReloadReport>>();

  return {
    async refresh(workspaceId: string): Promise<void> {
      const running = inflight.get(workspaceId);
      if (running !== undefined) {

        await running;
        return;
      }
      const started = reloadWorkspace(app, workspaceId);
      inflight.set(workspaceId, started);
      try {
        await started;
      } finally {

        if (inflight.get(workspaceId) === started) inflight.delete(workspaceId);
      }
    },
  };
}

async function refreshOne(
  app: Pick<App, "sessions">,
  refresher: Refresher,
  agent: Agent,
): Promise<void> {
  const sessionId = agent.sessionId;
  if (sessionId === undefined) return;
  const workspaceId = app.sessions.row(sessionId)?.workspaceId;
  if (workspaceId === undefined) return;
  await refresher.refresh(workspaceId);
}

function tierReader(
  app: Pick<App, "settings" | "sessions">,
): (agent: Agent) => Promise<AutoRefreshTier> {
  return async (agent: Agent) => {
    const sessionId = agent.sessionId;
    const workspaceId = sessionId === undefined ? undefined : app.sessions.row(sessionId)?.workspaceId;
    const view =
      workspaceId === undefined ? app.settings : await app.settings.forWorkspace(workspaceId);
    return view.read<AutoRefreshTier>(AUTO_REFRESH_CELL);
  };
}
