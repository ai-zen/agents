import type { App } from "../../app/App.js";
import { describe, textOf } from "../../app/document.js";
import { HostError } from "../../app/errors.js";
import type { Translator } from "../../app/translator/index.js";
import {
  EMPTY_MODELS_ROWS,
  modelsFileAt,
  parseModelsDocument,
  writeModelsDocument,
  type ModelsDocumentRows,
  type ModelsFile,
} from "./file.js";
import { assertNotFactoryRow, factoryRowsOf, isFileRow, withoutCustom } from "./catalog.js";
import { CATALOG_GROUPS, type CatalogGroup } from "./read.js";
import { readEndpoint, readImageModel, readTextModel, reportUnknownCatalogFields } from "./read.js";
import type { EndpointRow, ImageModelRow, TextModelRow, TextModelWithEndpoint } from "./records.js";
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

export type ModelsDeps = Pick<
  App,
  "paths" | "seed" | "settings" | "sessions" | "workspaces" | "log" | "translator"
>;

type RawRow = Readonly<Record<string, unknown>>;

interface SettingsRows {
  rows(): readonly { readonly key: string; readonly value: unknown }[];
}

const DEFAULT_KEYS = [
  "default_model",
  "default_image_model",
  "default_migration_model",
  "naming_model",
  "default_agent",
] as const;

export class Models {
  private readonly file: ModelsFile;

  private rawFile: ModelsDocumentRows = EMPTY_MODELS_ROWS;

  private effectiveRaw: ModelsDocumentRows = EMPTY_MODELS_ROWS;

  private endpointRows: EndpointRow[] = [];

  private textModelRows: TextModelRow[] = [];

  private imageModelRows: ImageModelRow[] = [];

  private readonly endpointById = new Map<string, EndpointRow>();

  private readonly textModelById = new Map<string, TextModelRow>();

  private unknownSaid: ReadonlySet<string> = new Set();

  private broken: string | undefined;

  private brokenSaid = "";

  constructor(private readonly app: ModelsDeps) {
    this.file = modelsFileAt(app.paths.modelsFile);
  }

  private get where(): string {
    return this.app.paths.modelsFile;
  }

  private get t(): Translator {
    return this.app.translator.t;
  }

  async reload(): Promise<void> {
    let text: string;
    try {
      text = await this.file.read();
    } catch (cause) {
      this.markBroken(
        this.t("无法读取「{file}」：{why}", { file: this.where, why: describe(cause) }),
      );
      this.rawFile = EMPTY_MODELS_ROWS;
      this.applyRaw(this.mergeRaw());
      return;
    }

    const parsed = parseModelsDocument(text, this.where, this.app.log, this.t);
    if (!parsed.ok) {
      this.markBroken(parsed.why);
      this.rawFile = EMPTY_MODELS_ROWS;
      this.applyRaw(this.mergeRaw());
      return;
    }

    if (parsed.legacy) {
      try {
        await writeModelsDocument(this.where, parsed.rows);
      } catch (cause) {
        this.app.log.warn(
          this.t("无法写回迁移后的模型配置「{file}」：{why}", {
            file: this.where,
            why: describe(cause),
          }),
        );
      }
    }

    this.broken = undefined;
    this.brokenSaid = "";
    this.rawFile = parsed.rows;
    this.applyRaw(this.mergeRaw());
  }

  endpoints(): EndpointRow[] {
    return [...this.endpointRows];
  }

  text_models(): TextModelRow[] {
    return [...this.textModelRows];
  }

  image_models(): ImageModelRow[] {
    return [...this.imageModelRows];
  }

  pickImageModel(id: string | null): ImageModelRow | undefined {
    const wanted = id ?? this.app.settings.default_image_model;
    return wanted === null
      ? this.image_models()[0]
      : this.image_models().find((one) => one.id === wanted);
  }

  endpoint(id: string): EndpointRow | undefined {
    return this.endpointById.get(id);
  }

  model(id: string): TextModelWithEndpoint | undefined {
    const model = this.textModelById.get(id);
    if (model === undefined) return undefined;
    const endpoint = this.endpointById.get(model.endpoint_id);
    if (endpoint === undefined || endpoint.base_url === "") return undefined;
    return { model, endpoint };
  }

  async createEndpoint(endpoint: Record<string, unknown>): Promise<EndpointRow> {
    this.assertWritable();
    await this.write(createEndpoint(this.document(), endpoint, this.t));
    return written(this.endpoint(textOf(endpoint.id) ?? ""), "endpoint");
  }

  async updateEndpoint(id: string, change: Record<string, unknown>): Promise<EndpointRow> {
    this.assertWritable();
    await this.write(updateEndpoint(this.document(), id, change, this.t));
    return written(this.endpoint(id), "endpoint");
  }

  async removeEndpoint(id: string): Promise<{ changed: boolean }> {
    this.assertWritable();
    assertNotFactoryRow(this.app.seed.models, "endpoints", id, this.t);
    await this.write(removeEndpoint(this.document(), id, this.t));
    return { changed: true };
  }

  async createTextModel(model: Record<string, unknown>): Promise<TextModelRow> {
    this.assertWritable();
    await this.write(createModel(this.app.seed.models, this.document(), model, this.t));
    return written(this.textModelById.get(textOf(model.id) ?? ""), "text model");
  }

  async updateTextModel(id: string, change: Record<string, unknown>): Promise<TextModelRow> {
    this.assertWritable();
    await this.write(updateModel(this.app.seed.models, this.document(), id, change, this.t));
    return written(this.textModelById.get(id), "text model");
  }

  async removeTextModel(id: string): Promise<{ changed: boolean }> {
    this.assertWritable();
    assertNotFactoryRow(this.app.seed.models, "text_models", id, this.t);
    await this.redirectDefaults((document) =>
      removeModel(this.app.seed.models, this.app.seed.settings, document, id, this.t),
    );
    await this.write(
      removeModel(this.app.seed.models, this.app.seed.settings, this.document(), id, this.t),
    );
    return { changed: true };
  }

  async resetTextModel(id: string): Promise<TextModelRow> {
    this.assertWritable();
    await this.write(resetModel(this.app.seed.models, this.document(), id, this.t));
    return written(this.textModelById.get(id), "text model");
  }

  async createImageModel(model: Record<string, unknown>): Promise<ImageModelRow> {
    this.assertWritable();
    await this.write(createImageModel(this.document(), model, this.t));
    const id = textOf(model.id) ?? "";
    return written(
      this.image_models().find((row) => row.id === id),
      "image model",
    );
  }

  async updateImageModel(id: string, change: Record<string, unknown>): Promise<ImageModelRow> {
    this.assertWritable();
    await this.write(updateImageModel(this.document(), id, change, this.t));
    return written(
      this.image_models().find((row) => row.id === id),
      "image model",
    );
  }

  async removeImageModel(id: string): Promise<{ changed: boolean }> {
    this.assertWritable();
    assertNotFactoryRow(this.app.seed.models, "image_models", id, this.t);
    await this.redirectDefaults((document) =>
      removeImageModel(this.app.seed.models, this.app.seed.settings, document, id, this.t),
    );
    await this.write(
      removeImageModel(this.app.seed.models, this.app.seed.settings, this.document(), id, this.t),
    );
    return { changed: true };
  }

  async resetImageModel(id: string): Promise<ImageModelRow> {
    this.assertWritable();
    await this.write(resetImageModel(this.app.seed.models, this.document(), id, this.t));
    return written(
      this.image_models().find((row) => row.id === id),
      "image model",
    );
  }

  private assertWritable(): void {
    if (this.broken === undefined) return;
    throw new HostError(
      "config-unreadable",
      this.t("未写入任何内容：{why}", { why: this.broken }),
      {
        file: this.where,
        why: this.broken,
      },
    );
  }

  private markBroken(why: string): void {
    this.broken = why;
    if (this.brokenSaid === why) return;
    this.brokenSaid = why;
    this.app.log.error(why);
  }

  private mergeRaw(): ModelsDocumentRows {
    const factory = this.app.seed.models;
    return {
      endpoints: mergeGroup(factoryRowsOf(factory, "endpoints"), this.rawFile.endpoints),
      text_models: mergeGroup(factoryRowsOf(factory, "text_models"), this.rawFile.text_models),
      image_models: mergeGroup(factoryRowsOf(factory, "image_models"), this.rawFile.image_models),
    };
  }

  private applyRaw(rows: ModelsDocumentRows): void {
    this.effectiveRaw = rows;
    this.unknownSaid = reportUnknownCatalogFields(rows, this.unknownSaid, this.app.log, this.t);

    const endpoints: EndpointRow[] = [];
    const endpointById = new Map<string, EndpointRow>();
    for (const raw of rows.endpoints) {
      const row = readEndpoint(raw, this.app.log, this.t);
      if (row === undefined) continue;
      endpoints.push(row);
      endpointById.set(row.id, row);
    }

    const text_models: TextModelRow[] = [];
    const textModelById = new Map<string, TextModelRow>();
    for (const raw of rows.text_models) {
      const row = readTextModel(raw, this.app.log, this.t);
      if (row === undefined) continue;
      text_models.push(row);
      textModelById.set(row.id, row);
    }

    const image_models: ImageModelRow[] = [];
    for (const raw of rows.image_models) {
      const row = readImageModel(raw);
      if (row === undefined) continue;
      image_models.push(row);
    }

    this.endpointRows = endpoints;
    this.textModelRows = text_models;
    this.imageModelRows = image_models;
    this.endpointById.clear();
    for (const [id, row] of endpointById) this.endpointById.set(id, row);
    this.textModelById.clear();
    for (const [id, row] of textModelById) this.textModelById.set(id, row);
  }

  private document(settings: SettingsRows = this.app.settings): Record<string, unknown> {
    const document: Record<string, unknown> = {
      endpoints: this.effectiveRaw.endpoints,
      text_models: this.effectiveRaw.text_models,
      image_models: this.effectiveRaw.image_models,
    };
    for (const row of settings.rows()) {
      if (row.value === null || row.value === undefined) continue;
      document[row.key] = row.value;
    }
    return document;
  }

  private async write(patch: Readonly<Record<string, unknown>>): Promise<void> {
    this.assertWritable();

    const next: Record<CatalogGroup, readonly RawRow[]> = {
      endpoints: this.rawFile.endpoints,
      text_models: this.rawFile.text_models,
      image_models: this.rawFile.image_models,
    };
    for (const group of CATALOG_GROUPS) {
      const rows = patch[group];
      if (rows === undefined) continue;
      next[group] = rowsOf(rows)
        .filter((row) => isFileRow(this.app.seed.models, group, row))
        .map(withoutCustom);
    }

    for (const key of DEFAULT_KEYS) {
      if (!(key in patch)) continue;
      const value = patch[key];
      if (typeof value === "string") await this.app.settings.write(key, value);
      else await this.app.settings.reset(key);
    }

    await writeModelsDocument(this.where, next);
    await this.reload();
    await this.app.sessions.refreshModels();
  }

  private async redirectDefaults(
    patchOf: (document: Record<string, unknown>) => Readonly<Record<string, unknown>>,
  ): Promise<void> {
    this.assertWritable();
    for (const workspace of await this.app.workspaces.list()) {
      const scope = await this.app.settings.forCwd(workspace.cwd);
      const patch = patchOf(this.document(scope));
      for (const row of scope.rows()) {
        if (row.layer !== "workspace" || !(row.key in patch)) continue;
        const value = patch[row.key];
        if (typeof value === "string") await scope.write(row.key, value);
        else await scope.reset(row.key);
      }
    }
  }
}

function written<T>(row: T | undefined, what: string): T {
  if (row === undefined) throw new Error(`the catalog write left no ${what}`);
  return row;
}

function mergeGroup(factory: readonly RawRow[], user: readonly RawRow[]): RawRow[] {
  const byId = new Map<string, RawRow>();
  for (const row of user) {
    const id = typeof row.id === "string" ? row.id : "";
    if (id === "") continue;
    byId.set(id, row);
  }
  const taken = new Set<string>();
  for (const row of factory) {
    if (typeof row.id === "string") taken.add(row.id);
  }
  return [
    ...factory.map((row) => {
      const id = typeof row.id === "string" ? row.id : "";
      return byId.get(id) ?? row;
    }),
    ...user.filter((row) => {
      const id = typeof row.id === "string" ? row.id : "";
      return id !== "" && !taken.has(id);
    }),
  ];
}

function rowsOf(value: unknown): readonly RawRow[] {
  if (!Array.isArray(value)) return [];
  return value.map((row) => row as RawRow);
}
