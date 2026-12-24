import type { App } from "../../app/App.js";
import {
  assertNotFactoryRow,
  catalogDocument,
  listEndpoints,
  listImageModels,
  listModels,
  redirectProjectDefaults,
  writeCatalog,
} from "./catalog.js";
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
import type { EndpointRow, ImageModelRow, TextModelRow } from "./records.js";

export type ModelsDeps = Pick<
  App,
  "store" | "seed" | "settings" | "config" | "sessions" | "workspaces" | "translator"
>;

export class Models {
  constructor(private readonly app: ModelsDeps) {}

  endpoints(): EndpointRow[] {
    return [...listEndpoints(this.app)];
  }

  async createEndpoint(endpoint: Record<string, unknown>): Promise<EndpointRow[]> {
    await this.write(createEndpoint(this.document(), endpoint, this.app.translator.t));
    return this.endpoints();
  }

  async updateEndpoint(id: string, change: Record<string, unknown>): Promise<EndpointRow[]> {
    await this.write(updateEndpoint(this.document(), id, change, this.app.translator.t));
    return this.endpoints();
  }

  async removeEndpoint(id: string): Promise<EndpointRow[]> {
    assertNotFactoryRow(this.app.seed.config, "endpoints", id, this.app.translator.t);
    await this.write(removeEndpoint(this.document(), id, this.app.translator.t));
    return this.endpoints();
  }

  textModels(): TextModelRow[] {
    return [...listModels(this.app)];
  }

  async createTextModel(model: Record<string, unknown>): Promise<TextModelRow[]> {
    await this.write(
      createModel(this.app.seed.config, this.document(), model, this.app.translator.t),
    );
    return this.textModels();
  }

  async updateTextModel(id: string, change: Record<string, unknown>): Promise<TextModelRow[]> {
    await this.write(
      updateModel(this.app.seed.config, this.document(), id, change, this.app.translator.t),
    );
    return this.textModels();
  }

  async removeTextModel(id: string): Promise<TextModelRow[]> {
    assertNotFactoryRow(this.app.seed.config, "models", id, this.app.translator.t);
    await this.redirectDefaults((document) =>
      removeModel(this.app.seed.config, document, id, this.app.translator.t),
    );
    await this.write(removeModel(this.app.seed.config, this.document(), id, this.app.translator.t));
    return this.textModels();
  }

  async resetTextModel(id: string): Promise<TextModelRow[]> {
    await this.write(resetModel(this.app.seed.config, this.document(), id, this.app.translator.t));
    return this.textModels();
  }

  imageModels(): ImageModelRow[] {
    return [...listImageModels(this.app)];
  }

  async createImageModel(model: Record<string, unknown>): Promise<ImageModelRow[]> {
    await this.write(createImageModel(this.document(), model, this.app.translator.t));
    return this.imageModels();
  }

  async updateImageModel(id: string, change: Record<string, unknown>): Promise<ImageModelRow[]> {
    await this.write(updateImageModel(this.document(), id, change, this.app.translator.t));
    return this.imageModels();
  }

  async removeImageModel(id: string): Promise<ImageModelRow[]> {
    assertNotFactoryRow(this.app.seed.config, "imageModels", id, this.app.translator.t);
    await this.redirectDefaults((document) =>
      removeImageModel(this.app.seed.config, document, id, this.app.translator.t),
    );
    await this.write(
      removeImageModel(this.app.seed.config, this.document(), id, this.app.translator.t),
    );
    return this.imageModels();
  }

  async resetImageModel(id: string): Promise<ImageModelRow[]> {
    await this.write(
      resetImageModel(this.app.seed.config, this.document(), id, this.app.translator.t),
    );
    return this.imageModels();
  }

  private document(): Record<string, unknown> {
    return catalogDocument(this.app);
  }

  private async write(patch: Readonly<Record<string, unknown>>): Promise<void> {
    await writeCatalog(this.app, patch);
  }

  private async redirectDefaults(
    patchOf: (document: Record<string, unknown>) => Readonly<Record<string, unknown>>,
  ): Promise<void> {
    await redirectProjectDefaults(this.app, patchOf);
  }
}
