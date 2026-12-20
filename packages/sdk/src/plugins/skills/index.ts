import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { skillSource } from "./SkillSource.js";

export const skills: Plugin = {
  id: "skills",
  install(app: App): void {
    app.sources.register(skillSource(app));
  },
};
