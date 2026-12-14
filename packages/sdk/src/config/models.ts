/**
 * 模型那八笔写：文本模型的增、改、删、恢复出厂，图片模型的同四件。
 *
 * 规则照旧版 `reference/agents/packages/host/src/modules/config/models.ts`（`ModelService`）与
 * `imageModels.ts`（`ImageModelService`）逐条搬来，换的只是「在哪儿写」：旧版写在内存里的
 * `GeneralConfig` 上，这里交回一份**补丁**，由调用方交给 `Config.patch()` —— 写盘只有那一个入口
 * （归一化、与磁盘合并、落盘、重读都在它那里），与 `endpoints.ts` 同一个形状。
 *
 * ## 归属：文本模型看端点，图片模型看行
 *
 * 这两套判据不是两种口味，是两件不同的事（`normalize.ts` 文件头写的就是这一对）：
 *
 * - **文本模型**的事实（线上名、族、窗口、模态、档位）只有代码知道，所以出厂端点上的那些整份由
 *   代码给，用户不能增、改、删（`model-on-catalog-endpoint`）；自建端点上的模型是用户的，那种端点
 *   的模型名与窗口代码写不出来。归属记在**端点**上，不是一个能勾的标记。
 * - **图片模型**没有「代码才知道的事实」（名字、端点、默认尺寸与质量都填得出来），但它仍然值得由
 *   发版维护，所以归属记在**行**上（`custom: true`）。出厂那几条谁都不许删（删了下次启动
 *   `syncManagedConfig` 会把整份清单播回来 —— 用户看到的是「删了它自己又回来了」），改一下就归
 *   用户（改完随便删）。
 *
 * ## 每一笔写完之后必须是「同步的不动点」
 *
 * `Config.patch()` 里跑的是 `normalizeConfig`，**不跑** `syncManagedConfig`（那是启动那一步的事，
 * `bootstrap.ts` 的 `ensureConfig`）。所以这一层每写出的一份，都必须已经是「`normalizeConfig` +
 * `syncManagedConfig` 再跑一遍不会变」的那一份 —— 否则用户改一次、重启就变，而界面上不会说一句。
 * 两条具体后果写在各笔的注释里：端点入口不许指到出厂端点上去（`syncManagedConfig` 会把那一行并回
 * 代码那一份），被清空的 `defaultMigrationModel` / `defaultImageModel` 直接写成出厂默认
 * （`normalize.ts` 的 `resolveDefault` 下一次启动就会这么补）。
 *
 * ## 这里会出什么错
 *
 * 六类：id 是引用目标（撞名 / 不可改）、出厂端点上的模型不许增改删、端点不存在、档位不在内核那张
 * 封闭表里、这一条不在了、这一条不是出厂带的那一条。每一类各有一个业务码（`shared/hostError.ts` 的
 * 分类只有七档，旧版的 `conflict` 在本仓落在 `invalid-params` 上，业务码仍然分得开是哪一个原因）。
 */
import { REASONING_LEVELS } from "@ai-zen/agents-core";

import { asArray, asRecord, textOf } from "../app/document.js";
import type { FactoryConfigDocument } from "../app/seed.js";
import { HostError } from "../link/hostError.js";
import type { ConfigPatch } from "./endpoints.js";

// 六笔记账要先看出厂清单（`AppDeps.seed.config`，参数名统一叫 `factory`）：归属判据（哪几个端点是目录、
// 哪几条图片模型是出厂带的）与几处默认项回落都向**注入的那一份**对齐，不是向某个常量对齐。新建与改
// 这两笔不看它（图片模型的归属记在行上的 `custom`，不看目录），它们也就不收这一格。

/**
 * `models` / `imageModels` 那一格，按行读成对象。不是数组时按空表算（`Config.reload()` 与
 * `normalize.ts` 的同一判据：写坏的那一格在那里也是空表，三处对同一份文件给出的答案必须一样）。
 */
function rowsOf(value: unknown): readonly Record<string, unknown>[] {
  return asArray(value).map((row) => asRecord(row));
}

/** 一行的 id；没有 id 的行（写坏的那一种）不匹配任何 id，不会被误删 */
function idOf(row: Record<string, unknown>): string | undefined {
  return textOf(row.id);
}

/** 一行挂在哪个端点上 */
function endpointIdOf(row: Record<string, unknown>): string | undefined {
  return textOf(row.endpointId);
}

/**
 * 这个端点是不是出厂清单里的那一个（旧版 SDK 导出的 `isCatalogEndpoint`，本仓的定义在
 * `normalize.ts` 的 `syncedModels` 里，那边是就地拼的一个 `Set`）。
 *
 * 判据是「出厂清单里有没有这个 id」，不是一个可以勾的标记：自建端点上的文本模型是用户的。
 */
function isCatalogEndpoint(
  factory: FactoryConfigDocument,
  endpointId: string | undefined,
): boolean {
  if (endpointId === undefined) return false;
  return factory.endpoints.some((endpoint) => endpoint.id === endpointId);
}

/** 端点在这一份配置里登记过没有（有 id 没地址也算登记过：地址是另一件事，`Config.model` 管） */
function hasEndpoint(document: Record<string, unknown>, endpointId: string | undefined): boolean {
  if (endpointId === undefined) return false;
  return rowsOf(document.endpoints).some((row) => idOf(row) === endpointId);
}

/* ────────────────────────────── 文本模型 ────────────────────────────── */

/**
 * 新建一条文本模型。
 *
 * 三道门槛，照旧版 `ModelService.add`（`models.ts:37-56`）的次序：
 *
 * 1. **端点得是用户自己的**（`assertUserEndpoint`）：出厂端点上的模型由代码提供，写进去等于改一份
 *    会随发版覆盖掉的副本 —— 而且下一次启动 `syncManagedConfig` 就把它换回去了。
 * 2. **id 不许撞**：id 是默认项与会话行引用它的方式，重名之后「引用的是哪一条」变成看谁赢 —— 那种
 *    配置不报错，只是让某一段会话悄悄换了个模型。
 * 3. **写进去之后发得出去**（`assertTextModelWritable`）：端点存在、档位都是内核那张表里的。
 *
 * `primary`（一个端点最多一条）**不在这里处置**：这一位按清单里靠前的那条为准
 * （旧版 `types/index.ts:132`），收敛在 `normalizeConfig` 的那一趟（`normalize.ts` 的
 * `convergedPrimaries`）。所以在一台已经有首要模型的端点上再建一条 `primary: true`，新来的这一条会
 * 安静地失掉这一位 —— 旧版同样如此（只是那一次发生在读的一侧），两处不由这里另立一套。
 */
export function createModel(
  factory: FactoryConfigDocument,
  document: Record<string, unknown>,
  model: Record<string, unknown>,
): ConfigPatch {
  const id = textOf(model.id);
  if (id === undefined) {
    throw new HostError(
      "invalid-params",
      "model-id-missing",
      "这一条模型缺一个非空的 id：默认项与会话行都按 id 指到它，得给一个",
      { entity: "model" },
    );
  }

  const endpointId = endpointIdOf(model);
  assertUserEndpoint(factory, endpointId, "新增");

  const models = rowsOf(document.models);
  if (models.some((row) => idOf(row) === id)) {
    throw new HostError("invalid-params", "model-exists", `已经有 id 为「${id}」的模型了`, {
      entity: "model",
      modelId: id,
    });
  }

  const next: Record<string, unknown> = { ...model, id };
  assertTextModelWritable(document, next);
  return { models: [...models, next] };
}

/**
 * 改一条文本模型：`change` 里给出的那几格盖到原来那条上，其余原样留着。
 *
 * 旧版 `ModelService.update`（`models.ts:58-72`）只拦「这一条本身在出厂端点上」；这里多拦一条
 * **改指到出厂端点**（`assertUserEndpoint` 也问一遍 `change.endpointId`）。不是加新规矩，是把旧版
 * 那一格补成它自己的口径：改指到出厂端点上的那一行，下一次启动会被 `syncManagedConfig` 并回代码
 * 那一份（那一位判据只看 `endpointId` 在不在出厂清单里），于是「改完重启就没了」。自建端点之间改指
 * 照旧随便改。
 *
 * `id` 不在可改的那几格里（旧版入参类型就是 `Partial<Omit<ModelDefinition, "id">>`，这里在运行期也
 * 守住 —— 线上那一层是宽松形状，类型挡不住真发过来的一格 `id`）：改它等于让所有指着它的默认项与
 * 会话行一起改指，那不是一次「改个名字」。
 */
export function updateModel(
  factory: FactoryConfigDocument,
  document: Record<string, unknown>,
  id: string,
  change: Record<string, unknown>,
): ConfigPatch {
  const models = rowsOf(document.models);
  const found = models.find((row) => idOf(row) === id);
  if (found === undefined) throw modelNotFound(id);

  const patch: Record<string, unknown> = { ...change };
  if ("id" in patch) {
    if (textOf(patch.id) !== id) throw modelIdImmutable(id, patch.id);
    delete patch.id;
  }

  // 旧的端点与新的端点各问一遍：前者是旧版那一句「出厂端点上的模型不许改」，后者见上面那段
  assertUserEndpoint(factory, endpointIdOf(found), "修改");
  const next = { ...found, ...patch };
  assertUserEndpoint(factory, endpointIdOf(next), "改指到出厂端点上");

  assertTextModelWritable(document, next);
  return { models: models.map((row) => (idOf(row) === id ? next : row)) };
}

/**
 * 删一条文本模型。
 *
 * 出厂端点上的模型不删（旧版 `models.ts:74-79`）：它们是代码给的，删了下次启动就回来。
 *
 * 默认项那三格**当场改指**，不等下一次启动：默认项指着一个已经不在的模型，比「改指到同端点另一条」
 * 糟得多 —— 下一次建会话会在解析模型那一步失败，而界面上看不出原因。三条规则：
 *
 * - `defaultModel` / `namingModel` 改指同端点剩余的第一条，一条不剩就清掉（旧版 `redirect`）。
 *   跨端点改指不做：那等于把请求发去另一家服务商，那件事由人决定。这两格 `syncManagedConfig` 不碰
 *   （`normalize.ts` 文件头写了为什么不碰），所以清掉就是清掉 —— 五个键里少一格是稳定状态。
 * - `defaultMigrationModel` 是例外：下一次启动 `syncManagedConfig` 会给它补上出厂默认
 *   （`normalize.ts` 的 `resolveDefault`），于是「清掉」在盘上活不过一次重启。这里直接写出厂默认，
 *   写进去的就是同步之后的样子（旧版写的是空，重启之后变成出厂默认 —— 同一个终点，晚一步）。
 */
export function removeModel(
  factory: FactoryConfigDocument,
  document: Record<string, unknown>,
  id: string,
): ConfigPatch {
  const models = rowsOf(document.models);
  const removed = models.find((row) => idOf(row) === id);
  if (removed === undefined) throw modelNotFound(id);
  assertUserEndpoint(factory, endpointIdOf(removed), "删除");

  const removedEndpointId = endpointIdOf(removed);
  const remaining = models.filter((row) => idOf(row) !== id);
  // 只改指同端点的第一条剩余模型（旧版 `models.ts:81-84`）
  const replacement = remaining.find((row) => endpointIdOf(row) === removedEndpointId);
  const replacementId = replacement === undefined ? undefined : idOf(replacement);

  const patch: Record<string, unknown> = { models: remaining };
  for (const field of ["defaultModel", "namingModel"] as const) {
    if (textOf(document[field]) === id) patch[field] = replacementId;
  }
  if (textOf(document.defaultMigrationModel) === id) {
    patch.defaultMigrationModel = replacementId ?? factory.defaultMigrationModel;
  }
  return patch;
}

/**
 * 文本模型的「恢复出厂」：把这一条**整条**换回出厂清单里同 id 的那一条。
 *
 * 整条换，不是把出厂那几格叠到用户那份上（旧版 `models.ts:106-136`）：恢复出厂之后要的是「出厂长
 * 什么样」，用户此前加在这一条上的字段（自填的描述、额外参数）一并退场。
 *
 * 与旧版唯一的分歧在这一笔进门的那一判：旧版要求「这一条的端点不是出厂端点」
 * （`assertUserEndpoint(found.endpointId, "恢复出厂")`），而文本模型的归属本来就是按端点判的 ——
 * 出厂那二十七条全都落在出厂端点上、出厂端点上的模型又不许改，于是旧版那一条判据把这条路整条堵死：
 * 除了一只手改过的 `config.json`，永远没有一条「改过的出厂模型」可以恢复。这一版按它自己的道理读：
 *
 * - **这一条在出厂端点上**（正常情形，用户手改 `config.json` 之后还没重启）→ 换回代码那一份，正是
 *   「恢复出厂」要的那个东西；
 * - **这一条不在出厂端点上**（手改过的配置里，出厂 id 落在自建端点上）→ 拒。换回出厂那份等于把这一
 *   行搬到出厂端点上去，而那里的模型由代码提供：下一次启动会把它并掉（`syncManagedConfig`），写进去
 *   的东西活不过一次重启；
 * - **这一条不在出厂清单里**（用户自己加的那条）→ 拒（`model-not-in-catalog`）。旧版同一条口径
 *   （`models.ts:112-119` 的 `not_found`）：没有「出厂」可言的东西谈不上恢复；想删就删，想改就改。
 */
export function resetModel(
  factory: FactoryConfigDocument,
  document: Record<string, unknown>,
  id: string,
): ConfigPatch {
  const models = rowsOf(document.models);
  const found = models.find((row) => idOf(row) === id);
  if (found === undefined) throw modelNotFound(id);

  const definition = factory.models.find((row) => row.id === id);
  if (definition === undefined) {
    throw new HostError(
      "not-found",
      "model-not-in-catalog",
      `「${id}」不是这一版出厂带的模型：没有出厂定义可以恢复`,
      { entity: "model", modelId: id },
    );
  }

  if (endpointIdOf(found) !== definition.endpointId) {
    throw new HostError(
      "invalid-params",
      "model-reset-endpoint-mismatch",
      `模型「${id}」现在挂在端点「${endpointIdOf(found) ?? ""}」上，出厂定义把它放在「${String(definition.endpointId)}」：恢复会把它挪到一个模型由代码提供的端点上，下一次启动会再把它丢掉`,
      { entity: "model", modelId: id, endpointId: endpointIdOf(found) },
    );
  }

  // 整条换：出厂那一份是交进来的文档，拷一份再写（谁也不许拿配置去就地改它）
  const next: Record<string, unknown> = { ...definition };
  assertEndpointExists(document, definition.endpointId);
  return { models: models.map((row) => (idOf(row) === id ? next : row)) };
}

/* ────────────────────────────── 图片模型 ────────────────────────────── */

/**
 * 新建一条图片模型，并把它标成用户自有（`custom: true`）。
 *
 * 标这一位的是宿主，不是调用方（旧版 `imageModels.ts:38`）：同 id 的出厂条目已在上面被拒掉了，显式
 * 标上是为了「id 恰好与将来出厂新增的那条撞名」时不被 `syncManagedConfig` 静默接管 —— 归属是写这一
 * 笔的时候定下的，不是提交上来的那一格数据说了算。
 */
export function createImageModel(
  document: Record<string, unknown>,
  model: Record<string, unknown>,
): ConfigPatch {
  const id = textOf(model.id);
  if (id === undefined) {
    throw new HostError(
      "invalid-params",
      "image-model-id-missing",
      "这一条图片模型缺一个非空的 id：默认项按 id 指到它，得给一个",
      { entity: "imageModel" },
    );
  }

  const imageModels = rowsOf(document.imageModels);
  if (imageModels.some((row) => idOf(row) === id)) {
    throw new HostError(
      "invalid-params",
      "image-model-exists",
      `已经有 id 为「${id}」的图片模型了`,
      { entity: "imageModel", imageModelId: id },
    );
  }

  const created: Record<string, unknown> = { ...model, id, custom: true };
  assertImageEndpoint(document, created);
  return { imageModels: [...imageModels, created] };
}

/**
 * 改一条图片模型：改完这一条就是用户的（`custom: true` 在同一笔里置上，旧版
 * `imageModels.ts:57`）。
 *
 * 置这一位是「改了就归你」的兑现：出厂那几条从此不再被 `syncManagedConfig` 覆盖（`reset` 才交
 * 回去）。入参里带 `custom: false` 也照置 `true` —— 那一格说的是「这一行现在归谁」，由写这一笔的
 * 那个人定义，不由提交上来的数据定义。
 */
export function updateImageModel(
  document: Record<string, unknown>,
  id: string,
  change: Record<string, unknown>,
): ConfigPatch {
  const imageModels = rowsOf(document.imageModels);
  const found = imageModels.find((row) => idOf(row) === id);
  if (found === undefined) throw imageModelNotFound(id);

  const patch: Record<string, unknown> = { ...change };
  if ("id" in patch) {
    if (textOf(patch.id) !== id) throw imageModelIdImmutable(id, patch.id);
    delete patch.id;
  }

  const next: Record<string, unknown> = { ...found, ...patch, custom: true };
  assertImageEndpoint(document, next);
  return { imageModels: imageModels.map((row) => (idOf(row) === id ? next : row)) };
}

/**
 * 删一条图片模型。出厂带的那几条不删，除非它已经归用户（`custom: true`）。
 *
 * 为什么出厂那几条不许删（旧版 `imageModels.ts:126-140` 的 `assertNotFactoryManaged`）：那是产品
 * 上的分工 —— 出厂带的几条摆在那儿是「先用这个」，不想要就别选它；要留自己那一份就改它（改一下就
 * 归用户，改完随便删）。
 *
 * 旧版给这条禁令写的理由是「删了它下一次启动会自己回来」。**那句话只在 `imageModels` 整格缺席时
 * 成立**（`normalize.ts` 的 `syncedImageModels`：不是数组时才落在出厂三条上），正常删一条留下的是
 * 一个不含它的数组，同步照原样带回去，不会回来。不回来的代价是另一件事：`defaultImageModel` 的兜底
 * 是个**常量**（`normalize.ts` 的 `resolveDefault`），删掉了它，下一次启动那一格仍然写着那个已经不
 * 在的 id。禁令照旧版保留，理由按上面这条写 —— 一句话得对得上代码。
 *
 * `defaultImageModel` 指着它时当场改指同端点剩余的第一条，一条不剩就改指**出厂默认**（旧版写的是
 * 清空）：`syncManagedConfig` 下一次启动会给这一格补上出厂默认（同上 `resolveDefault`），写空的活
 * 不过一次重启 —— 写进去的就是同步之后的样子。
 */
export function removeImageModel(
  factory: FactoryConfigDocument,
  document: Record<string, unknown>,
  id: string,
): ConfigPatch {
  const imageModels = rowsOf(document.imageModels);
  const removed = imageModels.find((row) => idOf(row) === id);
  if (removed === undefined) throw imageModelNotFound(id);
  assertNotFactoryManaged(factory, removed);

  const removedEndpointId = endpointIdOf(removed);
  const remaining = imageModels.filter((row) => idOf(row) !== id);
  const replacement = remaining.find((row) => endpointIdOf(row) === removedEndpointId);

  const patch: Record<string, unknown> = { imageModels: remaining };
  if (textOf(document.defaultImageModel) === id) {
    patch.defaultImageModel =
      replacement === undefined ? factory.defaultImageModel : idOf(replacement);
  }
  return patch;
}

/**
 * 图片模型的「恢复出厂」：整条换回出厂清单里同 id 的那一条，并把 `custom` 置回 `false`（重新归入
 * 托管）。与文本模型那一笔同一条口径：整条换，不是把出厂那几格叠到用户那份上。
 *
 * `custom: false` 明确写出来，不留一个「缺省」让人猜（旧版 `imageModels.ts:97`）。用户自己加的那条
 * （出厂清单里没有这个 id）没有出厂可言 → 拒（`image-model-not-in-catalog`，旧版同一条口径
 * `imageModels.ts:86-93`）。
 */
export function resetImageModel(
  factory: FactoryConfigDocument,
  document: Record<string, unknown>,
  id: string,
): ConfigPatch {
  const imageModels = rowsOf(document.imageModels);
  const found = imageModels.find((row) => idOf(row) === id);
  if (found === undefined) throw imageModelNotFound(id);

  const definition = factory.imageModels.find((row) => row.id === id);
  if (definition === undefined) {
    throw new HostError(
      "not-found",
      "image-model-not-in-catalog",
      `「${id}」不是这一版出厂带的图片模型：没有出厂定义可以恢复`,
      { entity: "imageModel", imageModelId: id },
    );
  }

  const next: Record<string, unknown> = { ...definition, custom: false };
  assertImageEndpoint(document, next);
  return { imageModels: imageModels.map((row) => (idOf(row) === id ? next : row)) };
}

/* ────────────────────────────── 写之前的那几判 ────────────────────────────── */

/**
 * 出厂端点上的文本模型只能由代码给：写它等于改一份会随发版覆盖掉的副本。
 *
 * 判据是「这个端点认不认得」，不是一个可以勾的标记（旧版 `models.ts:158-175` 的
 * `assertUserEndpoint`）：自建端点（出厂清单里没有这个 id）上的模型仍然是用户的。
 */
function assertUserEndpoint(
  factory: FactoryConfigDocument,
  endpointId: string | undefined,
  action: string,
): void {
  if (!isCatalogEndpoint(factory, endpointId)) return;

  throw new HostError(
    "invalid-params",
    "model-on-catalog-endpoint",
    `端点「${String(endpointId)}」是内置目录，它上面的模型由代码提供，不能${action}`,
    { entity: "model", endpointId },
  );
}

/**
 * 这一条写进去之后能不能用（旧版 `assertWritable`，`models.ts:139-157`）。
 *
 * 两条：端点得登记过（没有端点，请求要到第一次发出去才发现没有地址），档位得是内核那张封闭表里的
 * （写一个表外的档位，`selectableLevelsOf` 会安静地把它过滤掉，界面上会有个永远选不中的档）。
 *
 * 旧版的第一条判据「族名认得出」（`isKnownFamily`）**不在这一处**：那一张表在
 * `models/registry.ts`，而「这一族这一版能不能发」的判决落在装配那一刻（`models/resolveModel.ts` 的
 * `at`：表里没有的名字当场报 `model-family-unsupported`）。写的时候不拦，是因为手写一份配置、
 * 从旧数据根带过来的那一行都可能先写着这一版还没实现的族名 —— 真正的判据只留一处，而那一处
 * 说得出「这一版认哪几个」。
 */
function assertTextModelWritable(
  document: Record<string, unknown>,
  model: Record<string, unknown>,
): void {
  assertEndpointExists(document, model.endpointId);

  for (const level of asArray(model.reasoningLevels)) {
    if (typeof level === "string" && isReasoningLevel(level)) continue;
    throw new HostError(
      "invalid-params",
      "model-reasoning-level-unknown",
      `认不出思考档位 ${JSON.stringify(level)}：内核只认 ${REASONING_LEVELS.join(" / ")}`,
      { entity: "model", modelId: idOf(model) },
    );
  }
}

/** 端点在这一份配置里吗（旧版 `config_invalid` 那一句「找不到 id 为 x 的端点」） */
function assertEndpointExists(document: Record<string, unknown>, endpointId: unknown): void {
  const id = textOf(endpointId);
  if (hasEndpoint(document, id)) return;

  throw new HostError(
    "invalid-params",
    "model-endpoint-missing",
    id === undefined ? "这一条模型没有写端点" : `配置里没有 id 为「${id}」的端点`,
    { entity: "model", endpointId: id },
  );
}

/**
 * 图片模型挂在哪个端点上，与文本模型是同一条判据的第一半：端点不在的话，这个图模要到真去生成图片
 * 那一刻才失败（旧版 `imageModels.ts:142-150`）。
 *
 * 出厂端点这一半**不适用**：图片模型的归属是行上的 `custom`，出厂那三条本来就落在 `bigmodelcn` 这个
 * 出厂端点上。
 */
function assertImageEndpoint(
  document: Record<string, unknown>,
  model: Record<string, unknown>,
): void {
  if (hasEndpoint(document, endpointIdOf(model))) return;

  const endpointId = endpointIdOf(model);
  throw new HostError(
    "invalid-params",
    "image-model-endpoint-missing",
    endpointId === undefined
      ? "这一条图片模型没有写端点"
      : `配置里没有 id 为「${endpointId}」的端点`,
    { entity: "imageModel", endpointId },
  );
}

/** 出厂带的那一条不许删（`custom: true` 的已经归用户，随便删；交进来的清单里没有这个 id 的也随便删） */
function assertNotFactoryManaged(
  factory: FactoryConfigDocument,
  model: Record<string, unknown>,
): void {
  if (model.custom === true) return;
  const id = idOf(model);
  if (!factory.imageModels.some((row) => row.id === id)) return;

  throw new HostError(
    "invalid-params",
    "image-model-factory-managed",
    `「${String(id)}」是出厂带的图片模型，不能删：改它一下它就成了你自己的（之后随便删），或者干脆不选它`,
    { entity: "imageModel", imageModelId: id },
  );
}

/** 档位在不在内核那张封闭表里（`Config.ts` 的 `isOneOf` 同一手法：那张表是 `as const` 的元组） */
function isReasoningLevel(level: string): boolean {
  return REASONING_LEVELS.some((known) => known === level);
}

/** 旧版 `not_found`：这个 id 不在这份配置里，客户端传错了，或者它刚被别处删掉 */
function modelNotFound(id: string): HostError {
  return new HostError("not-found", "model-missing", `配置里没有 id 为「${id}」的模型`, {
    entity: "model",
    modelId: id,
  });
}

function imageModelNotFound(id: string): HostError {
  return new HostError("not-found", "image-model-missing", `配置里没有 id 为「${id}」的图片模型`, {
    entity: "imageModel",
    imageModelId: id,
  });
}

function modelIdImmutable(id: string, next: unknown): HostError {
  return new HostError(
    "invalid-params",
    "model-id-immutable",
    `模型「${id}」的 id 不能改：默认项与会话行都按 id 指到它，改名会让它们一起悄悄改指`,
    { entity: "model", modelId: id, nextId: next },
  );
}

function imageModelIdImmutable(id: string, next: unknown): HostError {
  return new HostError(
    "invalid-params",
    "image-model-id-immutable",
    `图片模型「${id}」的 id 不能改：默认项按 id 指到它，改名会让它们一起悄悄改指`,
    { entity: "imageModel", imageModelId: id, nextId: next },
  );
}
