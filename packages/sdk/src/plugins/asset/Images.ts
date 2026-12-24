import type { App } from "../../app/App.js";
import type { ImageModelRow } from "../models/records.js";

export type ImageDeps = Pick<App, "models" | "settings">;

export class Images {
  constructor(private readonly app: ImageDeps) {}

  get models(): readonly ImageModelRow[] {
    return this.app.models.imageModels();
  }

  pick(id: string | null): ImageModelRow | undefined {
    const wanted = id ?? this.app.settings.defaultImageModel;
    return wanted === null ? this.models[0] : this.models.find((one) => one.id === wanted);
  }
}
