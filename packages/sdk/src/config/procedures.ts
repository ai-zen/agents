/**
 * 配置面的十四条写口（加一读）：整份读、全局五格、默认项五格、端点增改删、模型增改删与恢复出厂
 * （文本、图片各四笔）。
 *
 * 名字照旧版线上那一组 —— 旧版挂在 `modules/api/config.ts` 的 `config` 路由器下面，所以线上就叫
 * `config.get` / `config.update` / `config.defaults.update` / `config.endpoints.create|update|delete` /
 * `config.models.create|update|delete|reset` / `config.imageModels.create|update|delete|reset`。
 * 形状也照旧版（`config.ts:23-52`）：入参是那几格、出参一律 **`{ config }`** —— 客户端拿到的是改完
 * 之后的整份配置，不必自己把补丁叠到手里那份快照上（叠法一旦漏掉一格 —— 比如删端点时连带清掉的
 * 默认项 —— 界面就安静地显示旧值）。
 *
 * 这里只做三件事：把入参摊成一份补丁、在写之前把**引用**校验掉（默认项指向的那条在不在）、把
 * 端点那三笔交给 `config/endpoints.ts`、模型那八笔交给 `config/models.ts`。落盘只有一处
 * （`Config.patch()`）：归一化、与磁盘合并、临时文件 + rename、重读，四件事都在它那里做完。
 *
 * 两条口径写在这里，因为它们是这一组共同的：
 *
 * - **`null` 与 `undefined` 在入参上是两件事**：默认项那五格给 `null` 是清空（落进补丁是
 *   `undefined`，文件里那一格于是消失），不给是「这次不动它」。全局那五格只收「给了的那几格」——
 *   `{ maxToolOutput: undefined }` 合并进去会把这一格从配置里抹掉，而调用方只是没提它。
 * - **不可改的格与不存在的 id 各给一句能读懂的话**：`id` 是模型的引用目标（`endpoint-id-immutable`），
 *   不存在的 id 是 `endpoint-missing`，端点还挂着东西是 `endpoint-in-use`，模型 / 图片模型 / 定义
 *   不存在是各自那一句。分类只有七档（`shared/hostError.ts`），旧版的 `conflict` 在本仓落在
 *   `invalid-params` 上 —— 业务码仍然分得开是哪一个原因。模型那八笔的业务码全在
 *   `config/models.ts` 里（`model-exists` / `model-on-catalog-endpoint` / `model-reasoning-level-unknown` /
 *   `image-model-factory-managed` 这些），一句话一条，不在这里再列一遍。
 */
import { z } from "zod";

import { borrowedSchema, procedure, type HandlersOf } from "../link/Procedures.js";
import type { App } from "../app/App.js";
import { emitFact } from "../app/events.js";
import { asArray, asRecord, textOf } from "../app/document.js";
import { HostError } from "../link/hostError.js";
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

/**
 * 默认项五格：给了 `null` 就是清空（`string | null` 与 `undefined` 在入参上分得开）。
 *
 * 赋值时校验引用（`setDefaults`）：指着一个不存在的 AgentDefinition / 模型，下一次新建会话会在解析
 * 模型那一步失败，而界面上看不出原因。清空不校验 —— 清空之后没有指向，也就没有指错。
 */
const defaultsInput = z.object({
  defaultAgent: z.string().nullable().optional(),
  defaultModel: z.string().nullable().optional(),
  defaultMigrationModel: z.string().nullable().optional(),
  defaultImageModel: z.string().nullable().optional(),
  namingModel: z.string().nullable().optional(),
});

/**
 * 全局那几格：语言、自动命名开关、工具输出上限、中断策略两项。
 *
 * 取值就是文档里的那几种联合类型：写错了要在边界上被拒，而不是写进文件之后由 `normalizeConfig`
 * 在下次启动时静默补成出厂值 —— 那时用户以为改成功了。语言尤其如此：这里放过一个 `fr`，宿主那一侧
 * 会一直按缺省语言回落，而界面上写着「已保存」。`autoTitle` 只收布尔：写进一个 `"false"` 字符串，
 * 自动命名那一侧只能把它当真值读。
 *
 * `maxToolOutput` 与旧版同一形状（`z.number()`，不设上下限）：上限这一格今天只有「现读、超了按保护
 * 策略处置」一个用法，写一个不合常识的数不构成错配置。写坏了（负数、零）读的那一侧会按出厂值算
 * （`Config.ts` 的 `positiveOf`）。
 */
const globalInput = z.object({
  language: z.enum(["en", "zh"]).optional(),
  autoTitle: z.boolean().optional(),
  maxToolOutput: z.number().optional(),
  abortedMessageStrategy: z.enum(["drop", "keep"]).optional(),
  abortedToolRoundStrategy: z.enum(["drop", "fill"]).optional(),
});

export const configProcedures = {
  /**
   * 整份配置。一次取回，分几次取中间可能夹进另一处改动，界面于是显示出自相矛盾的两半。
   * 读的是内存里那一份（`Config.read()`）：它由 `reload()` 与 `patch()` 维护，与盘上那份是同一份。
   */
  "config.get": procedure({ kind: "query", input: z.void(), output: configResult }),

  /**
   * 全局那几格。写完不重建任何会话：`maxToolOutput` 由每一把工具在调用那一刻现读
   * （`Config.maxToolOutput`），自动起名那一格由起名那条路现读（`Config.autoTitle`，判据在
   * `session/title.ts` 的 `due()`）；写完之后下一次就是新值。`language` 今天在宿主这一侧没有读者
   * （`Config.language` 一个调用者都没有，宿主不产任何按语言分岔的文案），写完只是落进文件、
   * 从 `config.get` 出去。
   *
   * 中断策略两项是例外，写完要显式刷一次活物（`Sessions.applyInterruptStrategies()`，处理函数里
   * 那一行）：它们的消费方不是「每次调用现读配置」的一处，而是执行体身上那三格
   * （`AgentContext.abortedMessageStrategy` / `abortedToolRoundStrategy` / `abortedToolRoundReason`），
   * 由造执行体那一刻赋一次（`session/Session.ts` 的 `new Agent({...})`）。不刷的话，已经开着的那几段
   * 仍按旧值跑，直到它们被关掉重开 —— 而用户改的是「下一轮中断怎么办」，他手里这一段正是那一段。
   * 旧版为此在写完之后走了同一手（`reference/agents/packages/host/src/modules/api/config.ts:121`
   * 那一句、`:297-315` 的 `applyInterruptStrategies`）。
   */
  "config.update": procedure({ kind: "mutation", input: globalInput, output: configResult }),

  /** 默认项五格（见 `defaultsInput`）。五格逐个校验引用，最后一次写盘：分五次写会写五次盘。 */
  "config.defaults.update": procedure({
    kind: "mutation",
    input: defaultsInput,
    output: configResult,
  }),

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
    // 过渡（施工单第 A 段）：客户端还在调这两条，它们内部改成读/写设置对象（`app.settings`）。
    // 跟着它们一起过渡的还有 `config.get` 里的偏好那几格（见 `settingsOverlay`）。
    "config.get": () => ({ config: { ...app.config.read(), ...settingsOverlay(app) } }),

    "config.update": async (input) => {
      // 只把「给出来的那几格」写下去（`undefined` 是「没提它」，不是「抹掉它」）。
      // 一格一笔：设置那一域一次写一格（`TRD.md` §18.4），这五格在那边都是登记里那一格
      for (const [key, value] of globalWrites(input)) await app.settings.write(key, value);
      // 中断策略两项写完就地刷活物（旧版 config.ts:121 那一句 applyInterruptStrategies）：
      // 新值要落在已经在跑的那几段上，不是等下次唤醒 —— 理由见 Sessions.applyInterruptStrategies。
      // 不给这两格时也走一遍：取值没变，赋回去的是同一个值（旧版同样无条件调用）。
      await app.sessions.applyInterruptStrategies();
      emitFact(app.events, { name: "config.changed", configFile: app.paths.settingsFile });
      return { config: { ...app.config.read(), ...settingsOverlay(app) } };
    },

    "config.defaults.update": async (input) => {
      // 五格逐个校验引用，再逐格写（旧版是最后一次写盘）：清空（`null`）不校验 —— 清空之后没有指向，
      // 也就没有指错
      for (const one of defaultsWrites(app, input)) {
        if (one.value === null) await app.settings.reset(one.key);
        else await app.settings.write(one.key, one.value);
      }
      emitFact(app.events, { name: "config.changed", configFile: app.paths.settingsFile });
      return { config: { ...app.config.read(), ...settingsOverlay(app) } };
    },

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
 * `config.changed`。这一层那十四条写口、以及 `definition/procedures.ts` 里「删掉的那条定义正是默认
 * 助手、顺手清 `defaultAgent`」那一条，都从这里出去，于是「配置变了」只有一处发点（`§1.2`）。
 *
 * 判据是「同一份 `config.json` 被改了」，不是「从哪个域发起」：定义面那一笔改的是同一份文件。
 *
 * 为什么不放在 `Config.patch()` 里：`Config` 构造时只拿得到那一份文件（`new Config(file)`），根上
 * 这几格（路径、总线）它一个都没有，也不该为了这一声把根塞进去 —— 那是把「谁在观察」塞进
 * 「怎么存」。
 *
 * 载荷只给那一份文件的路径，不复述改了什么：这一层收到的补丁有整份文档的（模型那八笔），也有
 * 几格的（`config.update`），映回「哪几格变了」要另读一次改动前后的两份，而真正要新值的人走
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
 * 过渡（施工单第 A 段）：把设置里那几格摊回 `config.get` 交回的那一份。
 *
 * 客户端今天读的仍是 `config.*`，而偏好那几格的真值已在 `settings.json`（`config.json` 里那几个旧位置
 * 不读了）。这一层只负责让它看到同一个数：覆盖后的值，没指的格不出现（与旧那一份里它不在同一个样）。
 * 第二期客户端改调 `settings.*` 之后，这一条与 `settingsOverlay` 一起退场。
 */
function settingsOverlay(app: App): Record<string, unknown> {
  const overlay: Record<string, unknown> = {};
  for (const row of app.settings.rows()) {
    if (row.value === null || row.value === undefined) continue;
    overlay[row.key] = row.value;
  }
  return overlay;
}

/**
 * 过渡（施工单第 A 段）：端点与模型那几笔要**看**到的默认项（删一条时顺手清指着它的那一格、
 * 新端点带上钥匙时把首要模型设成默认）。那几格现在住在设置里，所以看的那一份把设置摊到文档上
 * —— 与 `config.get` 交回的那一份同一个形状。
 */
function knownConfig(app: App): Record<string, unknown> {
  return { ...app.config.read(), ...settingsOverlay(app) };
}

/** 那几笔默认项在补丁里的名字：它们现在写在设置里，不在 `config.json` 上 */
const DEFAULT_KEYS = [
  "defaultModel",
  "defaultImageModel",
  "defaultMigrationModel",
  "namingModel",
  "defaultAgent",
] as const;

/**
 * 写一笔端点 / 模型的补丁（过渡）：补丁里落在那五个默认项上的那几格改走设置（`string` 是写，其余是清），
 * 剩下的照旧走 `Config.patch()`。
 *
 * 不这么分两头的话，删一条模型顺手写进 `config.json` 的那一格就落在没人读的旧位置上了 —— 设置里那个
 * 默认项依旧指着一条已经不在的模型，下一次建会话才在解析模型那一步失败。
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
  if (writes.length > 0) {
    emitFact(app.events, { name: "config.changed", configFile: app.paths.settingsFile });
  }
  return knownConfig(app);
}

/** `config.update` 那五格里给出来的（旧版摊成一笔补丁，如今是一格一笔） */
function globalWrites(input: z.infer<typeof globalInput>): readonly (readonly [string, unknown])[] {
  const writes: (readonly [string, unknown])[] = [];
  if (input.language !== undefined) writes.push(["language", input.language]);
  if (input.autoTitle !== undefined) writes.push(["autoTitle", input.autoTitle]);
  if (input.maxToolOutput !== undefined) writes.push(["maxToolOutput", input.maxToolOutput]);
  if (input.abortedMessageStrategy !== undefined) {
    writes.push(["abortedMessageStrategy", input.abortedMessageStrategy]);
  }
  if (input.abortedToolRoundStrategy !== undefined) {
    writes.push(["abortedToolRoundStrategy", input.abortedToolRoundStrategy]);
  }
  return writes;
}

type DefaultsInput = z.infer<typeof defaultsInput>;

/**
 * 把五格默认项里「给出来的」那一格算成一笔写（旧版 `config.ts:213-241` 的 `setDefaults`）。
 *
 * 每一格各自「校验引用 → 交回 `null`（清空那一格）或原值」：引用校验是这一次写入的处境，不是那一格的
 * 性质（`TRD.md` §18.4），所以它在写口这一层、不在登记里。
 */
function defaultsWrites(
  app: App,
  input: DefaultsInput,
): readonly { readonly key: string; readonly value: unknown }[] {
  const document = app.config.read();
  const writes: { key: string; value: unknown }[] = [];

  if (input.defaultAgent !== undefined) {
    if (input.defaultAgent !== null) assertAgentDefinition(app, input.defaultAgent);
    writes.push({ key: "defaultAgent", value: input.defaultAgent });
  }

  if (input.defaultModel !== undefined) {
    if (input.defaultModel !== null) assertModel(document, input.defaultModel);
    writes.push({ key: "defaultModel", value: input.defaultModel });
  }

  if (input.defaultMigrationModel !== undefined) {
    if (input.defaultMigrationModel !== null) assertModel(document, input.defaultMigrationModel);
    writes.push({ key: "defaultMigrationModel", value: input.defaultMigrationModel });
  }

  if (input.namingModel !== undefined) {
    if (input.namingModel !== null) assertModel(document, input.namingModel);
    writes.push({ key: "namingModel", value: input.namingModel });
  }

  if (input.defaultImageModel !== undefined) {
    if (input.defaultImageModel !== null) assertImageModel(document, input.defaultImageModel);
    writes.push({ key: "defaultImageModel", value: input.defaultImageModel });
  }

  return writes;
}

/** 指着一个不存在的模型：下一次建会话会在解析模型那一步失败，而界面上看不出原因 */
function assertModel(document: Record<string, unknown>, id: string): void {
  if (hasId(document.models, id)) return;
  throw new HostError(
    "invalid-params",
    "default-model-missing",
    `配置里没有 id 为「${id}」的模型`,
    { entity: "model", modelId: id },
  );
}

/** 图片模型同一条判据（`imageModels` 整格缺席时按空表算） */
function assertImageModel(document: Record<string, unknown>, id: string): void {
  if (hasId(document.imageModels, id)) return;
  throw new HostError(
    "invalid-params",
    "default-image-model-missing",
    `配置里没有 id 为「${id}」的图片模型`,
    { entity: "imageModel", imageModelId: id },
  );
}

/**
 * 指着一个不存在的 AgentDefinition：`default.agents` 那一组是下一片的事，定义的清单今天在
 * `App.definitions`（`agents/*.json`，启动时读过一遍）。它缺席（数据根上没有那一份定义）也算不存在 ——
 * 写一个指不到定义的默认项，用户开界面时会看到「默认助手」那一格是空的。
 */
function assertAgentDefinition(app: App, id: string): void {
  if (app.definitions.list().some((definition) => definition.id === id)) return;
  throw new HostError(
    "invalid-params",
    "default-agent-missing",
    `这份数据根上没有助手定义「${id}」（agents/${id}.json）`,
    { entity: "agentDefinition", agentDefinitionId: id },
  );
}

/** 那一格里有没有这个 id（不是数组时按空表算，与 `Config.reload()` 同一判据） */
function hasId(value: unknown, id: string): boolean {
  return asArray(value).some((row) => textOf(asRecord(row).id) === id);
}
