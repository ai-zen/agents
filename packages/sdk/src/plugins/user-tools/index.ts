import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { userToolSource } from "./UserToolSource.js";

export class UserToolsPlugin implements Plugin {
  readonly id = "user-tools";

  install(app: App): void {
    app.sources.register(userToolSource(app));
  }
}
