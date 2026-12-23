# 技能

技能用于按需向模型提供专门的工作说明：模型平时只能看到每个技能的一行摘要，需要时才读取完整内容。

## 目录与格式

一个技能是一个目录，其中包含一份 `SKILL.md`，目录名即技能 id。技能按以下顺序查找，**由近及远**，同名时较近的层优先：

1. `<项目>/.ai-zen/skills`
2. `<项目>/.agents/skills`
3. `<数据根>/v2/skills`
4. `~/.agents/skills`

frontmatter 支持 `name`、`description`、`license`、`compatibility`、`metadata`；`name` 缺失或为空、或 frontmatter 字段不合法时会记录告警并跳过该技能；目录中没有可读取的 `SKILL.md` 时该目录直接跳过（不记录日志）。

## 模型如何使用技能

技能**不会进入模型的能力清单**，而是进入 `load_skill` 工具的参数说明（每个技能一行：id 与 `description`）。模型需要某个技能时调用 `load_skill { name }`，得到该技能目录的绝对路径、目录中的文件清单，以及以 `--- Skill content starts ---` 开头的技能正文块。因此只有被使用的技能正文才会进入上下文。

技能同时被用作交接模板：交接时会在技能目录中查找 id 为 `handoff` 的技能，找不到时使用内置模板（见[阈值与交接](../sessions/handoff.md)）。

## 权限与刷新

技能的可用性受助手定义 `permissions.skills` 控制（见[权限](index.md#权限)）。新增或修改技能文件后，请按[刷新](index.md#刷新)中的说明使其生效。
