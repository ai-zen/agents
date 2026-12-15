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
 * 这里只做三件事：把入参摊成一份补丁、把端点那三笔交给 `config/endpoints.ts`、模型那八笔交给
 * `config/models.ts`。落盘只有一处（`Config.patch()`）：归一化、与磁盘合并、临时文件 + rename、重读，
 * 四件事都在它那里做完。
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
    // 偏好那十格不在这里（`settings.get` / `settings.set` 交回那一份）：这一条只交 `config.json`
    // 里那几份实体数据（端点 / 模型 / 图片模型）与它们的次序
    "config.get": () => ({ config: app.config.read() }),

    "config.endpoints.create": async ({ endpoint }) => ({
      config: await writeEntity(app, createEndpoint(knownConfig(app), endpoint)),
    }),

    "config.endpoints.update": async ({ id, change }) => ({
      config: await writeEntity(app, updateEndpoint(knownConfig(app), id, change)),
    }),

    "config.endpoints.delete": async ({ id }) => ({
      config: await writeEntity(app, removeEndpoint(knownConfig(app), id)),
    }),

    // 模型那八笔：补丁由 `config/models.ts` 算，写盘仍然只有 `Config.patch()` 那一处。
    // 每一次都现读一份文档当基（`app.config.read()` 交回的是副本），与端点那三笔同一条口径。
    // 其中六笔还要出厂那一份（目录端点、出厂图片模型、几处默认项回落）：那一格从注入的
    // `app.seed.config` 取 —— 恢复出厂换回去的就是它，不是 sdk 里某个常量。新建与改那两笔不要它。
    "config.models.create": async ({ model }) => ({
      config: await writeEntity(app, createModel(app.seed.config, knownConfig(app), model)),
    }),

    "config.models.update": async ({ id, change }) => ({
      config: await writeEntity(app, updateModel(app.seed.config, knownConfig(app), id, change)),
    }),

    "config.models.delete": async ({ id }) => ({
      config: await writeEntity(app, removeModel(app.seed.config, knownConfig(app), id)),
    }),

    "config.models.reset": async ({ id }) => ({
      config: await writeEntity(app, resetModel(app.seed.config, knownConfig(app), id)),
    }),

    "config.imageModels.create": async ({ model }) => ({
      config: await writeEntity(app, createImageModel(knownConfig(app), model)),
    }),

    "config.imageModels.update": async ({ id, change }) => ({
      config: await writeEntity(app, updateImageModel(knownConfig(app), id, change)),
    }),

    "config.imageModels.delete": async ({ id }) => ({
      config: await writeEntity(app, removeImageModel(app.seed.config, knownConfig(app), id)),
    }),

    "config.imageModels.reset": async ({ id }) => ({
      config: await writeEntity(app, resetImageModel(app.seed.config, knownConfig(app), id)),
    }),
  };
}

/**
 * 写一次配置：落盘仍然只有 `Config.patch()` 那一处，这一句是它外面那层包装 —— 写完报一条
 * `config.changed`。这一层那十二条写口（端点三笔、模型四笔、图片模型四笔、加 `writeEntity` 里那几笔）
 * 都从这里出去，于是「配置变了」只有一处发点（`§1.2`）。
 *
 * 判据是「同一份 `config.json` 被改了」：偏好那几格改在 `settings.json` 上，不走这一处（`settings.set`
 * 不发这一声 —— 今天一个监听都没有，而「改设置」那一路与「改实体」这一路是两件事）。
 *
 * 为什么不放在 `Config.patch()` 里：`Config` 构造时只拿得到那一份文件（`new Config(file)`），根上
 * 这几格（路径、总线）它一个都没有，也不该为了这一声把根塞进去 —— 那是把「谁在观察」塞进
 * 「怎么存」。
 *
 * 载荷只给那一份文件的路径，不复述改了什么：这一层收到的补丁有整份文档的（模型那八笔），也有
 * 几格的（端点那三笔），映回「哪几格变了」要另读一次改动前后的两份，而真正要新值的人走
 * `config.get`（它交回的永远是改完之后的整份）。
 */
export async function writeConfig(
  app: App,
  change: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const config = await app.config.patch(change);
  emitFact(app.events, { name: "config.changed", configFile: app.paths.configFile });
  return config;
}

/**
 * 端点与模型那几笔要**看**到的那一份文档：`config.json` 里那几份实体数据，加上设置里那几格现在的值。
 *
 * 为什么要把设置摊上来：删一条模型（或端点）时「指着它的默认项要不要跟着清、改指哪一条」是靠读那
 * 几格判定的（`config/models.ts` 的 `removeModel` / `removeImageModel`、`config/endpoints.ts` 的
 * `firstKeyDefaultModel`），而它们现在住在 `settings.json` —— `config.json` 里那几个旧位置没人读，
 * 摊不上来的话判据看的是死数据，删完一条模型那个默认项还指着它（到下一次建会话才在解析模型那一步
 * 失败）。摊上来的键名与旧位置同名，因为那几个函数读的就是这些名字。
 */
function knownConfig(app: App): Record<string, unknown> {
  const document = app.config.read();
  for (const row of app.settings.rows()) {
    if (row.value === null || row.value === undefined) continue;
    document[row.key] = row.value;
  }
  return document;
}

/** 那几格默认项在补丁里的名字：它们写在设置里，不在 `config.json` 上 */
const DEFAULT_KEYS = [
  "defaultModel",
  "defaultImageModel",
  "defaultMigrationModel",
  "namingModel",
  "defaultAgent",
] as const;

/**
 * 写一笔端点 / 模型的补丁：补丁里落在那五个默认项上的那几格改走设置（`string` 是写，其余是清），
 * 剩下的照旧走 `Config.patch()`。
 *
 * 不这么分两头的话，删一条模型顺手写进 `config.json` 的那一格就落在没人读的旧位置上了 —— 设置里那个
 * 默认项依旧指着一条已经不在的模型。第二期模型那一域搬进 `Store` 之后，这一段跟着 `config/models.ts`
 * 那几笔一起走。
 */
async function writeEntity(app: App, patch: Record<string, unknown>): Promise<Record<string, unknown>> {
  const rest: Record<string, unknown> = { ...patch };
  const writes: { readonly key: string; readonly value: unknown }[] = [];
  for (const key of DEFAULT_KEYS) {
    if (!(key in rest)) continue;
    writes.push({ key, value: rest[key] });
    delete rest[key];
  }

  if (Object.keys(rest).length > 0) await writeConfig(app, rest);
  for (const one of writes) {
    if (typeof one.value === "string") await app.settings.write(one.key, one.value);
    else await app.settings.reset(one.key);
  }
  return knownConfig(app);
}
