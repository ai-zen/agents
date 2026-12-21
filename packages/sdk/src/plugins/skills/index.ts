import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { skillSource } from "./SkillSource.js";

export class SkillsPlugin implements Plugin {
  readonly id = "skills";

  install(app: App): void {
    app.sources.register(skillSource(app));
  }
}
