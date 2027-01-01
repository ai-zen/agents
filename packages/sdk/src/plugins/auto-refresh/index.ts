import type { SettingEntry } from "../settings/Settings.js";
import type { Agent } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import type { WorkspaceReloadReport } from "../workspace/reload.js";

const AUTO_REFRESH_CELL = "autoRefreshTools";

const AUTO_REFRESH_TIERS = ["inner-loop-start", "outer-loop-start", "off"] as const;

type AutoRefreshTier = (typeof AUTO_REFRESH_TIERS)[number];

const FACTORY_TIER: AutoRefreshTier = "inner-loop-start";

const autoRefreshSetting: SettingEntry<AutoRefreshTier> = {
  key: AUTO_REFRESH_CELL,
  type: "string",
  values: AUTO_REFRESH_TIERS,
  default: FACTORY_TIER,
  title: "Tool refresh timing",
  label: "When the model sees tools, skills or MCP servers added to the directory",
};

export class AutoRefreshPlugin implements Plugin {
  readonly id = "auto-refresh";
  readonly needs = ["settings"] as const;

  install(app: App): void {
    app.settings.register(autoRefreshSetting);
    const refresh = refreshOf(app);

    onStage(app, "innerLoopStart", "inner-loop-start", refresh);
    onStage(app, "outerLoopStart", "outer-loop-start", refresh);
  }
}

function onStage(
  app: Pick<App, "pipeline" | "sessions" | "settings">,
  stage: "innerLoopStart" | "outerLoopStart",
  tierValue: AutoRefreshTier,
  refresh: (workspace_id: string) => Promise<void>,
): void {
  app.pipeline(stage, async (ctx, next) => {
    const session_id = ctx.agent.session_id;
    if (session_id !== undefined) {
      const workspace_id = (await app.sessions.row(session_id))?.workspace_id;
      if (workspace_id !== undefined) {
        const view = await app.settings.forWorkspace(workspace_id);
        if (view.read<AutoRefreshTier>(AUTO_REFRESH_CELL) === tierValue) {
          await refresh(workspace_id);
        }
      }
    }
    return await next();
  });
}

function refreshOf(app: Pick<App, "workspaces">): (workspace_id: string) => Promise<void> {
  const inflight = new Map<string, Promise<WorkspaceReloadReport>>();

  return async (workspace_id: string): Promise<void> => {
    const running = inflight.get(workspace_id);
    if (running !== undefined) {
      await running;
      return;
    }
    const started = app.workspaces.reload(workspace_id);
    inflight.set(workspace_id, started);
    try {
      await started;
    } finally {
      if (inflight.get(workspace_id) === started) inflight.delete(workspace_id);
    }
  };
}
