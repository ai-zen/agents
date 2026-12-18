/**
 * 模型那一域的十四条过程（`TRD.md` §10 与 §18.6）：端点、文本模型、图片模型各一组 —— 一条列表，加上
 * 增、改、删（文本模型与图片模型另有「恢复出厂」那一条）。
 *
 * 名字照 §18.7 那张对照：`config.endpoints.*` → `models.endpoints.*`、`config.models.*` → `models.text.*`、
 * `config.imageModels.*` → `models.image.*`，另加三条列表读口（旧的那一份靠 `config.get` 一次交回三份
 * 清单，新形状每个域交自己那一份）。
 *
 * 规矩不在这里：合法性、下一份长什么样归 `models/endpointWrites.ts` 与 `models/modelWrites.ts`（那一千行是从旧版
 * 逐条搬来的）；这一层做两件事 —— 把入参摊给那两份、把算出来的结果交给 `models/catalog.ts` 落到库里
 * 与设置里。**出厂的几条删不掉**（`assertNotFactoryRow`）：它们在代码里，库里没有那一行。
 *
 * `restore`（恢复出厂）认的是「出厂清单里有这个 id」：`reset` 一把把库里那条覆盖行删掉，露回出厂那
 * 一份；自己建的那一条没有出厂可言 → 拒（`*-not-in-catalog`，旧版同一条）。
 */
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

/** 三组各交自己那一份清单（形状借用文档那一处声明，这里不抄第二份） */
const endpointsResult = z.object({ endpoints: rowList });
const modelsResult = z.object({ models: rowList });
const imageModelsResult = z.object({ imageModels: rowList });

/** 动一条已经存在的东西（端点 / 模型 / 图片模型）时，入参只需要它的 id */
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
      // 删的那一条指着它的默认项：项目那几份先算先写（规则认的是「删之前的这一份」），
      // 数据根那一份由 `writeCatalog` 写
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
      // 同上：项目那几份那一格先按同一份规则改指／清掉，再写数据根那一份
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
