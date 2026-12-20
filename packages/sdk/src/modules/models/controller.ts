import { z } from "zod";

import { createEndpoint, removeEndpoint, updateEndpoint } from "./endpointWrites.js";
import {
  createImageModel,
  createModel,
  removeImageModel,
  removeModel,
  resetImageModel,
  resetModel,
  updateImageModel,
  updateModel,
} from "./modelWrites.js";
import { mutation, query, borrowedSchema, type Controller } from "../../app/controller.js";
import {
  assertNotFactoryRow,
  catalogDocument,
  listEndpoints,
  listImageModels,
  listModels,
  redirectProjectDefaults,
  writeCatalog,
} from "./catalog.js";

const rowList = z.array(borrowedSchema<Record<string, unknown>>());

const endpointsResult = z.object({ endpoints: rowList });
const modelsResult = z.object({ models: rowList });
const imageModelsResult = z.object({ imageModels: rowList });

const idInput = z.object({ id: z.string() });
const endpointInput = z.object({ endpoint: borrowedSchema<Record<string, unknown>>() });
const endpointChangeInput = z.object({
  id: z.string(),
  change: borrowedSchema<Record<string, unknown>>(),
});
const modelInput = z.object({ model: borrowedSchema<Record<string, unknown>>() });
const modelChangeInput = z.object({
  id: z.string(),
  change: borrowedSchema<Record<string, unknown>>(),
});

export const modelsController = {
  "models.endpoints.list": query(z.void(), endpointsResult, (_input, { app }) => ({
    endpoints: [...listEndpoints(app)],
  })),
  "models.endpoints.create": mutation(
    endpointInput,
    endpointsResult,
    async ({ endpoint }, { app }) => {
      await writeCatalog(app, createEndpoint(catalogDocument(app), endpoint));
      return { endpoints: [...listEndpoints(app)] };
    },
  ),
  "models.endpoints.update": mutation(
    endpointChangeInput,
    endpointsResult,
    async ({ id, change }, { app }) => {
      await writeCatalog(app, updateEndpoint(catalogDocument(app), id, change));
      return { endpoints: [...listEndpoints(app)] };
    },
  ),
  "models.endpoints.delete": mutation(idInput, endpointsResult, async ({ id }, { app }) => {
    assertNotFactoryRow(app.seed.config, "endpoints", id);
    await writeCatalog(app, removeEndpoint(catalogDocument(app), id));
    return { endpoints: [...listEndpoints(app)] };
  }),
  "models.text.list": query(z.void(), modelsResult, (_input, { app }) => ({
    models: [...listModels(app)],
  })),
  "models.text.create": mutation(modelInput, modelsResult, async ({ model }, { app }) => {
    await writeCatalog(app, createModel(app.seed.config, catalogDocument(app), model));
    return { models: [...listModels(app)] };
  }),
  "models.text.update": mutation(
    modelChangeInput,
    modelsResult,
    async ({ id, change }, { app }) => {
      await writeCatalog(app, updateModel(app.seed.config, catalogDocument(app), id, change));
      return { models: [...listModels(app)] };
    },
  ),
  "models.text.delete": mutation(idInput, modelsResult, async ({ id }, { app }) => {
    assertNotFactoryRow(app.seed.config, "models", id);

    await redirectProjectDefaults(app, (document) => removeModel(app.seed.config, document, id));
    await writeCatalog(app, removeModel(app.seed.config, catalogDocument(app), id));
    return { models: [...listModels(app)] };
  }),
  "models.text.reset": mutation(idInput, modelsResult, async ({ id }, { app }) => {
    await writeCatalog(app, resetModel(app.seed.config, catalogDocument(app), id));
    return { models: [...listModels(app)] };
  }),
  "models.image.list": query(z.void(), imageModelsResult, (_input, { app }) => ({
    imageModels: [...listImageModels(app)],
  })),
  "models.image.create": mutation(modelInput, imageModelsResult, async ({ model }, { app }) => {
    await writeCatalog(app, createImageModel(catalogDocument(app), model));
    return { imageModels: [...listImageModels(app)] };
  }),
  "models.image.update": mutation(
    modelChangeInput,
    imageModelsResult,
    async ({ id, change }, { app }) => {
      await writeCatalog(app, updateImageModel(catalogDocument(app), id, change));
      return { imageModels: [...listImageModels(app)] };
    },
  ),
  "models.image.delete": mutation(idInput, imageModelsResult, async ({ id }, { app }) => {
    assertNotFactoryRow(app.seed.config, "imageModels", id);

    await redirectProjectDefaults(app, (document) =>
      removeImageModel(app.seed.config, document, id),
    );
    await writeCatalog(app, removeImageModel(app.seed.config, catalogDocument(app), id));
    return { imageModels: [...listImageModels(app)] };
  }),
  "models.image.reset": mutation(idInput, imageModelsResult, async ({ id }, { app }) => {
    await writeCatalog(app, resetImageModel(app.seed.config, catalogDocument(app), id));
    return { imageModels: [...listImageModels(app)] };
  }),
} as const satisfies Controller;
