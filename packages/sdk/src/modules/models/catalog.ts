import type { App } from "../../app/App.js";
import type { FactoryConfigDocument } from "../../app/seed.js";
import type { Store } from "../../store/Store.js";
import type { SettingRowWithLayer } from "../settings/Settings.js";
import { HostError } from "../../app/errors.js";
import type { EndpointRow, ImageModelRow, ModelRow } from "./records.js";

export type CatalogGroup = "endpoints" | "models" | "imageModels";

export const CATALOG_GROUPS: readonly CatalogGroup[] = ["endpoints", "models", "imageModels"];

const DEFAULT_KEYS = [
  "defaultModel",
  "defaultImageModel",
  "defaultMigrationModel",
  "namingModel",
  "defaultAgent",
] as const;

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

  return rows.map((row) => row as unknown as Readonly<Record<string, unknown>>);
}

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
  return merged(
    factoryRows(factory, "endpoints") as readonly EndpointRow[],
    store.endpoints.list(),
  );
}

export function mergedModels(store: Store, factory: FactoryConfigDocument): ModelRow[] {
  return merged(factoryRows(factory, "models") as readonly ModelRow[], store.models.list());
}

export function mergedImageModels(store: Store, factory: FactoryConfigDocument): ImageModelRow[] {
  return merged(
    factoryRows(factory, "imageModels") as readonly ImageModelRow[],
    store.imageModels.list(),
  );
}

export type CatalogDeps = Pick<App, "store" | "seed">;

export function listEndpoints(app: CatalogDeps): readonly EndpointRow[] {
  return mergedEndpoints(app.store, app.seed.config);
}

export function listModels(app: CatalogDeps): readonly ModelRow[] {
  return mergedModels(app.store, app.seed.config);
}

export function listImageModels(app: CatalogDeps): readonly ImageModelRow[] {
  return mergedImageModels(app.store, app.seed.config);
}

export function catalogDocument(
  app: CatalogDeps & Pick<App, "settings">,

  settings: SettingRows = app.settings,
): Record<string, unknown> {
  const document: Record<string, unknown> = {
    endpoints: listEndpoints(app),
    models: listModels(app),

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

type SettingRows = { rows(): readonly SettingRowWithLayer[] };

export function factoryRowOf(
  factory: FactoryConfigDocument,
  group: CatalogGroup,
  id: string,
): Readonly<Record<string, unknown>> | undefined {
  return factoryRows(factory, group).find((row) => row.id === id);
}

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

  // 写库之后的这两句：写库抛了就到不了这里。
  await app.config.reload();
  await app.sessions.refreshModels();
}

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

function rowsOf(value: unknown): readonly Readonly<Record<string, unknown>>[] {
  if (!Array.isArray(value)) return [];
  return value.map((row) => row as Readonly<Record<string, unknown>>);
}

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
  for (const row of kept)
    groupStore(app, group).put(row as { readonly id: string } & Record<string, unknown>);
}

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

function withoutCustom<T extends Readonly<Record<string, unknown>>>(row: T): T {
  if (!("custom" in row)) return row;
  const { custom: _custom, ...rest } = row;
  return rest as T;
}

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
