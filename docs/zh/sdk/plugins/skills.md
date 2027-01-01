# 技能（skills）

`SkillsPlugin` 注册来源 `skills`：从各层的技能目录中发现 `SKILL.md`，把每个技能登记为 `skills` 维度的候选，并提供 `load_skill` 工具。模型在 `load_skill` 的参数说明中看到每个技能的一行摘要，需要时才读取完整正文。需要向模型按需提供工作说明时安装该插件。

## 提供内容

| 项 | 值 |
|---|---|
| 导出 | `SkillsPlugin` |
| 插件 id | `skills` |
| 来源 id | `skills` |
| 候选 | 每个技能一条（维度 `skills`，名称即技能 id）；`load_skill` 一条（维度 `tools`） |
| 路由、设置项、事件、服务 | 无 |
| `requires` / `needs` | 无；`install` 仅调用 `app.sources.register(skillSource(app))` |

## 技能目录与格式

技能按以下顺序查找，同一 id 以较近的一层为准：

1. `<项目>/.ai-zen/skills`
2. `<项目>/.agents/skills`
3. `<数据根>/v2/skills`（`paths.generationDir` 下的 `skills`）
4. `~/.agents/skills`（`paths.homeDir` 为空时跳过）

- 一个技能是一个目录，目录名即技能 id，目录内需要 `SKILL.md`。
- frontmatter 以 `---` 行开始与结束；读取 `name`、`description`、`license`、`compatibility`，以及缩进两格的 `metadata` 键值。
- 没有 `SKILL.md`、文件无法读取、或 `name` 缺失/为空的目录不提供技能；此时较远层的同名技能仍然生效。
- 校验只记录告警，技能仍会加载（`name` 缺失或为空除外，见上一条）：`name` 超过 64 个字符、不符合 `^[a-z0-9]+(-[a-z0-9]+)*$`、或与目录名不一致；`description` 缺失或超过 1024 个字符；`compatibility` 超过 500 个字符。其中 `description` 缺失只记录告警，技能仍会加载。告警逐条记录为 `[skills] {id}: {field} — {why}`。

## 官方技能

数据根自带一份技能 `ai-zen`（`<数据根>/v2/skills/ai-zen/`：`SKILL.md` 与六份参考文件）：启动引导在目录不存在时写入，目录已存在时保持原样（可以编辑或删除，删除后下次启动重新写入）。它说明如何修改该运行环境的设置、助手定义、技能、用户工具、MCP 服务器、用户插件、定时任务与会话协作，供 Agent 用 `load_skill { name: "ai-zen" }` 按需加载，子文件按 `load_skill` 返回的目录路径读取。

## `load_skill`

- 参数：`name`（技能 id）；参数说明列出当前可用的技能（`  - <id>: <description>`，没有描述时为 `No description`，没有可用技能时为 `No Skills available`），有可用技能时附带 `enum`。
- 返回值：`Skill "<name>" loaded:`、`Skill directory path: <技能目录>`、`Skill directory files:` 与目录清单（子目录以 `/` 结尾）、`--- Skill content starts ---` 与 `SKILL.md` 原文。
- 未知技能返回 `Skill "<name>" is not available here. Available Skills: <ids>`（没有可用技能时为 `(none)`）；`name` 不是字符串时返回 `load_skill expects "name" to be a string`。
- 技能本身不进入模型的能力清单：技能清单只出现在 `load_skill` 的参数说明中，只有被调用的技能正文进入上下文。

## 权限与刷新

- `permissions.tools` 决定 `load_skill` 是否可用；`permissions.skills` 决定哪些技能出现在它的参数说明与 `enum` 中。
- 发现结果按工作目录缓存；新增或修改技能后按[刷新](../../host/guide/capabilities.md)重新扫描（`workspace.reload` 或设置项 `autoRefreshTools` 对应的自动刷新）。

## 与其他模块的关系

- 交接模板：交接文档模板从同一批技能目录中查找 id 为 `handoff` 的技能，找不到时使用内置模板（见[阈值与交接](../../host/guide/sessions.md)）。该查找直接调用 `discoverSkills`，不经过 `permissions.skills`。
- [技能](../../host/guide/capabilities.md)：模型如何使用技能、目录层级与权限概述。
- [能力概览与权限](../../host/guide/capabilities.md)：来源、装配顺序与权限判定。

## 相关链接

- [插件](index.md)
- [工具](../../host/guide/capabilities.md)
- [用户工具](user-tools.md)
