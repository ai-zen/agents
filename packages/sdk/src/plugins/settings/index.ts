import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { registerCoreSettings } from "../../modules/settings/core.js";
import { settingsFileAt } from "../../modules/settings/file.js";
import { Settings } from "../../modules/settings/Settings.js";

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
  }

  uninstall(app: App): void {
    app.settings = undefined;
  }
}
