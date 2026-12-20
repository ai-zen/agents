import type { FactoryConfigDocument } from "../../app/seed.js";
import type { Settings } from "./Settings.js";

export function registerCoreSettings(settings: Settings, factory: FactoryConfigDocument): void {
  settings.register({
    key: "language",
    type: "string",
    values: ["en", "zh"],
    default: factory.language,
    label: "宿主输出内容使用的语言",
  });
  settings.register({
    key: "autoTitle",
    type: "boolean",
    default: factory.autoTitle,
    label: "新会话首次回复后是否自动生成会话名称",
  });
  settings.register({
    key: "maxToolOutput",
    type: "number",

    range: { min: 1 },
    default: factory.maxToolOutput,
    label: "单次工具调用输出提供给模型的最大字符数",
  });
  settings.register({
    key: "abortedMessageStrategy",
    type: "string",
    values: ["keep", "drop"],
    default: factory.abortedMessageStrategy,
    label: "请求中断时是否保留模型已输出的内容",
  });
  settings.register({
    key: "abortedToolRoundStrategy",
    type: "string",
    values: ["fill", "drop"],
    default: factory.abortedToolRoundStrategy,
    label: "中断时工具调用组的处理方式",
  });
  settings.register({
    key: "defaultAgent",
    type: "string",
    choices: "agents",
    default: factory.defaultAgent,
    label: "未指定助手时使用的助手定义",
  });
  settings.register({
    key: "defaultModel",
    type: "string",
    choices: "models",
    default: null,
    label: "会话与助手定义均未指定时使用的模型",
  });
  settings.register({
    key: "defaultMigrationModel",
    type: "string",
    choices: "models",
    default: factory.defaultMigrationModel,
    label: "迁移使用的模型",
  });
  settings.register({
    key: "defaultImageModel",
    type: "string",
    choices: "imageModels",
    default: factory.defaultImageModel,
    label: "未指定图片模型时使用的图片模型",
  });
  settings.register({
    key: "namingModel",
    type: "string",
    choices: "models",
    default: null,
    label: "新会话命名使用的模型",
  });
  settings.register({
    key: "viewMode",
    type: "string",
    values: ["detailed", "brief"],
    default: factory.viewMode,
    label: "终端回复的显示级别（详细 / 简洁）",
  });
}
