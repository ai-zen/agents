import type { FactoryConfigDocument } from "../../app/seed.js";
import type { Settings } from "./Settings.js";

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
