import { z } from "zod";

import type { App } from "../../app/App.js";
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
import { borrowedSchema, procedure, type HandlersOf } from "../../link/Procedures.js";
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

export const modelsProcedures = {
  "models.endpoints.list": procedure({ kind: "query", input: z.void(), output: endpointsResult }),
  "models.endpoints.create": procedure({ kind: "mutation", input: endpointInput, output: endpointsResult }),
  "models.endpoints.update": procedure({ kind: "mutation", input: endpointChangeInput, output: endpointsResult }),
  "models.endpoints.delete": procedure({ kind: "mutation", input: idInput, output: endpointsResult }),

  "models.text.list": procedure({ kind: "query", input: z.void(), output: modelsResult }),
  "models.text.create": procedure({ kind: "mutation", input: modelInput, output: modelsResult }),
  "models.text.update": procedure({ kind: "mutation", input: modelChangeInput, output: modelsResult }),
  "models.text.delete": procedure({ kind: "mutation", input: idInput, output: modelsResult }),
  "models.text.reset": procedure({ kind: "mutation", input: idInput, output: modelsResult }),

  "models.image.list": procedure({ kind: "query", input: z.void(), output: imageModelsResult }),
  "models.image.create": procedure({ kind: "mutation", input: modelInput, output: imageModelsResult }),
  "models.image.update": procedure({ kind: "mutation", input: modelChangeInput, output: imageModelsResult }),
  "models.image.delete": procedure({ kind: "mutation", input: idInput, output: imageModelsResult }),
  "models.image.reset": procedure({ kind: "mutation", input: idInput, output: imageModelsResult }),
} as const;

export function modelsHandlers(app: App): HandlersOf<typeof modelsProcedures> {
  return {
    "models.endpoints.list": () => ({ endpoints: [...listEndpoints(app)] }),

    "models.endpoints.create": async ({ endpoint }) => {
      await writeCatalog(app, createEndpoint(catalogDocument(app), endpoint));
      return { endpoints: [...listEndpoints(app)] };
    },

    "models.endpoints.update": async ({ id, change }) => {
      await writeCatalog(app, updateEndpoint(catalogDocument(app), id, change));
      return { endpoints: [...listEndpoints(app)] };
    },

    "models.endpoints.delete": async ({ id }) => {
      assertNotFactoryRow(app.seed.config, "endpoints", id);
      await writeCatalog(app, removeEndpoint(catalogDocument(app), id));
      return { endpoints: [...listEndpoints(app)] };
    },

    "models.text.list": () => ({ models: [...listModels(app)] }),

    "models.text.create": async ({ model }) => {
      await writeCatalog(app, createModel(app.seed.config, catalogDocument(app), model));
      return { models: [...listModels(app)] };
    },

    "models.text.update": async ({ id, change }) => {
      await writeCatalog(app, updateModel(app.seed.config, catalogDocument(app), id, change));
      return { models: [...listModels(app)] };
    },

    "models.text.delete": async ({ id }) => {
      assertNotFactoryRow(app.seed.config, "models", id);

      await redirectProjectDefaults(app, (document) =>
        removeModel(app.seed.config, document, id),
      );
      await writeCatalog(app, removeModel(app.seed.config, catalogDocument(app), id));
      return { models: [...listModels(app)] };
    },

    "models.text.reset": async ({ id }) => {
      await writeCatalog(app, resetModel(app.seed.config, catalogDocument(app), id));
      return { models: [...listModels(app)] };
    },

    "models.image.list": () => ({ imageModels: [...listImageModels(app)] }),

    "models.image.create": async ({ model }) => {
      await writeCatalog(app, createImageModel(catalogDocument(app), model));
      return { imageModels: [...listImageModels(app)] };
    },

    "models.image.update": async ({ id, change }) => {
      await writeCatalog(app, updateImageModel(catalogDocument(app), id, change));
      return { imageModels: [...listImageModels(app)] };
    },

    "models.image.delete": async ({ id }) => {
      assertNotFactoryRow(app.seed.config, "imageModels", id);

      await redirectProjectDefaults(app, (document) =>
        removeImageModel(app.seed.config, document, id),
      );
      await writeCatalog(app, removeImageModel(app.seed.config, catalogDocument(app), id));
      return { imageModels: [...listImageModels(app)] };
    },

    "models.image.reset": async ({ id }) => {
      await writeCatalog(app, resetImageModel(app.seed.config, catalogDocument(app), id));
      return { imageModels: [...listImageModels(app)] };
    },
  };
}
