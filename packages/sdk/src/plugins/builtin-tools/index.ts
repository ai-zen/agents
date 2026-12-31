import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { builtinSource } from "./BuiltinSource.js";

export class BuiltinToolsPlugin implements Plugin {
  readonly id = "builtin-tools";

  install(app: App): void {
    app.sources.register(builtinSource(app));
  }
}
