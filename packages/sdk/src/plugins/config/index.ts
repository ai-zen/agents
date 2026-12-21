import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { Config } from "../../modules/config/Config.js";

export class ConfigPlugin implements Plugin {
  readonly id = "config";

  async install(app: App): Promise<void> {
    const config = new Config(app.seed.config, app.log, () => app.store, app.translator.t);

    app.config = config;
    await config.reload();
  }

  uninstall(app: App): void {
    app.config = undefined;
  }
}
