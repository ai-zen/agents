/**
 * 端点那三笔写：增、改、删。规则照旧版
 * `reference/agents/packages/host/src/modules/config/endpoints.ts`（`EndpointService`）逐条搬来，
 * 换的只是「在哪儿写」：旧版写在内存里的 `GeneralConfig` 上，这里交回一份**补丁**，由调用方
 * 交给 `Config.patch()` —— 写盘只有那一个入口（归一化、与磁盘合并、落盘、重读都在它那里）。
 *
 * 三笔各一条口径，都不许在过程里另写一遍：
 *
 * 1. **id 是引用目标，不是名字。** 模型（`ModelDefinition.endpointId`）指着它，重复的 id 会让
 *    「指着的是哪一条」变成看谁赢；所以新建时撞 id 拒掉，改的时候 `id` 不在可改的那几格里
 *    （旧版入参类型 `Partial<Omit<EndpointDefinition, "id">>` 就是这么写的，这里把它在运行期也
 *    守住 —— 线上那一层是 `z.custom` 那种宽松形状，类型挡不住真发过来的一格 `id`）。
 * 2. **端点还挂着模型就不删。** 不自动把那些模型改指到别的端点：跨端点改指等于把请求发去另一家
 *    服务商，那件事由人决定（旧版 `endpoints.ts:118-152`）。图片模型同一条判据 —— 只报模型的话，
 *    删完会留下一条指不到端点的图模，要到人真的去生成图片那一刻才失败。
 * 3. **`capabilities` 可以改，不会被同步盖回去。** `normalize.ts` 只补**整体缺失**那一块，已经
 *    在了的一个字段都不动；端点的出厂同步也只「补缺」，已有的同 id 端点一个字段都不改
 *    （`normalize.ts` 的 `withFactoryEndpoints`）。所以用户改了的地址、钥匙、能力位就是改完的样子。
 *
 * 这里会出什么错：把「端点没了」与「端点上还挂着东西」混成一次失败 —— 前者是客户端传错了 id，
 * 后者是「先把它们换走或删掉」，两句话对应两个不同的下一步。
 */
import { asArray, asRecord, textOf } from "../shared/document.js";
import { HostError } from "../shared/hostError.js";

/** 补丁：交给 `Config.patch()` 的那几格 */
export type ConfigPatch = Readonly<Record<string, unknown>>;

/**
 * `endpoints` 那一格，按行读成对象。不是数组时按空表算（`Config.reload()` 的同一判据：写坏的那一格
 * 在它那里也是空表，两处对同一份文件给出的答案必须一样）。
 */
function endpointsOf(document: Record<string, unknown>): readonly Record<string, unknown>[] {
  return asArray(document.endpoints).map((row) => asRecord(row));
}

/** 一行的 id；没有 id 的行（写坏的那一种）不匹配任何 id，不会被误删 */
function idOf(row: Record<string, unknown>): string | undefined {
  return textOf(row.id);
}

/**
 * 新建一条端点。
 *
 * `id` 必须给且非空：它是模型引用的那一格，也是这份配置里唯一认它的键。`apiKey` 允许空着 ——
 * 出厂那四条端点本来就是空钥匙，本机端点也常常不要钥匙；「先建地址、后填钥匙」是正常的顺序。
 * 除 `id` 之外不替调用方补格也不挑剔：旧版收的就是整条 `EndpointDefinition`，写下去是什么就是什么
 * （缺 `name` / `description` 由读的那一侧回落，见 `Config.ts` 的 `readEndpoint`）。
 *
 * 不标 `custom`：**端点上没有这一格**。旧版 `EndpointDefinition` 里没有 `custom`，`EndpointService.add`
 * 也只是把给的那一条追加进表；「用户自有」这个标记在图片模型那一行上（`imageModels.ts:38` 写
 * `custom: true`），文本模型那边则是「端点认不认得」（`isCatalogEndpoint`）。端点自己一律留着 ——
 * 出厂同步只补缺、不动已有的行，与它有没有标记无关。
 */
export function createEndpoint(
  document: Record<string, unknown>,
  endpoint: Record<string, unknown>,
): ConfigPatch {
  const id = textOf(endpoint.id);
  if (id === undefined) {
    throw new HostError(
      "invalid-params",
      "endpoint-id-missing",
      "这一条端点缺一个非空的 id：模型按 id 指到自己的端点，得给一个",
      { entity: "endpoint" },
    );
  }

  const endpoints = endpointsOf(document);
  if (endpoints.some((row) => idOf(row) === id)) {
    // 旧版这里是 `conflict`；本仓的分类表（`shared/hostError.ts` 的七类）没有那一档，「有人先动了
    // 一步」在这里落在 `invalid-params` 上，业务码 `endpoint-exists` 仍然分得开这一次是重名
    throw new HostError("invalid-params", "endpoint-exists", `已经有 id 为「${id}」的端点了`, {
      entity: "endpoint",
      endpointId: id,
    });
  }

  return { endpoints: [...endpoints, { ...endpoint, id }] };
}

/**
 * 改一条端点：`change` 里给出的那几格盖到原来那条上，其余原样留着。
 *
 * `id` 不在可改的那几格里：改它等于把所有指着它的模型一起改指，那不是一次「改个名字」。给了同一个
 * 值不算改（丢掉这一格），给了别的值就拒 —— 说清理由，而不是安静地忽略。
 *
 * 顺带那一手（旧版 `firstKeyDefaultModel`，`endpoints.ts:44-53`）：**第一次**给密钥时，若全局还没有
 * 默认模型，就把这个端点的首要模型（`primary: true`，一个端点最多一条，`normalize.ts` 收敛过）
 * 设成 `defaultModel`。两条都成立才动：这次真的带了非空 `apiKey`（改个名字、换个地址不算「配好了
 * 钥匙」），且配置里还没有默认模型（已经有默认模型的人，配第二家的钥匙不该把他选好的换掉）。
 * 放在这一层而不是客户端：配密钥的入口不止一个，每个入口各写一遍「顺带定个默认模型」迟早漏一个，
 * 而漏掉的表现是「配了密钥还是没模型可用」。
 */
export function updateEndpoint(
  document: Record<string, unknown>,
  id: string,
  change: Record<string, unknown>,
): ConfigPatch {
  const endpoints = endpointsOf(document);
  const index = endpoints.findIndex((row) => idOf(row) === id);
  if (index < 0) throw notFound(id);

  const patch: Record<string, unknown> = { ...change };
  if ("id" in patch) {
    if (textOf(patch.id) !== id) {
      throw new HostError(
        "invalid-params",
        "endpoint-id-immutable",
        `端点「${id}」的 id 不能改：模型按 id 指到自己的端点，改名会让它们一起悄悄改指`,
        { entity: "endpoint", endpointId: id, nextId: patch.id },
      );
    }
    delete patch.id;
  }

  const next = { ...endpoints[index], ...patch };
  const firstModel = firstKeyDefaultModel(document, id, change.apiKey);
  return {
    endpoints: endpoints.map((row, at) => (at === index ? next : row)),
    ...(firstModel === undefined ? {} : { defaultModel: firstModel }),
  };
}

/**
 * 删一条端点。还挂着模型 / 图片模型就不删，并把是哪几个说出来（旧版 `endpoints.ts:136-152`）。
 *
 * 不自动把那些模型改指到别的端点：那等于替人把请求发去另一家服务商（与 `ModelService.remove` 里
 * 改指默认项那一句是同一个口径 —— 那条能自动改，是因为默认项指着一个已经不在的模型比跨端点更糟；
 * 这里反过来）。
 *
 * **删一条出厂端点会怎样**：走到这里之前那两条判据已经把它拦住了 —— 出厂端点上的模型整份由代码
 * 托管（`normalize.ts` 的 `syncManagedConfig`：出厂端点上的模型每次启动都被换回代码那份），
 * 而模型那一侧不许删（下一片 `config.models.*` 的旧版 `assertUserEndpoint`），于是「先把挂着的删掉」
 * 这条路对出厂端点走不通：实际行为是删不掉。万一它真的被删掉了（模型也被人手工清空过），下一次启动
 * `withFactoryEndpoints` 会把它按出厂定义**补回来**，`apiKey` 留空 —— 表里没有哪一格记着「用户删过
 * 这个 id」，要记住那件事得另加一格，那是另一种决定。所以这里不做「出厂端点不许删」这种额外禁令：
 * 拦它的是挂着的东西，而补回来的是启动那一步。两件事都不在这一层重复一遍。
 */
export function removeEndpoint(document: Record<string, unknown>, id: string): ConfigPatch {
  const endpoints = endpointsOf(document);
  if (!endpoints.some((row) => idOf(row) === id)) throw notFound(id);

  const models = idsOn(document.models, id);
  const imageModels = idsOn(document.imageModels, id);
  if (models.length > 0 || imageModels.length > 0) {
    const hanging: string[] = [];
    if (models.length > 0) hanging.push(`模型 ${models.join(" / ")}`);
    if (imageModels.length > 0) hanging.push(`图片模型 ${imageModels.join(" / ")}`);

    throw new HostError(
      "invalid-params",
      "endpoint-in-use",
      `端点「${id}」上还挂着 ${hanging.join(" 和 ")}：先把它们换到别的端点上去，或者把它们删掉`,
      { entity: "endpoint", endpointId: id, models, imageModels },
    );
  }

  return { endpoints: endpoints.filter((row) => idOf(row) !== id) };
}

/**
 * 那一条端点的首要模型，仅当「这一笔真的带了钥匙」且「全局还没有默认模型」时给出（见
 * {@link updateEndpoint}）。不另抄一份清单：首要模型是模型行上的事实，清单随发版变，抄一份必然漂。
 */
function firstKeyDefaultModel(
  document: Record<string, unknown>,
  endpointId: string,
  apiKey: unknown,
): string | undefined {
  if (typeof apiKey !== "string" || apiKey.trim() === "") return undefined;
  const current = textOf(document.defaultModel);
  if (current !== undefined) return undefined;

  const primary = asArray(document.models)
    .map((row) => asRecord(row))
    .find((model) => textOf(model.endpointId) === endpointId && model.primary === true);
  return primary === undefined ? undefined : textOf(primary.id);
}

/** 挂在某个端点上的那几条的 id（模型 / 图片模型同一套读法） */
function idsOn(value: unknown, endpointId: string): string[] {
  return asArray(value)
    .map((row) => asRecord(row))
    .filter((row) => textOf(row.endpointId) === endpointId)
    .map((row) => textOf(row.id))
    .filter((id): id is string => id !== undefined);
}

/** 旧版 `not_found`：这个 id 不在这份配置里，客户端传错了，或者它刚被别处删掉 */
function notFound(id: string): HostError {
  return new HostError("not-found", "endpoint-missing", `配置里没有 id 为「${id}」的端点`, {
    entity: "endpoint",
    endpointId: id,
  });
}
