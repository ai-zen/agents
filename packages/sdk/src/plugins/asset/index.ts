import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { assetRoutes } from "../trpc/routes/asset.js";
import { Assets } from "./Assets.js";
import { Images } from "./Images.js";

export { assetIdsOf, Assets } from "./Assets.js";
export type { AssetDeps } from "./Assets.js";
export { Images } from "./Images.js";
export type { ImageDeps } from "./Images.js";
export { assetRoutes } from "../trpc/routes/asset.js";
export { assetRowSchema } from "./records.js";
export type { AssetRow } from "./records.js";

/** 素材与图片：`app.assets`（素材服务）、`app.images`（图片模型视图）与 `asset.*` 路由都归它。 */
export class AssetPlugin implements Plugin {
  readonly id = "asset";

  install(app: App): void {
    app.assets = new Assets(app);
    app.images = new Images(app);

    app.routes.push(assetRoutes);
  }

  uninstall(app: App): void {
    app.assets = undefined;
    app.images = undefined;
  }
}
