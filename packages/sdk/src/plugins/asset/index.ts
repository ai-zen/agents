import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { assetRoutes } from "../trpc/routes/asset.js";
import { Assets } from "./Assets.js";

export { assetIdsOf, Assets } from "./Assets.js";
export type { AssetDeps } from "./Assets.js";
export { assetRoutes } from "../trpc/routes/asset.js";
export { assetRowSchema } from "./records.js";
export type { AssetRow } from "./records.js";

/** 素材：`app.assets`（素材服务）与 `asset.*` 路由都归它。 */
export class AssetPlugin implements Plugin {
  readonly id = "asset";

  install(app: App): void {
    app.assets = new Assets(app);

    app.routes.push(assetRoutes);
  }
}
