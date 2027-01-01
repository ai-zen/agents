import type { App } from "../../app/App.js";
import { HostError } from "../../app/errors.js";
import type { FactoryModelsDocument } from "../../app/seed.js";
import type { Translator } from "../../app/translator/index.js";
import type { CatalogGroup } from "./read.js";
import type { EndpointRow, ImageModelRow, TextModelRow } from "./records.js";

export { CATALOG_GROUPS } from "./read.js";
export type { CatalogGroup } from "./read.js";

export function merged<T extends { readonly id?: unknown }>(
  factory: readonly T[],
  user: readonly T[],
): T[] {
  const idOf = (row: T): string => (typeof row.id === "string" ? row.id : "");
  const byId = new Map<string, T>();
  for (const row of user) {
    const id = idOf(row);
    if (id !== "") byId.set(id, row);
  }
  const taken = new Set<string>();
  for (const row of factory) {
    const id = idOf(row);
    if (id !== "") taken.add(id);
  }
  return [
    ...factory.map((row) => byId.get(idOf(row)) ?? row),
    ...user.filter((row) => {
      const id = idOf(row);
      return id !== "" && !taken.has(id);
    }),
  ];
}

export function factoryRowsOf(
  factory: FactoryModelsDocument,
  group: CatalogGroup,
): readonly Readonly<Record<string, unknown>>[] {
  return factory[group].map((row) => row as unknown as Readonly<Record<string, unknown>>);
}

function factoryRowOf(
  factory: FactoryModelsDocument,
  group: CatalogGroup,
  id: string,
): Readonly<Record<string, unknown>> | undefined {
  return factoryRowsOf(factory, group).find((row) => row.id === id);
}

export function assertNotFactoryRow(
  factory: FactoryModelsDocument,
  group: CatalogGroup,
  id: string,
  t: Translator,
): void {
  if (factoryRowOf(factory, group, id) === undefined) return;
  if (group === "endpoints") {
    throw new HostError(
      "endpoint-factory-managed",
      t(
        'Endpoint "{id}" is built into the product: it is defined in code and the store holds no record of it, so it cannot be deleted (only endpoints you created yourself can be deleted)',
        { id },
      ),
      { entity: "endpoint", endpoint_id: id },
    );
  }
  if (group === "text_models") {
    throw new HostError(
      "model-on-catalog-endpoint",
      t(
        'Model "{id}" is built into the product: its name, family, context window and thinking levels are decided by code and the store holds no record of it, so it cannot be modified or deleted',
        { id },
      ),
      { entity: "model", model_id: id },
    );
  }
  throw new HostError(
    "image-model-factory-managed",
    t(
      'Image model "{id}" is built into the product (defined in code) and cannot be deleted; run reset to restore the factory definition (only image models you created yourself can be deleted)',
      { id },
    ),
    { entity: "imageModel", image_model_id: id },
  );
}

export function withoutCustom<T extends Readonly<Record<string, unknown>>>(row: T): T {
  if (!("custom" in row)) return row;
  const { custom: _custom, ...rest } = row;
  return rest as T;
}

export function isFileRow(
  factory: FactoryModelsDocument,
  group: CatalogGroup,
  row: Readonly<Record<string, unknown>>,
): boolean {
  const id = String(row.id);
  const factoryRow = factoryRowOf(factory, group, id);
  if (factoryRow === undefined) return true;
  return JSON.stringify(withoutCustom(row)) !== JSON.stringify(withoutCustom(factoryRow));
}

export function listEndpoints(app: Pick<App, "models">): readonly EndpointRow[] {
  return app.models.endpoints();
}

export function listModels(app: Pick<App, "models">): readonly TextModelRow[] {
  return app.models.text_models();
}

export function listImageModels(app: Pick<App, "models">): readonly ImageModelRow[] {
  return app.models.image_models();
}
