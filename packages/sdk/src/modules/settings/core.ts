/**
 * 核心自己那十格设置（`TRD.md` §18.2）：十二格里除「自动刷新的时机」那一格之外的十格，主人是核心，登记
 * 发生在 `App` 构造那一刻。2026-12-19 追加 `viewMode`（终端 TUI 的简洁 / 详细显示档位）后是十一格。
 *
 * 默认值从注入的出厂 `config.json` 文档取（`AppDeps.seed.config`）：`TRD.md` §12 说出厂清单是**默认实现**、
 * 只能在构造时注入、不得直接引用 —— 于是换一套出厂清单的宿主，它的默认值跟着换，而登记这一处一个数都
 * 不写死。默认值仍然只有这一处（它们随登记一起进那一份内置设置对象）：读的地方不再兜第二份。
 *
 * 五个默认项里有两格出厂不预设（全局兜底模型与取名模型：得先有密钥、有模型），它们的默认值是 `null`
 * ——「没指」是一个正常状态，不是缺省没补。
 *
 * 为什么不把这几格留在各域自己那里：一格设置的默认值写两处时，用户读到的是这个数、实际跑的是那个数，
 * 而两处都觉得自己对（`prd/14-settings.md` 的「每一格只有一个默认值」）。
 */
import type { FactoryConfigDocument } from "../../app/seed.js";
import type { Settings } from "./Settings.js";

/** 十一格登记（2026-12-19 追加 `viewMode`）；`factory` 是装配方交进来的那一份出厂文档 */
export function registerCoreSettings(settings: Settings, factory: FactoryConfigDocument): void {
  settings.register({
    key: "language",
    type: "string",
    values: ["en", "zh"],
    default: factory.language,
    label: "宿主自己说的每一句话用哪一种语言",
  });
  settings.register({
    key: "autoTitle",
    type: "boolean",
    default: factory.autoTitle,
    label: "新会话第一次答完之后，要不要让模型顺手给它起个名字",
  });
  settings.register({
    key: "maxToolOutput",
    type: "number",
    // 正数：上限为零会让每一把工具都只剩一句警告，负数更无意义（旧的那一格写坏了回落到出厂值，
    // 新形状下写坏了就是这一次写入被拒 —— 值与那个数都在登记这一处）
    range: { min: 1 },
    default: factory.maxToolOutput,
    label: "一次工具调用的输出最多给模型看多少（字符数）",
  });
  settings.register({
    key: "abortedMessageStrategy",
    type: "string",
    values: ["keep", "drop"],
    default: factory.abortedMessageStrategy,
    label: "被打断的那一刻，模型已经吐出来的内容留不留",
  });
  settings.register({
    key: "abortedToolRoundStrategy",
    type: "string",
    values: ["fill", "drop"],
    default: factory.abortedToolRoundStrategy,
    label: "被打断的那一组工具调用怎么归",
  });
  settings.register({
    key: "defaultAgent",
    type: "string",
    choices: "agents",
    default: factory.defaultAgent,
    label: "不指名助手时用哪一条定义",
  });
  settings.register({
    key: "defaultModel",
    type: "string",
    choices: "models",
    default: null,
    label: "会话与定义都没有指明时用哪一台模型",
  });
  settings.register({
    key: "defaultMigrationModel",
    type: "string",
    choices: "models",
    default: factory.defaultMigrationModel,
    label: "迁移那一趟用哪一台模型",
  });
  settings.register({
    key: "defaultImageModel",
    type: "string",
    choices: "imageModels",
    default: factory.defaultImageModel,
    label: "画图不指名时用哪一条图片模型",
  });
  settings.register({
    key: "namingModel",
    type: "string",
    choices: "models",
    default: null,
    label: "给新会话起名时用哪一台模型",
  });
  settings.register({
    key: "viewMode",
    type: "string",
    values: ["detailed", "brief"],
    default: factory.viewMode,
    label: "终端里回答的显示档位（详细 / 简洁）",
  });
}
