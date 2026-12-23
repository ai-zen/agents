import type { SettingEntry } from "../settings/Settings.js";
import type { Agent } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import type { WorkspaceReloadReport } from "../workspace/reload.js";

export const AUTO_REFRESH_CELL = "autoRefreshTools";

export const AUTO_REFRESH_TIERS = ["inner-loop-start", "outer-loop-start", "off"] as const;

export type AutoRefreshTier = (typeof AUTO_REFRESH_TIERS)[number];

export const FACTORY_TIER: AutoRefreshTier = "inner-loop-start";

export const autoRefreshSetting: SettingEntry<AutoRefreshTier> = {
  key: AUTO_REFRESH_CELL,
  type: "string",
  values: AUTO_REFRESH_TIERS,
  default: FACTORY_TIER,
  title: "工具刷新时机",
  label: "在目录中新增工具、技能或 MCP 服务器后，模型何时可见",
};

export class AutoRefreshPlugin implements Plugin {
  readonly id = "auto-refresh";
  readonly needs = ["settings"] as const;

  install(app: App): void {
    app.settings.register(autoRefreshSetting);
    const tierOf = tierReader(app);
    const refresher = createRefresher(app);

    app.pipeline("innerLoopStart", async (ctx, next) => {
      const tier = await tierOf(ctx.agent);
      if (tier === "inner-loop-start") await refreshOne(app, refresher, ctx.agent);

      return await next();
    });

    app.pipeline("outerLoopStart", async (ctx, next) => {
      const tier = await tierOf(ctx.agent);
      if (tier === "outer-loop-start") await refreshOne(app, refresher, ctx.agent);
      return await next();
    });
  }
}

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
      const started = app.workspaces.reload(workspaceId);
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
    const workspaceId =
      sessionId === undefined ? undefined : app.sessions.row(sessionId)?.workspaceId;
    const view =
      workspaceId === undefined ? app.settings : await app.settings.forWorkspace(workspaceId);
    return view.read<AutoRefreshTier>(AUTO_REFRESH_CELL);
  };
}
