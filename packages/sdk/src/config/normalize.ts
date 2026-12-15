/**
 * 盘上那一份 `config.json` 在写回之前过的那两趟：**补位**（缺格 / 非法值补成出厂值）与
 * **出厂托管同步**（出厂托管的那几格对齐出厂清单）。
 *
 * 这一层只认文档：进来什么形状（`Record<string, unknown>`）就出去什么形状，不做类型化解析 ——
 * 解析归 `Config.reload()`（读成内存里那一份）、校验归客户端，这里管的是「要落回磁盘的那份字节」。
 * 两趟都只往空位里放出厂值、只把出厂托管的那几格换掉，**用户写下的值一个都不改**。
 *
 * ## 补位
 *
 * - `abortedMessageStrategy` / `abortedToolRoundStrategy`：缺失或非法 → 出厂默认；
 * - `EndpointDefinition.capabilities`：整块缺失 → 同 id 出厂端点的能力位；
 * - `ModelDefinition.primary`：一个端点最多一条，多出来的往后几条去掉。
 *
 * `defaultModel` 在这里不出现，是有意的：模型解析是三级（会话覆盖 > 定义 > 全局默认），
 * `defaultModel` 就是全局那一级。用户没配就没有，建会话时给一句明确的报错 —— 那不是「缺省值缺位」，
 * 而是「用户还没表态」。这里替他挑一台，等于把「我没选过这台」变成一个查不出来的既成事实。
 *
 * ## 托管同步（旧版 `ConfigManager.syncManagedConfig` 的同一套规则）
 *
 * - **文本模型**：归属看**端点**。四个出厂端点上的模型全部由代码给事实（线上名、族、窗口、模态、
 *   档位），用户那条同 id 的旧行一律换成代码里的那份；自建端点（id 不在出厂清单里）上的模型是
 *   用户的，原样留着。结果 = 出厂那 27 条（按出厂次序）+ 用户自建端点的那些（原有次序）。
 * - **图片模型**：归属看**行**。出厂清单里有同 id、且这一行没被标成 `custom: true` → 整条换成代码
 *   那份；标了 `custom: true` → 一个字都不动；出厂清单里没有这个 id → 用户自己加的，原样留。
 *   `imageModels` 整格缺席时先播种出厂那三条，再按同一套规则过一遍。
 * - **端点**：只补缺，不动已有的。出厂清单里有、配置里没有同 id 的那一条追加到末尾（`apiKey`
 *   留空等用户自己填）；同 id 已经在的那一条，`apiKey`、地址、`capabilities`、用户加的 `headers`
 *   一个字段都不改。
 * - **默认项**：`defaultImageModel` / `defaultMigrationModel` 在合并后若已不存在 → 回退到出厂默认，
 *   不留悬空引用。`defaultModel` 不校验、不改写（同上一条）。
 * - **默认助手**：`defaultAgent` 只在两件都成立时落出厂那一条定义 id —— **那一格不在**（`undefined`），
 *   且出厂那一条定义此刻在盘上。指向的内容不校验，写着什么就发什么。
 *
 * 为什么 `defaultAgent` 只补位、不校验：它指的是**定义 id**，而定义不归配置管（在 `<数据根>/agents/`
 * 里，用户自己增删）。按「那条定义还在不在」改这一格的话，用户删掉一条定义（`definition/procedures.ts`
 * 的 `config.agents.delete` 已经把这一格清掉）就会被这里硬塞回出厂那一条 —— 那是一个用户没选过的
 * 既成事实。所以这里连「指的那条定义存不存在」都不问，只看盘上**出厂那一条**在不在（删掉它之后
 * 这一格保持清空，这就是「删了就删了」）。
 *
 * 同样不能拿“空串也是没写”去补：`"defaultAgent": ""` 是用户写下的选择（就是「没有默认助手」），
 * 启动时把它改回出厂 id，与上面那一条错误是同一件事。`textOf("")` 交回空串而不是 `undefined`，
 * 这一层因此分得开「这一格不在」与「这一格是空串」—— 补位只认前者。
 *
 * 那一格不在是另一件事：早于这一格的老 `config.json` 就长这样，缺了它之后每一次建会话都落一个占位 id
 * 加一行 stderr（`Sessions.agentOf` 那两句话），而盘上明明有四条定义。
 *
 * 为什么图片模型不按端点判：图片模型上没有「代码才知道的事实」（族、窗口、档位都在文本模型那一侧），
 * 名字、端点、默认尺寸与质量都填得出来 —— 但它仍然值得由发版维护，所以归属记在行上。
 *
 * 为什么端点只补缺：模型清单整份托管，出厂新增一个端点往往伴随一批模型；端点不补的话那些模型就
 * 指着一条不存在的端点 —— 选择器里看得见、跑起来报「端点没配」，而客户端没有任何一处能把那条
 * 端点变出来。删掉一个出厂端点之后它下次启动会回来：表里没有哪一格记着「用户删过这个 id」，
 * 要记住那件事得另加一格，而那是另一种决定。
 *
 * ## 形状坏掉的那几格不动
 *
 * `models` / `imageModels` / `endpoints` 在、但不是数组，这是一份写坏的文档。这里**不替它修**：
 * 一个字节都不许改（除了 `.broken` 改名与「缺就补」）。写坏的那一格由人自己动手，
 * `Config.reload()` 那边把它当空表读出来（读不出模型，界面会说「没有可用的模型」）。
 */
import { asRecord, textOf } from "../app/document.js";
import type {
  FactoryConfigDocument,
  FactoryEndpointDocument,
  FactoryImageModelDocument,
} from "../app/seed.js";

/**
 * 这一层的两趟都向**注入的那一份**出厂 `config.json`（`AppDeps.seed.config`）对齐：缺格补成它那几格、
 * 托管的那几格换成它那几条。参数名统一叫 `factory`，意思就是「交进来的那一份」，不是某个常量。
 */

/** 合法的中断策略取值（与 core 的枚举一致） */
const ABORTED_MESSAGE_STRATEGIES = ["keep", "drop"] as const;
const ABORTED_TOOL_ROUND_STRATEGIES = ["fill", "drop"] as const;

/**
 * 补齐缺格与非法值，交回要落盘的那一份。没有改动时交回**同一个对象**（调用方按引用相等就能
 * 判断「这一趟什么都没做」）。
 */
export function normalizeConfig(
  document: Record<string, unknown>,
  factory: FactoryConfigDocument,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...document };

  const endpoints = normalizedEndpoints(document.endpoints, factory);
  if (endpoints !== undefined) next.endpoints = endpoints;

  if (!isOneOf(next.abortedMessageStrategy, ABORTED_MESSAGE_STRATEGIES)) {
    next.abortedMessageStrategy = factory.abortedMessageStrategy;
  }
  if (!isOneOf(next.abortedToolRoundStrategy, ABORTED_TOOL_ROUND_STRATEGIES)) {
    next.abortedToolRoundStrategy = factory.abortedToolRoundStrategy;
  }

  const models = convergedPrimaries(document.models);
  if (models !== undefined) next.models = models;

  return next;
}

/**
 * 端点那一格：每一行浅拷贝一份（补能力位会改元素，不把副作用浇到调用方手里的旧对象上），
 * 缺 `capabilities` 的那一行按同 id 的出厂端点补上整块。
 *
 * 边界：只补**整体缺失**，绝不覆盖 —— `capabilities` 已经在了（哪怕是 `{}`、哪怕写着
 * `filesApi: false`）一个字段都不动：用户已经表过态。端点 id 不在出厂清单里的也不动：
 * 这一层不知道它是否真有 `/files`，猜错会把上传请求打到不存在的接口上。
 *
 * 为什么要补：`capabilities.filesApi` 把「这一张图上传还是内联」的判定从端点 id 改成看这一位，
 * 而出厂只有 deepseek 打了 `true`。端点本身只补缺不覆盖，于是「端点还在、但缺这一块」没有别的
 * 路径会补 —— 只要这一格是空的，这个端点就永远走 base64 内联，请求体随历史膨胀，而且全程静默。
 */
function normalizedEndpoints(
  value: unknown,
  factory: FactoryConfigDocument,
): readonly unknown[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return undefined;
  let changed = false;
  const rows = value.map((row) => {
    if (typeof row !== "object" || row === null || Array.isArray(row)) return row;
    const endpoint = { ...(row as Record<string, unknown>) };
    if (endpoint.capabilities === undefined || endpoint.capabilities === null) {
      const known = factory.endpoints.find((item) => item.id === textOf(endpoint.id));
      if (known?.capabilities !== undefined) {
        endpoint.capabilities = { ...known.capabilities };
        changed = true;
      }
    }
    return endpoint;
  });
  return changed ? rows : undefined;
}

/**
 * 收敛「一个端点最多一条首要模型」：按清单顺序，每个端点第一条 `primary: true` 生效，同一端点上
 * 后面那些 `primary` 被去掉（只去这一位，模型本身一字不动）。
 *
 * 这一位是客户端用来说「首启只选服务商时该把这个端点的哪台模型设成默认」的。两条同时成立时这件事
 * 没有答案 —— 而它不该以「看谁运气好排在前面」的形式在客户端各自决定一遍。
 * 一条都没有的端点不补：补哪条都是替用户挑模型，而「没有首要模型」是合法状态。
 */
function convergedPrimaries(value: unknown): readonly unknown[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  let changed = false;
  const rows = value.map((row) => {
    const model = asRecord(row);
    if (model.primary !== true) return row;
    const endpointId = textOf(model.endpointId) ?? "";
    if (!seen.has(endpointId)) {
      seen.add(endpointId);
      return row;
    }
    changed = true;
    const copy = { ...model };
    delete copy.primary;
    return copy;
  });
  return changed ? rows : undefined;
}

/**
 * 这一层不读盘，托管同步要的那几件盘上的事实由调用方交进来（`bootstrap.ts` 的 `ensureConfig`）。
 */
export interface ManagedSyncFacts {
  /** 出厂那一条定义此刻在不在盘上（`<数据根>/agents/<出厂 defaultAgent>.json`） */
  readonly factoryAgentPresent: boolean;
}

/**
 * 出厂托管的那几格对齐出厂清单，交回要落盘的那一份（规则见文件头）。
 * 没有任何改动时交回**同一个对象**。
 */
export function syncManagedConfig(
  document: Record<string, unknown>,
  facts: ManagedSyncFacts,
  factory: FactoryConfigDocument,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...document };
  next.endpoints = withFactoryEndpoints(document.endpoints, factory);

  const models = syncedModels(document.models, factory);
  if (models !== undefined) next.models = models;
  const imageModels = syncedImageModels(document.imageModels, factory);
  if (imageModels !== undefined) next.imageModels = imageModels;

  // 合并之后那两条默认项各指哪一格：写坏成非数组的那一份已经由上面跳过，这里按「还在的那一份」判
  const modelIds = new Set(
    (Array.isArray(next.models) ? next.models : []).map((row) => textOf(asRecord(row).id) ?? ""),
  );
  const imageIds = new Set(
    (Array.isArray(next.imageModels) ? next.imageModels : []).map(
      (row) => textOf(asRecord(row).id) ?? "",
    ),
  );
  next.defaultImageModel = resolveDefault(
    document.defaultImageModel,
    imageIds,
    factory.defaultImageModel,
  );
  next.defaultMigrationModel = resolveDefault(
    document.defaultMigrationModel,
    modelIds,
    factory.defaultMigrationModel,
  );
  // 只补「那一格不在」（`undefined`），且出厂那一条定义真的在盘上。写着 `""` 的照旧保留：
  // 空串是用户写下的选择，启动时把它改回出厂 id 就是替人改一次他没改过的事；
  // 定义被删掉之后这一格保持清空，那一步由 `definition/procedures.ts` 管，不在这里给它填回去
  if (document.defaultAgent === undefined && facts.factoryAgentPresent) {
    next.defaultAgent = factory.defaultAgent;
  }
  return next;
}

/**
 * 出厂清单里有、配置里没有的端点补上。
 *
 * `apiKey` 显式留空：出厂定义里的那一格是占位，不是凭证 —— 即便哪天出厂文件里写了什么，也不该被
 * 当成用户的密钥灌进配置里。已有端点一条都不动（同一份对象原样带出），用户自己建的端点原样留在
 * 前面，补上来的按出厂顺序追加在末尾。
 */
export function withFactoryEndpoints(
  value: unknown,
  factory: FactoryConfigDocument,
): readonly unknown[] {
  const existing = Array.isArray(value) ? value : [];
  const present = new Set(existing.map((row) => textOf(asRecord(row).id) ?? ""));
  const appended = factory.endpoints
    .filter((endpoint) => !present.has(endpoint.id))
    .map((endpoint: FactoryEndpointDocument) => ({ ...endpoint, apiKey: "" }));
  return appended.length === 0 ? existing : [...existing, ...appended];
}

/**
 * 文本模型那一格：出厂那 27 条在前（按出厂次序），用户自建端点上的模型按原有次序跟在后面。
 *
 * 判据是「这一行的端点是不是出厂清单里的那一个」，不看行上有没有 `custom`：目录端点的模型是事实，
 * 归属不是一个用户能改的标记。`models` 整格缺席时按空表算（于是整份出厂清单落下来）；
 * 在但不是数组时交回 `undefined`（不碰它，见文件头）。
 */
function syncedModels(
  value: unknown,
  factory: FactoryConfigDocument,
): readonly unknown[] | undefined {
  if (value !== undefined && value !== null && !Array.isArray(value)) return undefined;
  const existing = Array.isArray(value) ? value : [];
  const catalogEndpoints = new Set(factory.endpoints.map((endpoint) => endpoint.id));
  const own = existing.filter((row) => {
    const endpointId = textOf(asRecord(row).endpointId);
    return endpointId === undefined || !catalogEndpoints.has(endpointId);
  });
  return [...factory.models, ...own];
}

/**
 * 图片模型那一格：出厂条目 + 用户接管（规则见文件头）。
 *
 * `imageModels` 整格缺席时先落在出厂那三条上，再按同一套规则过一遍；在但不是数组时交回
 * `undefined`（不碰它）。
 */
function syncedImageModels(
  value: unknown,
  factory: FactoryConfigDocument,
): readonly unknown[] | undefined {
  if (value !== undefined && value !== null && !Array.isArray(value)) return undefined;
  const source = Array.isArray(value) ? value : factory.imageModels;
  const catalog = new Map(factory.imageModels.map((row) => [row.id, row]));
  return source.map((row) => {
    const item = asRecord(row);
    if (item.custom === true) return row;
    const replacement: FactoryImageModelDocument | undefined = catalog.get(textOf(item.id) ?? "");
    return replacement ?? row;
  });
}

/** 默认项：指向的那条还在就用它，不在了回退出厂默认（不留悬空引用） */
function resolveDefault(
  id: unknown,
  ids: ReadonlySet<string>,
  fallback: string,
): string | undefined {
  const value = textOf(id);
  if (value !== undefined && ids.has(value)) return value;
  return fallback;
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}
