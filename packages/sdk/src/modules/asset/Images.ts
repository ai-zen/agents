import type { Config, ConfigImageModel } from "../config/Config.js";
import type { Settings } from "../settings/Settings.js";

export class Images {
  constructor(
    private readonly config: Config,
    private readonly settings: Settings,
  ) {}

  get models(): readonly ConfigImageModel[] {
    return this.config.imageModels;
  }

  pick(id: string | null): ConfigImageModel | undefined {
    const wanted = id ?? this.settings.defaultImageModel;
    return wanted === null ? this.models[0] : this.models.find((one) => one.id === wanted);
  }
}
