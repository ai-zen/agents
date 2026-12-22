import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { settingsRoutes } from "../trpc/routes/settings.js";
import { registerCoreSettings } from "./core.js";
import { settingsFileAt } from "./file.js";
import { Settings } from "./Settings.js";

export { Settings } from "./Settings.js";
export type {
  SettingEntry,
  SettingRowWithLayer,
  SettingsFile,
  SettingsReads,
  SettingType,
} from "./Settings.js";
export { projectSettingsFile, settingsFileAt } from "./file.js";
export { settingsRoutes } from "../trpc/routes/settings.js";

export class SettingsPlugin implements Plugin {
  readonly id = "settings";

  async install(app: App): Promise<void> {
    const settings = new Settings(
      settingsFileAt(app.paths.settingsFile),
      app.paths.settingsFile,
      app.log,
      (undo) => app.record(undo),
      (workspaceId) => app.workspaces.row(workspaceId)?.cwd,
      app,
      (where) => app.translator.at(where),
    );

    app.settings = settings;
    registerCoreSettings(settings, app.seed.config);
    await settings.load();

    app.routes.push(settingsRoutes);
  }

  uninstall(app: App): void {
    app.settings = undefined;
  }
}
