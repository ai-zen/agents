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
  merged,
} from "./catalog.js";
export { ChatCompletionsModel } from "./ChatCompletionsModel.js";
export { familyNames, MODEL_FAMILIES } from "./registry.js";
export { modelById, resolveModel } from "./resolveModel.js";
export type { ModelRequest, ResolvedModel } from "./resolveModel.js";
export { endpointRowSchema, imageModelRowSchema, textModelRowSchema } from "./records.js";
export type {
  EndpointCapabilities,
  EndpointRow,
  ImageModelRow,
  TextModelRow,
  TextModelWithEndpoint,
} from "./records.js";
export { modelsRoutes } from "../trpc/routes/models.js";

/** 模型目录：`app.models` 与 `models.*` 路由。 */
export class ModelsPlugin implements Plugin {
  readonly id = "models";

  async install(app: App): Promise<void> {
    const models = new Models(app);
    app.models = models;
    await models.reload();

    app.routes.push(modelsRoutes);
  }
}
