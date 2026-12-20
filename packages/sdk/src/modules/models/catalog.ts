/**
 * 端点 / 文本模型 / 图片模型这三份实体的读写口（`TRD.md` §18.6）。
 *
 * **读**：出厂那几条住在代码里（注入的那一份清单，`AppDeps.seed.config`），库里只放用户自建的那几条
 * 与「用户改过出厂那一条」之后落的覆盖行。列表读口把两份合成一份：出厂在前（按代码里的次序），用户
 * 自建的跟在后面；撞上同一个 id 时库里那一行占出厂的那一格（合并只认 id）。库里一行都没有的那几条
 * 照样列得出来 —— 这就是「出厂目录是数据、不是设置的默认值」那一句在代码里的样子。
 *
 * **写**：规则不在这里 —— 在 `models/endpointWrites.ts` 与 `models/modelWrites.ts`（那两份算「这一笔合不合法、
 * 下一份长什么样」）。这一份只管「写到哪儿去」：把三份合并起来当成一份文档喂给规则，再把结果里
 * **用户那一部分**写回库。判据是「与出厂那一份一样不一样」：一样就不进库（出厂那几条从来没被写进去
 * 过），不一样才是一条用户的行（自建的，或者覆盖出厂的）。
 *
 * 于是「删掉一条出厂模型会回来吗」的答案是：**它根本没被删过** —— 库里本来就没有它那一行。删库里的
 * 一条覆盖行，露出来的是出厂那一条；要删出厂那一条本身，拒（`assertNotFactoryRow`，它在代码里）。
 *
 * 归属标记 `custom: true` 在这里消失（§18.6）：一行归谁不看行上的标记，看它住在哪一边 —— 库里的是
 * 用户的，只有代码里那几条是出厂的。
 */
import type { App } from "../../app/App.js";
import type { FactoryConfigDocument } from "../../app/seed.js";
import type { Store } from "../../store/Store.js";
import type { SettingRowWithLayer } from "../settings/Settings.js";
import { HostError } from "../../link/hostError.js";
import type { EndpointRow, ImageModelRow, ModelRow } from "./records.js";

/** 三组实体的名字：它们同时是 `Store` 上那三格、也是规则函数认的那一份文档里的三个键 */
export type CatalogGroup = "endpoints" | "models" | "imageModels";

export const CATALOG_GROUPS: readonly CatalogGroup[] = ["endpoints", "models", "imageModels"];

/** 默认项那五格：规则算出来的补丁里可能带它们，它们住在设置里（`TRD.md` §18.4） */
const DEFAULT_KEYS = [
  "defaultModel",
  "defaultImageModel",
  "defaultMigrationModel",
  "namingModel",
  "defaultAgent",
] as const;

/** 一份出厂清单里那一组 */
function factoryRows(
  factory: FactoryConfigDocument,
  group: CatalogGroup,
): readonly Readonly<Record<string, unknown>>[] {
  const rows =
    group === "endpoints"
      ? factory.endpoints
      : group === "models"
        ? factory.models
        : factory.imageModels;
  // 出厂那一条是接口（`app/seed.ts`）、库里这一行是「一整条的原样」—— 同一份 JSON 的两种说法，
  // 读成「一行原样」只有这一处
  return rows.map((row) => row as unknown as Readonly<Record<string, unknown>>);
}

/**
 * 合并：出厂在前（按代码里的次序），库里那几条在后；同 id 撞上时库里那一行替掉出厂的那一格。
 *
 * 只认 id：名字、端点、型号都不参与匹配 —— 同一条是「同一个 id 的那一条」，别的一切都可以改。
 */
export function merged<T extends { readonly id: string }>(
  factory: readonly T[],
  user: readonly T[],
): T[] {
  const byId = new Map(user.map((row) => [row.id, row]));
  const taken = new Set(factory.map((row) => row.id));
  return [
    ...factory.map((row) => byId.get(row.id) ?? row),
    ...user.filter((row) => !taken.has(row.id)),
  ];
}

export function mergedEndpoints(store: Store, factory: FactoryConfigDocument): EndpointRow[] {
  return merged(factoryRows(factory, "endpoints") as readonly EndpointRow[], store.endpoints.list());
}

export function mergedModels(store: Store, factory: FactoryConfigDocument): ModelRow[] {
  return merged(factoryRows(factory, "models") as readonly ModelRow[], store.models.list());
}

export function mergedImageModels(store: Store, factory: FactoryConfigDocument): ImageModelRow[] {
  return merged(factoryRows(factory, "imageModels") as readonly ImageModelRow[], store.imageModels.list());
}

/** 列表读口只要这两格：库与注入的那一份出厂清单 */
export type CatalogDeps = Pick<App, "store" | "seed">;

/** 列表读口（根上那三格）：出厂那几条与库里用户自建的那几条合成一份 */
export function listEndpoints(app: CatalogDeps): readonly EndpointRow[] {
  return mergedEndpoints(app.store, app.seed.config);
}

export function listModels(app: CatalogDeps): readonly ModelRow[] {
  return mergedModels(app.store, app.seed.config);
}

export function listImageModels(app: CatalogDeps): readonly ImageModelRow[] {
  return mergedImageModels(app.store, app.seed.config);
}

/**
 * 规则函数认的那一份「像配置文档的东西」：三份合并起来的清单，加上偏好那几格（默认项改指时规则要读
 * 它们、也要写它们）。
 *
 * 为什么不让规则直接读库：那两份规则是从旧版逐条搬来的、入参就是一份文档 —— 让它们改读库等于把那一
 * 千行里「怎么算」与「在哪儿存」重新搅在一起。这里折一份出来，规则一个字不动。
 */
export function catalogDocument(
  app: CatalogDeps & Pick<App, "settings">,
  /** 默认项那几格从哪一层读：不给就是数据根那一层；项目那一份递它自己那一层的合成结果 */
  settings: SettingRows = app.settings,
): Record<string, unknown> {
  const document: Record<string, unknown> = {
    endpoints: listEndpoints(app),
    models: listModels(app),
    // 图片模型那一组：库里的行在规则那一份里标着 `custom: true` —— 规则里「这一条归用户没有」问的
    // 就是它（`models/modelWrites.ts` 的 `assertNotFactoryManaged`）。这个标记只活在这一次调用里：进库之前
    // 摘掉、交出去的那一份（`listImageModels`）也不带它（§18.6：归属标记消失，归谁看行住在哪一边）。
    imageModels: listImageModels(app).map((row) =>
      app.store.imageModels.get(row.id) === undefined ? row : { ...row, custom: true },
    ),
  };
  for (const row of settings.rows()) {
    if (row.value === null || row.value === undefined) continue;
    document[row.key] = row.value;
  }
  return document;
}

/** 默认项那几格的读口：数据根那一层（`app.settings`）与某个项目那一层（`SettingsScope`）交的形状一样 */
type SettingRows = { rows(): readonly SettingRowWithLayer[] };

/**
 * 出厂那一条（`id` 撞上出厂清单时）：它不是用户的，库里没有它那一行。撞上就是「那一条在代码里」。
 */
export function factoryRowOf(
  factory: FactoryConfigDocument,
  group: CatalogGroup,
  id: string,
): Readonly<Record<string, unknown>> | undefined {
  return factoryRows(factory, group).find((row) => row.id === id);
}

/**
 * 出厂那一条删不掉：库里没有它那一行（删一条库里的行＝删用户自己的那条），要删出厂那一条本身没有
 * 可删的东西 —— 它在代码里，删完这一份下一次启动它还在。所以拒，句子说清这件事。
 *
 * 三组的业务码各按自己那一组的旧口径（端点那一条是新加的：旧版对出厂端点「删了下次启动会回来」，
 * 新形状没有它那一行，所以没有「删一次」这个动作可做）。
 */
export function assertNotFactoryRow(
  factory: FactoryConfigDocument,
  group: CatalogGroup,
  id: string,
): void {
  if (factoryRowOf(factory, group, id) === undefined) return;
  if (group === "endpoints") {
    throw new HostError(
      "invalid-params",
      "endpoint-factory-managed",
      `端点「${id}」是出厂带的：它住在代码里，库里没有它那一行，删不掉（自己建的端点才能删）`,
      { entity: "endpoint", endpointId: id },
    );
  }
  if (group === "models") {
    throw new HostError(
      "invalid-params",
      "model-on-catalog-endpoint",
      `模型「${id}」是出厂带的：它的名字、族、窗口与档位只有代码知道，库里没有它那一行，改不了也删不掉`,
      { entity: "model", modelId: id },
    );
  }
  throw new HostError(
    "invalid-params",
    "image-model-factory-managed",
    `图片模型「${id}」是出厂带的：库里没有它那一行，删不掉（改它一下就是你自己的一份，那时才谈得上删）`,
    { entity: "imageModel", imageModelId: id },
  );
}

/**
 * 把一份规则算出来的补丁落到该落的地方：三组实体写库、默认项写设置（`string` 是写，其余是清）。
 *
 * 每一组只把**用户那一部分**写进库：不是出厂的 id（自己建的），或者与出厂那一份不一样（覆盖行）。
 * 与出厂一样的行不进库 —— 出厂那几条从来没被写进去过，`reset` 之后的那一行于是自然消失（露回出厂
 * 那一条）。
 *
 * 写完把内存里那份配置重读一遍（`app.config.reload()`），再让活着的会话把模型重新解析一份
 * （`app.sessions.refreshModels`）：内存的 `Config` 只在启动与显式 `reload` 时读库，不接这一下的话
 * 改完的密钥 / 地址 / 默认参数就只有重启（或下一次 `/reload`）之后才生效，而它们自己的唤醒用的仍是
 * 旧那一份（`TRD.md` §18.6 的 2026-12-20 注）。写库那一步抛了就到不了这里（没写成的不算改过）。
 */
export async function writeCatalog(
  app: CatalogDeps & Pick<App, "settings" | "config" | "sessions">,
  patch: Readonly<Record<string, unknown>>,
): Promise<void> {
  for (const group of CATALOG_GROUPS) {
    const rows = patch[group];
    if (rows === undefined) continue;
    syncGroup(app, group, rowsOf(rows));
  }
  for (const key of DEFAULT_KEYS) {
    if (!(key in patch)) continue;
    const value = patch[key];
    if (typeof value === "string") await app.settings.write(key, value);
    else await app.settings.reset(key);
  }
  // 写完了才重读：库上此刻是新那份，内存跟它对齐；已经醒着的会话换上新解析的那一台
  await app.config.reload();
  await app.sessions.refreshModels();
}

/**
 * 删掉一条实体之后：**项目那几份** `settings.json` 里指着它的默认项也清掉／改指（`TRD.md` §18.3：
 * 默认项那五格算设置，而设置有两层）。
 *
 * 数据根那一份由 {@link writeCatalog} 按规则算出来的值写；项目那几份是各自的文件，而规则要读的正是
 * **那一层**的默认项 —— 数据根那一份没指着它、某个项目那一份却指着的，只有逐层算才看得见。所以这里
 * 对每一层重跑一遍同一个规则函数（`patchOf`：给它一份文档、交回一份补丁），只把补丁里默认项那几格
 * 写回那一层。
 *
 * 只写本来就写着那一格的那一层（`layer: "workspace"` 那一行就是「这一份文件里有它」）：`settings.json`
 * 只写用户改过的格，往一个从没写过 `defaultModel` 的项目文件里插一行，是替用户做了一个他没做过的
 * 决定。坏着的那一份不写（它一行覆盖值都没有，`layer` 一格也不是 `workspace`）——文件不动。
 *
 * 这一笔要排在 `writeCatalog` 之前：规则函数认的是「删之前的这一份」，库里那一条还在。
 */
export async function redirectProjectDefaults(
  app: CatalogDeps & Pick<App, "settings" | "workspaces">,
  patchOf: (document: Record<string, unknown>) => Readonly<Record<string, unknown>>,
): Promise<void> {
  for (const workspace of app.workspaces.list()) {
    const scope = await app.settings.forCwd(workspace.cwd);
    const patch = patchOf(catalogDocument(app, scope));
    for (const row of scope.rows()) {
      if (row.layer !== "workspace" || !(row.key in patch)) continue;
      const value = patch[row.key];
      if (typeof value === "string") await scope.write(row.key, value);
      else await scope.reset(row.key);
    }
  }
}

/** 一格补丁里的那一组：不是数组当空表（与规则那两份同一判据） */
function rowsOf(value: unknown): readonly Readonly<Record<string, unknown>>[] {
  if (!Array.isArray(value)) return [];
  return value.map((row) => row as Readonly<Record<string, unknown>>);
}

/**
 * 把一组的结果写回库：库里没有的删掉、该有的写进去。
 *
 * 先删后写：删的那一批按「结果里没有它」判，写的那一批是结果里属于用户的那几条 —— 两批的 id 不会
 * 重叠（同一组一批写完），所以次序在这里只是让「覆盖行换内容」走的是 `put` 的覆盖那一支。
 */
function syncGroup(
  app: CatalogDeps,
  group: CatalogGroup,
  rows: readonly Readonly<Record<string, unknown>>[],
): void {
  const factory = app.seed.config;
  const kept = rows.filter((row) => isUserRow(factory, group, row)).map(withoutCustom);
  const keptIds = new Set(kept.map((row) => String(row.id)));

  for (const existing of groupStore(app, group).list()) {
    if (!keptIds.has(existing.id)) groupStore(app, group).delete(existing.id);
  }
  for (const row of kept) groupStore(app, group).put(row as { readonly id: string } & Record<string, unknown>);
}

/** 这一行是用户的吗：不是出厂的 id，或者与出厂那一份不一样（覆盖行） */
function isUserRow(
  factory: FactoryConfigDocument,
  group: CatalogGroup,
  row: Readonly<Record<string, unknown>>,
): boolean {
  const id = String(row.id);
  const factoryRow = factoryRowOf(factory, group, id);
  if (factoryRow === undefined) return true;
  return JSON.stringify(withoutCustom(row)) !== JSON.stringify(withoutCustom(factoryRow));
}

/**
 * 去掉 `custom` 那一格（§18.6：归属标记消失）。
 *
 * 规则那一份还会写它（`models/modelWrites.ts` 里「改一下就归用户」那一手），但库里没有它的位置：一行归谁
 * 看它住在哪一边，不看行上的标记。所以进库之前摘掉 —— 合并出来交给人看的那一份因此也不再带它。
 */
function withoutCustom<T extends Readonly<Record<string, unknown>>>(row: T): T {
  if (!("custom" in row)) return row;
  const { custom: _custom, ...rest } = row;
  return rest as T;
}

/** `Store` 上那一组 */
function groupStore(
  app: CatalogDeps,
  group: CatalogGroup,
): {
  list(): readonly { readonly id: string }[];
  put(row: { readonly id: string } & Record<string, unknown>): void;
  delete(id: string): boolean;
} {
  return group === "endpoints"
    ? app.store.endpoints
    : group === "models"
      ? app.store.models
      : app.store.imageModels;
}
