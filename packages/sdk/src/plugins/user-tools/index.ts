import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { userToolSource } from "./UserToolSource.js";

export const userTools: Plugin = {
  id: "user-tools",
  install(app: App): void {
    app.sources.register(userToolSource(app));
  },
};
