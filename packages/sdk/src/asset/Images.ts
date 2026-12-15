/**
 * 图片模型那一格：根上的 `app.images`（`TRD.md` §8 点名的那一格）。
 *
 * 它**只在配了图片模型时才在**：`generate_image` 的可用性就靠这一点声明（`requires: "images"`，§5.2 的
 * 两条判据之一），没配图片模型的宿主上根上没有这一格，装配那一道 `missing-domain` 筛于是不把那把工具
 * 报给模型。所以 `App.images` 是一格 getter，不是构造时定下的字段：配置在 `start()` 里才读进来，
 * 而问「这台宿主有没有图片模型」的时刻在装配那一拍。
 *
 * 为什么它不只是一个「有没有」的标记：摆在根上却没人读，就是 §16 说的那种位置。真读它的是
 * `GenerateImageTool`（那几台模型、点名的哪一台、没有点名时用哪一台 —— 旧版
 * `reference/agents/packages/sdk/src/tools/builtin/GenerateImageTool.ts:126-134` 的同一套挑法）。
 */
import type { Config, ConfigImageModel } from "../config/Config.js";
import type { Settings } from "../settings/Settings.js";

export class Images {
  constructor(
    private readonly config: Config,
    private readonly settings: Settings,
  ) {}

  /** 配着的图片模型，按配置里的次序 */
  get models(): readonly ConfigImageModel[] {
    return this.config.imageModels;
  }

  /**
   * 这一次画图用哪一台：点名了就按 id 找，没点名用默认那一格，默认也没有就取第一台。
   *
   * 找不到就是找不到（返回 `undefined`）：点名的 id 不在、或者默认那一格指着一条已经删掉的模型 ——
   * 那是用户配置里的事实，调用那一侧回一句说得清的话，不在这里替他挑一台替身。
   */
  pick(id: string | null): ConfigImageModel | undefined {
    const wanted = id ?? this.settings.defaultImageModel;
    return wanted === null ? this.models[0] : this.models.find((one) => one.id === wanted);
  }
}
