import type { App } from "../../app/App.js";
import type { ConfigImageModel } from "../config/Config.js";

export type ImageDeps = Pick<App, "config" | "settings">;

export class Images {
  constructor(private readonly app: ImageDeps) {}

  get models(): readonly ConfigImageModel[] {
    return this.app.config.imageModels;
  }

  pick(id: string | null): ConfigImageModel | undefined {
    const wanted = id ?? this.app.settings.defaultImageModel;
    return wanted === null ? this.models[0] : this.models.find((one) => one.id === wanted);
  }
}
