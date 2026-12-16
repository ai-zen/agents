/**
 * 配置面的十二条写口（加一读）：整份读、端点增改删、模型增改删与恢复出厂（文本、图片各四笔）。
 *
 * 名字照旧版线上那一组 —— 旧版挂在 `modules/api/config.ts` 的 `config` 路由器下面，所以线上就叫
 * `config.get` / `config.endpoints.create|update|delete` / `config.models.create|update|delete|reset` /
 * `config.imageModels.create|update|delete|reset`。形状也照旧版（`config.ts:23-52`）：入参是那几格、
 * 出参一律 **`{ config }`** —— 客户端拿到的是改完之后的整份配置，不必自己把补丁叠到手里那份快照上
 * （叠法一旦漏掉一格 —— 比如删端点时连带清掉的默认项 —— 界面就安静地显示旧值）。
 *
 * **偏好那十格不在这里**（`TRD.md` §18.7）：语言、自动起名、工具输出上限、两个中断策略与五个默认项
 * 都是设置，走 `settings.get` / `settings.set`。这一组原本还有 `config.update` 与
 * `config.defaults.update` 两条，客户端改调 `settings.set` 之后整条退场（表上摘掉名字、快照重刷）。
 *
 * **第二期 2a（2026-12-16）之后**：这十二条的内部改走 `Store` 那三组（库里只放用户自建的与覆盖出厂
 * 的；出厂那几条在代码里 —— `models/catalog.ts` 把两份合成一份），`config.json` 里那三个数组不再读
 * 也不再写。名字**这一段先留着**（客户端那一侧还没换到 `models.*`，换了之后 2c 才摘旧名）。
 *
 * 这里只做三件事：把入参摊给规则那两份（`config/endpoints.ts` 与 `config/models.ts` 算「合不合法、
 * 下一份长什么样」）、把结果交给 `models/catalog.ts` 落到库与设置里、把新的清单交回去。出厂那几条
 * 删不掉（`assertNotFactoryRow`）：它们在代码里，库里没有那一行。
 *
 * 口径一条：**不可改的格与不存在的 id 各给一句能读懂的话** —— `id` 是模型的引用目标
 * （`endpoint-id-immutable`），不存在的 id 是 `endpoint-missing`，端点还挂着东西是 `endpoint-in-use`；
 * 模型那八笔的业务码全在 `config/models.ts` 里（`model-exists` / `model-on-catalog-endpoint` /
 * `model-reasoning-level-unknown` / `image-model-factory-managed` 这些），一句话一条，不在这里再列一遍。
 *
 * 默认项五格的**引用校验**（「指的那一条在不在」）不在这里：那五格是设置，判据随写口走
 * （`settings/procedures.ts`，`TRD.md` §18.4）。
 */
import { z } from "zod";

import { borrowedSchema, procedure, type HandlersOf } from "../link/Procedures.js";
import type { App } from "../app/App.js";
import { emitFact } from "../app/events.js";
import {
  assertNotFactoryRow,
  catalogDocument,
  listEndpoints,
  listImageModels,
  listModels,
  writeCatalog,
} from "../models/catalog.js";
import { createEndpoint, removeEndpoint, updateEndpoint } from "./endpoints.js";
import {
  createImageModel,
  createModel,
  removeImageModel,
  removeModel,
  resetImageModel,
  resetModel,
  updateImageModel,
  updateModel,
} from "./models.js";

/**
 * 出参一律是这一格，与 `get` 里那一格同名同形：改完之后的整份 `config.json`。
 *
 * 形状用借来的（`borrowedSchema`）：文档的字段在 `app/seed.ts` 的 `FactoryConfigDocument` 那一处声明，
 * 这里不抄第二份 —— 抄一份的代价是抄漏一格不报错，只让客户端安静地少一个字段
 * （旧版 `config.ts:23` 的 `z.custom<AppConfig>()` 是同一个先例）。
 */
const configResult = z.object({ config: borrowedSchema<Record<string, unknown>>() });

/** 动一个已经存在的东西（端点 / 模型 / 图片模型）时，入参只需要它的 id */
const idInput = z.object({ id: z.string() });

/**
 * 新建一条模型时入参就是那一条本身（旧版 `config.ts:146` 的 `z.custom<ModelDefinition>()`）。
 * 形状借给文档那一处声明（`app/seed.ts` 的 `FactoryModelDocument` / `FactoryImageModelDocument`），
 * 这里不抄第二份 —— 抄一份的代价是抄漏一格不报错，只让人以为那一格不合法。
 *
 * 字段级校验在 `config/models.ts` 里：id 必须给且非空、端点得是用户自己的、档位得内核认得。
 */
const modelInput = z.object({ model: borrowedSchema<Record<string, unknown>>() });

/**
 * 改一条模型时入参是 id 加那几格变化（旧版 `Partial<Omit<ModelDefinition, "id">>`）。
 * `id` 不在可改的那几格里 —— 线上这一层不拦（那是一条类型约束），`config/models.ts` 在运行期拒。
 */
const modelChangeInput = z.object({
  id: z.string(),
  change: borrowedSchema<Record<string, unknown>>(),
});

export const configProcedures = {
  /**
   * 整份配置。一次取回，分几次取中间可能夹进另一处改动，界面于是显示出自相矛盾的两半。
   * 读的是内存里那一份（`Config.read()`）：它由 `reload()` 与 `patch()` 维护，与盘上那份是同一份。
   */
  "config.get": procedure({ kind: "query", input: z.void(), output: configResult }),

  "config.endpoints.create": procedure({
    kind: "mutation",
    input: z.object({ endpoint: borrowedSchema<Record<string, unknown>>() }),
    output: configResult,
  }),

  "config.endpoints.update": procedure({
    kind: "mutation",
    input: z.object({ id: z.string(), change: borrowedSchema<Record<string, unknown>>() }),
    output: configResult,
  }),

  "config.endpoints.delete": procedure({
    kind: "mutation",
    input: idInput,
    output: configResult,
  }),

  /**
   * 文本模型那四笔（`config/models.ts`）。出厂端点上的模型不许增、改、删（`model-on-catalog-endpoint`）；
   * 用户自建的那条不属出厂清单，`reset` 拒（`model-not-in-catalog`）。
   */
  "config.models.create": procedure({
    kind: "mutation",
    input: modelInput,
    output: configResult,
  }),

  "config.models.update": procedure({
    kind: "mutation",
    input: modelChangeInput,
    output: configResult,
  }),

  "config.models.delete": procedure({
    kind: "mutation",
    input: idInput,
    output: configResult,
  }),

  /** 恢复出厂：换回出厂清单里同 id 的那一条（整条换），并重新归入托管 */
  "config.models.reset": procedure({
    kind: "mutation",
    input: idInput,
    output: configResult,
  }),

  /**
   * 图片模型那四笔（`config/models.ts`）。归属看行（`custom`）：出厂那几条不许删，改了就是用户的，
   * `reset` 把 `custom` 置回 `false` 交还托管。
   */
  "config.imageModels.create": procedure({
    kind: "mutation",
    input: modelInput,
    output: configResult,
  }),

  "config.imageModels.update": procedure({
    kind: "mutation",
    input: modelChangeInput,
    output: configResult,
  }),

  "config.imageModels.delete": procedure({
    kind: "mutation",
    input: idInput,
    output: configResult,
  }),

  "config.imageModels.reset": procedure({
    kind: "mutation",
    input: idInput,
    output: configResult,
  }),
} as const;

export function configHandlers(app: App): HandlersOf<typeof configProcedures> {
  return {
    // 这一条只交清单：三份实体（端点 / 文本模型 / 图片模型）合成出来了的那一份。偏好那十格不在这里
    // （`settings.get` 交）；`config.json` 里那三个数组是旧位置，已经不读了。
    "config.get": () => ({ config: configSnapshot(app) }),

    "config.endpoints.create": async ({ endpoint }) => {
      await writeCatalog(app, createEndpoint(catalogDocument(app), endpoint));
      return { config: configSnapshot(app) };
    },

    "config.endpoints.update": async ({ id, change }) => {
      await writeCatalog(app, updateEndpoint(catalogDocument(app), id, change));
      return { config: configSnapshot(app) };
    },

    "config.endpoints.delete": async ({ id }) => {
      assertNotFactoryRow(app.seed.config, "endpoints", id);
      await writeCatalog(app, removeEndpoint(catalogDocument(app), id));
      return { config: configSnapshot(app) };
    },

    // 模型那八笔：规则在 `config/models.ts`（归属、id 不可改、端点得在、档位得内核认得），落库与落设置
    // 在 `models/catalog.ts`。其中六笔要出厂那一份（归属与几处默认项回落）：从注入的 `app.seed.config`
    // 取 —— 恢复出厂换回去的就是它，不是 sdk 里某个常量。
    "config.models.create": async ({ model }) => {
      await writeCatalog(app, createModel(app.seed.config, catalogDocument(app), model));
      return { config: configSnapshot(app) };
    },

    "config.models.update": async ({ id, change }) => {
      await writeCatalog(app, updateModel(app.seed.config, catalogDocument(app), id, change));
      return { config: configSnapshot(app) };
    },

    "config.models.delete": async ({ id }) => {
      assertNotFactoryRow(app.seed.config, "models", id);
      await writeCatalog(app, removeModel(app.seed.config, catalogDocument(app), id));
      return { config: configSnapshot(app) };
    },

    "config.models.reset": async ({ id }) => {
      await writeCatalog(app, resetModel(app.seed.config, catalogDocument(app), id));
      return { config: configSnapshot(app) };
    },

    "config.imageModels.create": async ({ model }) => {
      await writeCatalog(app, createImageModel(catalogDocument(app), model));
      return { config: configSnapshot(app) };
    },

    "config.imageModels.update": async ({ id, change }) => {
      await writeCatalog(app, updateImageModel(catalogDocument(app), id, change));
      return { config: configSnapshot(app) };
    },

    "config.imageModels.delete": async ({ id }) => {
      assertNotFactoryRow(app.seed.config, "imageModels", id);
      await writeCatalog(app, removeImageModel(app.seed.config, catalogDocument(app), id));
      return { config: configSnapshot(app) };
    },

    "config.imageModels.reset": async ({ id }) => {
      await writeCatalog(app, resetImageModel(app.seed.config, catalogDocument(app), id));
      return { config: configSnapshot(app) };
    },
  };
}

/**
 * `config.get` 与那十二条写口交回的那一份（**过渡**，2c 随旧名一起退场）：`config.json` 那一份文档加
 * 上三份合成出来的清单。
 *
 * 三份清单盖住文档里那三个旧数组 —— 那一份真正的清单是出厂（代码里）与库里那几条合成的，文档里那
 * 三个数组已经没人读了。客户端的 `parseConfigDocument` 读的还是这三个名字。
 */
function configSnapshot(app: App): Record<string, unknown> {
  return {
    ...app.config.read(),
    endpoints: [...listEndpoints(app)],
    models: [...listModels(app)],
    imageModels: [...listImageModels(app)],
  };
}
