import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { Plugins } from "./Plugins.js";
import { pluginsRoutes } from "../trpc/routes/plugins.js";

export { Plugins, pluginsResultSchema, pluginRowSchema } from "./Plugins.js";
export type { PluginRow, PluginsListing } from "./Plugins.js";
export { discoverPlugins } from "./discover.js";
export type { Discovery, DiscoveryFailure, PluginCandidate } from "./discover.js";
export { loadPlugin } from "./load.js";
export type { LoadReading, LoadedPlugin } from "./load.js";
export { readManifest } from "./manifest.js";
export type { ManifestReading, PluginManifest } from "./manifest.js";
export { installProblemText, stateProblemText } from "./reason.js";
export type { InstallProblem, StateProblem } from "./reason.js";
export { readPluginState, writePluginState } from "./state.js";
export type { PluginStateReading } from "./state.js";
export { pluginsRoutes } from "../trpc/routes/plugins.js";

/** 装上这颗才有数据根用户插件的发现、加载与 `plugins.*` 路由。 */
export class UserPluginsPlugin implements Plugin {
  readonly id = "user-plugins";

  async install(app: App): Promise<void> {
    const service = new Plugins(app);
    app.plugins = service;
    app.routes.push(pluginsRoutes);
    await service.start(this.id);
  }

  async uninstall(app: App): Promise<void> {
    await app.plugins.unload();
  }
}
