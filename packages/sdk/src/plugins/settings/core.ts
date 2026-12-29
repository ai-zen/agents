import type { FactorySettingsDocument } from "../../app/seed.js";
import { VIEW_MODES, type Settings } from "./Settings.js";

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
    key: "auto_title",
    type: "boolean",
    default: factory.auto_title,
    title: "自动命名",
    label: "新会话首次回复后是否自动生成会话名称",
  });
  settings.register({
    key: "max_tool_output",
    type: "number",

    range: { min: 1 },
    default: factory.max_tool_output,
    title: "工具输出上限",
    label: "单次工具调用输出提供给模型的最大字符数",
  });
  settings.register({
    key: "aborted_strategy",
    type: "string",
    values: ["keep", "drop"],
    default: factory.aborted_strategy,
    title: "中断的回合",
    label: "被中断的回合是保留进下一轮请求（缺的工具结果补一条中断结果，正文写理由），还是整块丢掉",
  });
  settings.register({
    key: "default_agent",
    type: "string",
    choices: "agents",
    default: factory.default_agent,
    title: "默认助手定义",
    label: "未指定助手时使用的助手定义",
  });
  settings.register({
    key: "default_model",
    type: "string",
    choices: "models",
    default: null,
    title: "默认模型",
    label: "会话与助手定义均未指定时使用的模型",
  });
  settings.register({
    key: "default_migration_model",
    type: "string",
    choices: "models",
    default: factory.default_migration_model,
    title: "迁移模型",
    label: "迁移使用的模型",
  });
  settings.register({
    key: "default_image_model",
    type: "string",
    choices: "image_models",
    default: factory.default_image_model,
    title: "默认图片模型",
    label: "未指定图片模型时使用的图片模型",
  });
  settings.register({
    key: "naming_model",
    type: "string",
    choices: "models",
    default: null,
    title: "命名模型",
    label: "新会话命名使用的模型",
  });
  settings.register({
    key: "view_mode",
    type: "string",
    values: VIEW_MODES,
    default: factory.view_mode,
    title: "显示级别",
    label: "终端回复的显示级别（详细 / 简洁）",
  });
  settings.register({
    key: "bell_on_idle",
    type: "boolean",
    default: factory.bell_on_idle,
    title: "空闲响铃",
    label: "一轮结束或需要作答时，若已经十秒没有按键就在终端响铃",
  });
  settings.register({
    key: "child_reclaim_minutes",
    type: "number",
    range: { min: 0 },
    default: factory.child_reclaim_minutes,
    title: "子会话回收",
    label: "非主会话的叶子会话空闲多少分钟后只从内存停掉 agent（记录与历史保留）；0 表示不回收",
  });
  settings.register({
    key: "attend_silences_reply",
    type: "boolean",
    default: factory.attend_silences_reply,
    title: "值守时屏蔽回话",
    label: "查看子会话（值守）时，是否屏蔽该子会话对父会话的自动回话",
  });
}
