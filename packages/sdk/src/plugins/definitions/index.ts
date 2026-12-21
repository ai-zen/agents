import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { Definitions } from "../../modules/definition/Definitions.js";

export class DefinitionsPlugin implements Plugin {
  readonly id = "definitions";

  async install(app: App): Promise<void> {
    const definitions = new Definitions(app);

    app.definitions = definitions;
    await definitions.load();
  }

  uninstall(app: App): void {
    app.definitions = undefined;
  }
}
