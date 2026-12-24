import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { UserPlugins } from "./UserPlugins.js";
import { userPluginsRoutes } from "../trpc/routes/userPlugins.js";

export {
  UserPlugins,
  userPluginsListingSchema,
  pluginRowSchema,
} from "./UserPlugins.js";
export type { PluginRow, UserPluginsListing } from "./UserPlugins.js";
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
export { userPluginsRoutes } from "../trpc/routes/userPlugins.js";

/** 装上这颗才有数据根用户插件的发现、加载与 `userPlugins.*` 路由。 */
export class UserPluginsPlugin implements Plugin {
  readonly id = "user-plugins";

  async install(app: App): Promise<void> {
    const service = new UserPlugins(app);
    app.userPlugins = service;
    app.routes.push(userPluginsRoutes);
    await service.start(this.id);
  }

  async uninstall(app: App): Promise<void> {
    await app.userPlugins.unload();
  }
}
