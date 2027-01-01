# 设置插件（settings）

`settings` 插件提供 `app.settings`：登记设置字段，并把用户级与项目级两份 JSONC 文件解析为分层取值，同时挂出 `settings.get` / `settings.set` 两个过程。该插件预装于 `App`；字段清单、两层的读取顺序与凭据存放位置见[设置](../../host/guide/settings.md)。

## 提供内容

| 项 | 内容 |
|---|---|
| 导出 | `SettingsPlugin`、`Settings`、`settingsRoutes`、`settingRowSchema`、`settingsFileAt`、`projectSettingsFile`、`VIEW_MODES`（包根出口），以及类型 `SettingEntry`、`SettingRowWithLayer`、`SettingType`、`SettingsFile`、`SettingsReads`、`ViewMode` |
| 插件 id | `settings` |
| 服务字段 | `app.settings`（`Settings`） |
| 路由 | `settings.get`、`settings.set`（`settingsRoutes`） |
| 文件 | 用户级 `<数据根>/v2/settings.json`；项目级 `<工作目录>/.ai-zen/settings.json` |
| 自有设置项 | 无；核心字段由本插件登记 |

`install` 依次完成：创建 `Settings` 实例并挂到 `app.settings`；以 `app.seed.settings` 的出厂值为默认值登记核心字段；读取用户级文件；把 `settingsRoutes` 加入 `app.routes`。

## 设置字段登记

- 插件在自身的 `install` 中调用 `app.settings.register(entry)` 登记字段，条目包含 `key`、`type`（`boolean` / `number` / `string`）、`values` 或 `range` 或 `choices`、`default`，以及可选的短名 `title` 与说明 `label`。
- 同一 `key` 只能登记一次，重复登记抛出 `setting "<key>" is registered twice: a setting can be claimed by one module only`。
- 登记记录在安装快照中，插件卸载或安装回滚时对应字段一并移除，无需手写撤回。
- 未登记的字段不能读写：读取抛出 `setting "<key>" is not registered: an unregistered setting cannot be read`，写入抛出 `setting "<key>" is not registered: only registered settings can be written`。
- `title` 与 `label` 写入英文源串，`settings.get` 返回按当前语言翻译后的文案（`title` 为设置页列表行首的短名，`label` 为行下的说明），见[插件文案](i18n.md)。

## 读写与分层

- 取值顺序为项目层 > 用户层 > 出厂默认；`rows()` 返回的每一行带有 `layer`（`workspace` / `user` / `default`）。
- `forWorkspace(workspace_id)` 通过 `app.workspaces.row(workspace_id)?.cwd` 确定项目目录，再按 `<cwd>/.ai-zen/settings.json` 读取项目层；工作区记录不存在时返回 `workspace-missing`。
- 项目层文件在每次 `forWorkspace` / `forCwd` 时重新读取，外部修改在下次读取时生效；用户级文件在 `install` 与每次写入后重新读取。
- `settings.get` 不带 `workspace_id` 时只按用户层与出厂默认取值；返回全部设置行 `{ settings }`。`settings.set` 返回写入后的那一行 `{ setting }`。
- `settings.set` 写入用户层；写入项目层需提供 `layer: "workspace"` 与 `workspace_id`，缺少 `workspace_id` 时返回 `input-invalid`。`value` 为必填，入参不符合结构时同样返回 `input-invalid`。
- 经 `settings.set`（或 `write({ key, value, layer?, workspace_id? })`）写入时，`value: null` 表示从该层文件中删除该键，取值回落到下一层或出厂默认；直接调用 `write(key, value)` 时 `null` 与其他值一样参与类型校验。
- 写入前按字段类型、取值清单、`range` 校验，不符合时返回 `input-invalid` 并说明字段要求（文案形如 `Setting "{key}" does not accept the value {value}: the field{requirement}`）。经 `settings.set`（或 `write({ key, value, layer?, workspace_id? })`）写入带 `choices` 的字段时，还会检查该 id 是否存在于模型目录或助手定义中，缺少时返回 `default-agent-missing` / `default-model-missing` / `default-image-model-missing`。
- 写入经临时文件加改名完成（`settings.json.<pid>.tmp`）；内容未变化时不重写文件。
- 某层文件无法读取、不是 JSON 对象或存在语法错误时，该层不提供任何字段并把原因记入日志（语法错误附带行列号）；此时向该层写入返回 `config-unreadable`，原文件保持不变，错误文案为 `Nothing was written: {why}`。
- `Settings` 与 `SettingsScope` 都继承 `SettingsReads`，常用字段直接有 getter：`language`、`auto_title`、`max_tool_output`、`aborted_strategy`、`default_agent`、`default_model`、`default_migration_model`、`default_image_model`、`naming_model`、`view_mode`（类型 `ViewMode`，取值见 `VIEW_MODES`）、`bell_on_idle`、`child_reclaim_minutes`；其余字段用 `read<T>(key)`。
- 文件中的未知键在读取行（`rows()`、`settings.get`）时告警一次并忽略。
- 文件中取值不符合字段要求的键在读取该层时告警一次并忽略，该字段回落到下一层或默认值（`Cannot use {key} of "{file}": this setting{requirement}, so its default is in force (wrote {raw})`）。

## 卸载

插件未定义 `uninstall`：`app.unuse("settings")` 与 `app.stop()` 移除 `settings.get` / `settings.set` 路由与 `app.settings` 字段，本插件登记的核心字段随其安装快照撤回，已写入的 `settings.json` 不改动。内置插件中没有通过 `requires` 依赖本插件的项，因此卸载不会被拒绝；`auto-refresh` 等插件对设置服务的依赖写在 `needs` 中，只在安装时检查。

## 相关链接

- [插件](index.md)：插件接口与装配顺序
- [设置](../../host/guide/settings.md)：字段清单、两层文件与凭据
- [模型目录](../../host/guide/settings.md)：`choices` 引用的端点与模型
- [助手定义](../../host/guide/settings.md)：`default_agent` 引用的定义文件
- [插件文案](i18n.md)：`title` 与 `label` 的译文登记与查表顺序
- [工作区](../../host/guide/sessions.md)：项目目录的来源
