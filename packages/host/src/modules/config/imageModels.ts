import { DEFAULT_APP_CONFIG } from "@ai-zen/agents-sdk";
import type { AppConfig, ImageModelDefinition } from "@ai-zen/agents-sdk";

import { HostError } from "../../infra/errors.js";
import type { Translator } from "../i18n/index.js";
import type { GeneralConfig } from "./general.js";

export interface ImageModelDeps {
  /** 内存里那一份配置：读它、写也经过它（`GeneralConfig.write` 是唯一的写盘口） */
  readonly general: GeneralConfig;
  readonly t: Translator;
}

/**
 * 图片模型的增删改。
 *
 * 图片模型归用户：没有「代码才知道的事实」这类东西（族、窗口、档位都在文本模型那一侧），名字、
 * 端点、默认尺寸与质量都填得出来。出厂那几条只在配置里根本没有这一格时播种一次
 * （`syncManagedConfig`），此后与用户自建的一样可改可删，删了不会再回来。
 */
export class ImageModelService {
  constructor(private readonly deps: ImageModelDeps) {}

  async add(model: ImageModelDefinition): Promise<AppConfig> {
    const current = this.deps.general.read();
    const imageModels = current.imageModels ?? [];
    if (imageModels.some((item) => item.id === model.id)) {
      throw new HostError(
        "conflict",
        this.deps.t("已经有 id 为 {imageModelId} 的图片模型了", { imageModelId: model.id }),
        { entity: "imageModel", imageModelId: model.id },
      );
    }

    this.assertEndpoint(model, current);
    // 写一笔就归用户：新建的这一条不是出厂清单里的（同 id 的已被上面拒掉），但显式标上，
    // 免得「id 恰好与将来出厂新增的那条撞名」时被静默接管
    const created: ImageModelDefinition = { ...model, custom: true };
    return this.write({ ...current, imageModels: [...imageModels, created] });
  }

  async update(id: string, change: Partial<Omit<ImageModelDefinition, "id">>): Promise<AppConfig> {
    const current = this.deps.general.read();
    const imageModels = current.imageModels ?? [];
    const found = imageModels.find((item) => item.id === id);
    if (found === undefined) throw this.notFound(id);

    // 改了就是用户的那一条：同一笔里标成 `custom`，之后不再被出厂清单覆盖（`reset` 才交回去）
    const next: ImageModelDefinition = { ...found, ...change, custom: true };
    this.assertEndpoint(next, current);
    return this.write({
      ...current,
      imageModels: imageModels.map((item) => (item.id === id ? next : item)),
    });
  }

  /**
   * 删图片模型。`defaultImageModel` 指着它的，改指同端点剩余的第一条，同端点一条不剩就
   * 清空（`undefined`）。
   *
   * 与 `ModelService.remove` 里 `redirect` 那一格是同一套规则：只改指同端点的，跨端点改指
   * 等于把图片请求发去另一家服务商；而默认项指着一个已经不在的模型比这更糟，所以这一格必须
   * 当场改掉。两处不共用一段代码（一个是模型、一个是图片模型，字段名也不同），规则共用一句话。
   */
  async remove(id: string): Promise<AppConfig> {
    const current = this.deps.general.read();
    const imageModels = current.imageModels ?? [];
    const removed = imageModels.find((item) => item.id === id);
    if (removed === undefined) throw this.notFound(id);
    this.assertNotFactoryManaged(removed);

    const remaining = imageModels.filter((item) => item.id !== id);
    const replacement = remaining.find((item) => item.endpointId === removed.endpointId)?.id;

    return this.write({
      ...current,
      imageModels: remaining,
      defaultImageModel: current.defaultImageModel === id ? replacement : current.defaultImageModel,
    });
  }

  /**
   * 恢复出厂：整条换回出厂清单里同 id 的那一条，`custom` 置回 `false`（重新归入托管）。
   * 与 `ModelService.reset` 同一条口径：整条换，不是把出厂那几格叠到用户那份上。
   */
  async reset(id: string): Promise<AppConfig> {
    const current = this.deps.general.read();
    const imageModels = current.imageModels ?? [];
    const found = imageModels.find((item) => item.id === id);
    if (found === undefined) throw this.notFound(id);

    const factory = DEFAULT_APP_CONFIG.imageModels?.find((item) => item.id === id);
    if (factory === undefined) {
      throw new HostError(
        "not_found",
        this.deps.t("「{imageModelId}」不是出厂的那几个图片模型之一", { imageModelId: id }),
        { entity: "imageModel", imageModelId: id },
      );
    }

    // 整条换回出厂那份，并交还托管（`custom: false` 明确写出来，不留一个「缺省」让人猜）
    const next: ImageModelDefinition = { ...factory, custom: false };
    this.assertEndpoint(next, current);
    return this.write({
      ...current,
      imageModels: imageModels.map((item) => (item.id === id ? next : item)),
    });
  }

  private write(next: AppConfig): Promise<AppConfig> {
    return this.deps.general.write(next);
  }

  /**
   * 图模挂在哪个端点上，与模型是同一条判据（`ModelService.assertWritable` 的第一条）：
   * 端点不在的话，这个图模要到真去生成图片那一刻才失败。
   */
  /**
   * 出厂托管的那几条不许删。
   *
   * 删了它，`syncManagedConfig` 下一次启动看到「出厂清单里有、配置里没有」会当作「这一格整个
   * 缺席」把整份清单播回来 —— 用户看到的就是「删了它自己又回来了」。所以出口在这里：想留自己
   * 那份就改它（改了就归你，随便删），不想要就别选它。
   */
  private assertNotFactoryManaged(model: ImageModelDefinition): void {
    if (model.custom === true) return;
    if (!(DEFAULT_APP_CONFIG.imageModels ?? []).some((item) => item.id === model.id)) return;

    throw new HostError(
      "invalid_params",
      this.deps.t(
        "「{imageModelId}」是出厂带的那一条，不能删：改它就归你（改完随便删），不想要就别选它",
        { imageModelId: model.id },
      ),
      { entity: "imageModel", imageModelId: model.id },
    );
  }

  private assertEndpoint(model: ImageModelDefinition, config: AppConfig): void {
    if (config.endpoints.some((endpoint) => endpoint.id === model.endpointId)) return;
    throw new HostError(
      "config_invalid",
      this.deps.t("找不到 id 为 {endpointId} 的端点", { endpointId: model.endpointId }),
    );
  }

  private notFound(id: string): HostError {
    return new HostError(
      "not_found",
      this.deps.t("找不到 id 为 {imageModelId} 的图片模型", { imageModelId: id }),
    );
  }
}
