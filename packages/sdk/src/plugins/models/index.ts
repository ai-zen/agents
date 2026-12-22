import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { modelsRoutes } from "../trpc/routes/models.js";
import { Models } from "./Models.js";

export { Models } from "./Models.js";
export type { ModelsDeps } from "./Models.js";
export {
  listEndpoints,
  listImageModels,
  listModels,
  mergedEndpoints,
  mergedImageModels,
  mergedModels,
} from "./catalog.js";
export { ChatCompletionsModel } from "./ChatCompletionsModel.js";
export { familyNames, MODEL_FAMILIES } from "./registry.js";
export { modelById, resolveModel } from "./resolveModel.js";
export type { ModelRequest, ResolvedModel } from "./resolveModel.js";
export { endpointRowSchema, imageModelRowSchema, modelRowSchema } from "./records.js";
export type { EndpointRow, ImageModelRow, ModelRow } from "./records.js";
export { modelsRoutes } from "../trpc/routes/models.js";

/** 模型目录：`app.models` 与 `models.*` 路由。 */
export class ModelsPlugin implements Plugin {
  readonly id = "models";

  install(app: App): void {
    app.models = new Models(app);

    app.routes.push(modelsRoutes);
  }

  uninstall(app: App): void {
    app.models = undefined;
  }
}
