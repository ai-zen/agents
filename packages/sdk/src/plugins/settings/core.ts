import type { FactorySettingsDocument } from "../../app/seed.js";
import type { Settings } from "./Settings.js";

export function registerCoreSettings(settings: Settings, factory: FactorySettingsDocument): void {
  settings.register({
    key: "language",
    type: "string",
    values: ["en", "zh"],
    default: factory.language,
    title: "语言",
    label: "宿主输出内容使用的语言",
  });
  settings.register({
    key: "autoTitle",
    type: "boolean",
    default: factory.autoTitle,
    title: "自动命名",
    label: "新会话首次回复后是否自动生成会话名称",
  });
  settings.register({
    key: "maxToolOutput",
    type: "number",

    range: { min: 1 },
    default: factory.maxToolOutput,
    title: "工具输出上限",
    label: "单次工具调用输出提供给模型的最大字符数",
  });
  settings.register({
    key: "abortedStrategy",
    type: "string",
    values: ["keep", "drop"],
    default: factory.abortedStrategy,
    title: "中断的回合",
    label: "被中断的回合是保留进下一轮请求（缺的工具结果补一条中断结果，正文写理由），还是整块丢掉",
  });
  settings.register({
    key: "defaultAgent",
    type: "string",
    choices: "agents",
    default: factory.defaultAgent,
    title: "默认助手定义",
    label: "未指定助手时使用的助手定义",
  });
  settings.register({
    key: "defaultModel",
    type: "string",
    choices: "models",
    default: null,
    title: "默认模型",
    label: "会话与助手定义均未指定时使用的模型",
  });
  settings.register({
    key: "defaultMigrationModel",
    type: "string",
    choices: "models",
    default: factory.defaultMigrationModel,
    title: "迁移模型",
    label: "迁移使用的模型",
  });
  settings.register({
    key: "defaultImageModel",
    type: "string",
    choices: "imageModels",
    default: factory.defaultImageModel,
    title: "默认图片模型",
    label: "未指定图片模型时使用的图片模型",
  });
  settings.register({
    key: "namingModel",
    type: "string",
    choices: "models",
    default: null,
    title: "命名模型",
    label: "新会话命名使用的模型",
  });
  settings.register({
    key: "viewMode",
    type: "string",
    values: ["detailed", "brief"],
    default: factory.viewMode,
    title: "显示级别",
    label: "终端回复的显示级别（详细 / 简洁）",
  });
  settings.register({
    key: "bellOnIdle",
    type: "boolean",
    default: factory.bellOnIdle,
    title: "空闲响铃",
    label: "一轮结束或需要作答时，若已经十秒没有按键就在终端响铃",
  });
}
