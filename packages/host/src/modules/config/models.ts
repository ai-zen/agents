import {
  DEFAULT_APP_CONFIG,
  familyNames,
  isCatalogEndpoint,
  isKnownFamily,
} from "@ai-zen/agents-sdk";
import { REASONING_LEVELS } from "@ai-zen/agents-core";
import type { AppConfig, ModelDefinition } from "@ai-zen/agents-sdk";

import { HostError } from "../../infra/errors.js";
import type { Translator } from "../i18n/index.js";
import type { GeneralConfig } from "./general.js";

export interface ModelDeps {
  /** 内存里那一份配置：读它、写也经过它（`GeneralConfig.write` 是唯一的写盘口） */
  readonly general: GeneralConfig;
  readonly t: Translator;
}

/**
 * 模型的增删改。
 *
 * 三条写入门槛在这一层：SDK 的 `ConfigManager` 只负责读写，判断不了写进去之后还能不能用。
 * 端点不存在、族名不认识、档位越界，三种组合都写不出一份能发出去的请求。两条阈值不在模型上
 * （它们在 `AgentDefinition.tokenThresholds`），`handoff < guard` 因此由 `config/agents.ts` 的
 * `validated` 把关。
 */
export class ModelService {
  constructor(private readonly deps: ModelDeps) {}

  async add(model: ModelDefinition): Promise<AppConfig> {
    const current = this.deps.general.read();
    this.assertUserEndpoint(model.endpointId, "新增");
    // 与端点同一条规矩：id 是默认项与会话行引用它的方式，重名之后「引用的是哪一条」变成
    // 看谁赢 —— 那种配置不报错，只是让某一段会话悄悄换了个模型
    if (current.models.some((item) => item.id === model.id)) {
      throw new HostError(
        "conflict",
        this.deps.t("已经有 id 为 {modelId} 的模型了", { modelId: model.id }),
        { entity: "model", modelId: model.id },
      );
    }

    const next: ModelDefinition = { ...model };
    await this.assertWritable(next, current);
    return this.write({ ...current, models: [...current.models, next] });
  }

  async update(id: string, change: Partial<Omit<ModelDefinition, "id">>): Promise<AppConfig> {
    const current = this.deps.general.read();
    const found = current.models.find((model) => model.id === id);
    if (found === undefined) throw this.notFound(id);
    this.assertUserEndpoint(found.endpointId, "修改");

    // 能走到这里的只有自建端点上的模型：它们本来就是用户的，改完就是改完（`syncManagedConfig`
    // 不碰目录端点之外的条目，没有「重启之后被抹掉」这回事）
    const next: ModelDefinition = { ...found, ...change };
    await this.assertWritable(next, current);
    return this.write({
      ...current,
      models: current.models.map((model) => (model.id === id ? next : model)),
    });
  }

  async remove(id: string): Promise<AppConfig> {
    const current = this.deps.general.read();
    const removed = current.models.find((model) => model.id === id);
    if (removed === undefined) throw this.notFound(id);
    this.assertUserEndpoint(removed.endpointId, "删除");

    const models = current.models.filter((model) => model.id !== id);
    // 只改指同端点的第一条剩余模型：跨端点改指等于把请求发去另一家服务商，那件事由人决定
    const replacement = models.find((model) => model.endpointId === removed.endpointId)?.id;
    const redirect = (target: string | undefined): string | undefined =>
      target === id ? replacement : target;

    return this.write({
      ...current,
      models,
      defaultModel: redirect(current.defaultModel),
      defaultMigrationModel: redirect(current.defaultMigrationModel),
      namingModel: redirect(current.namingModel),
    });
  }

  /**
   * 恢复出厂：把这一条整条换回 `DEFAULT_APP_CONFIG` 里同 id 的那一条，并把 `custom` 置回
   * `false` —— 「换回出厂定义、然后重新归入托管」。
   *
   * 整条换，不是把出厂那几格叠到用户那份上：出厂之后要给用户的是「出厂长什么样」，
   * 用户此前加在这一条上的字段（自填的描述、额外参数）一并退场；否则「恢复出厂」之后界面上
   * 还留着他改过的痕迹，而下一次启动的出厂同步又会按出厂清单覆盖一次 —— 两个时刻不一样。
   *
   * 写之前照样过 `assertWritable`：出厂那条的端点可能已经被用户删掉了（端点是用户的财产，
   * 宿主不替用户补回来），这时写进去的就是一条指不到端点的模型。
   */
  async reset(id: string): Promise<AppConfig> {
    const current = this.deps.general.read();
    const found = current.models.find((model) => model.id === id);
    if (found === undefined) throw this.notFound(id);
    this.assertUserEndpoint(found.endpointId, "恢复出厂");

    const factory = DEFAULT_APP_CONFIG.models.find((model) => model.id === id);
    if (factory === undefined) {
      throw new HostError(
        "not_found",
        this.deps.t("「{modelId}」不是出厂的那几个模型之一", { modelId: id }),
        { entity: "model", modelId: id },
      );
    }

    const next: ModelDefinition = { ...factory };
    await this.assertWritable(next, current);
    return this.write({
      ...current,
      models: current.models.map((model) => (model.id === id ? next : model)),
    });
  }

  private write(next: AppConfig): Promise<AppConfig> {
    return this.deps.general.write(next, "models");
  }

  private async assertWritable(model: ModelDefinition, config: AppConfig): Promise<void> {
    if (!config.endpoints.some((endpoint) => endpoint.id === model.endpointId)) {
      throw new HostError(
        "config_invalid",
        this.deps.t("找不到 id 为 {endpointId} 的端点", { endpointId: model.endpointId }),
      );
    }

    // 族名必填：它是「这个模型说哪种方言」，缺了或写错都没有可发出去的形状
    if (!isKnownFamily(model.family)) {
      throw new HostError(
        "config_invalid",
        this.deps.t("未知的模型族 {family}，可选 {families}", {
          family: model.family ?? "（未填）",
          families: familyNames().join(" / "),
        }),
      );
    }

    // 档位是事实：写了的每一档都必须是那套封闭取值里的一个
    for (const level of model.reasoningLevels ?? []) {
      if (!REASONING_LEVELS.includes(level)) {
        throw new HostError(
          "config_invalid",
          this.deps.t("未知的思考档位 {level}，可选 {levels}", {
            level,
            levels: REASONING_LEVELS.join(" / "),
          }),
        );
      }
    }
  }

  /**
   * 目录端点上的模型只能由代码给：写它等于改一份会随发版覆盖掉的副本。
   *
   * 判据是「这条模型的端点认不认得」，不是一个可以勾的标记 —— 自建端点（目录里没有这个 id）
   * 上的模型仍然是用户的，那种端点的模型名与窗口代码写不出来。
   */
  private assertUserEndpoint(endpointId: string, action: string): void {
    if (!isCatalogEndpoint(endpointId)) return;

    throw new HostError(
      "invalid_params",
      this.deps.t("端点 {endpointId} 是内置目录，它上面的模型由代码提供，不能{action}", {
        endpointId,
        action,
      }),
      { entity: "model", endpointId },
    );
  }

  private notFound(id: string): HostError {
    return new HostError(
      "not_found",
      this.deps.t("找不到 id 为 {modelId} 的模型", { modelId: id }),
    );
  }
}
