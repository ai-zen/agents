# 助手定义插件（agents）

`agents` 插件提供 `app.agents`：读取并写入 `<数据根>/v2/agents/<id>.json` 中的助手定义，并挂出 `agents.*` 过程。该插件预装于 `App`；定义的字段含义见[助手定义](../../host/guide/settings.md)，本页说明插件的加载、写入与重新加载行为。

## 提供内容

| 项 | 内容 |
|---|---|
| 导出 | `AgentsPlugin`、`Agents`、`agentsRoutes`、`reloadDefinition`、`AGENT_RELOADED_NOTICE_CODE`、`DENY_ALL`、`dimensionSchema`、`verdictOf`（包根出口），以及类型 `AgentDefinition`、`AgentDefinitionRow`、`Dimension`、`PermissionNames`、`Permissions` |
| 插件 id | `agents` |
| 服务字段 | `app.agents`（`Agents`） |
| 路由 | `agents.list`、`agents.get`、`agents.create`、`agents.update`、`agents.delete`、`agents.reset`（`agentsRoutes`） |
| 数据位置 | `<数据根>/v2/agents/<id>.json`，文件名即定义 id |
| 设置项 | 无 |

`install` 创建 `new Agents(app)`，挂到 `app.agents` 后执行 `await agents.load()`，再把 `agentsRoutes` 加入 `app.routes`。

## 加载与读取

- `load()` 扫描 `paths.agentsDir` 下的全部 `.json` 文件，目录不存在时视为空。以下文件各告警一次并跳过：无法读取、内容不是 JSON 对象、`version` 字段缺失或不是 `2`、文件内 `id` 与文件名不一致。
- 助手定义 id 只接受匹配 `^[A-Za-z0-9][A-Za-z0-9._-]*$` 的取值；不合法时写入返回 `agent-id-invalid`。
- 出厂预装三份定义（`default`、`router`、`worker`）由 `app.start()` 的启动引导在插件安装之前确保存在：缺失就写入，文件损坏时改名归档为 `<file>.broken` 并写回出厂定义，`custom: true` 的不动，其余消息与出厂不同则同步；文件中 `version` 不是 `2` 时启动失败并指明该文件。
- 读取接口：`list()` 按文件名排序返回定义；`get(id)` 返回单条；`refresh(id)` 重新读取单个文件，文件消失时从列表移除；`promptOf(id)` 返回预设消息的副本；`document(id)` / `documents()` 返回原始文档的副本；`documentOrThrow(id)` 在定义不存在时返回 `agent-missing`。
- 权限：`permissions` 缺省或为 `null` 时按 `DENY_ALL` 处理（各维度 `{ allow: [] }`）；顶层同时写 `allow` 与 `deny`、某个维度 `allow` 与 `deny` 都没有或都有时，告警并把该范围改为全部不允许；名称列表只保留非空字符串。权限的含义见[能力与权限](../../host/guide/capabilities.md)。
- `model_params` 不是对象或 `reasoning_level` 不在内核支持的档位中时告警，该定义的 `model_params.reasoning_level` 视为 `null`。
- 定义文件中的未知字段（含 `model_params` 下的未知键）每个文件各告警一次并忽略：`Cannot read {key} of agent definition "{file}": unknown field, ignored`。

## 写入与校验

`create` / `update` / `remove` / `reset`（对应 `agents.create` / `update` / `delete` / `reset` 过程）以及 `write(id, document)` 负责写盘；写入的文件带 `version: 2`，内容未变化时不重写文件。校验失败时返回以下错误码之一：

| 错误码 | 触发条件 |
|---|---|
| `agent-id-invalid` | id 不符合 `^[A-Za-z0-9][A-Za-z0-9._-]*$` |
| `agent-id-mismatch` | 直接调用 `write(id, document)` 时文档内的 `id` 与文件名不一致 |
| `agent-id-immutable` | `update` 试图修改 id |
| `agent-exists` | `create` 的 id 已存在 |
| `agent-missing` | 目标定义不存在（`agents.get`、`update`、`remove` 等） |
| `agent-not-in-catalog` | `reset` 的 id 不是出厂预装定义（`default` / `router` / `worker`） |
| `agent-system-message-missing` | `messages` 中没有 `role` 为 `system` 的消息 |
| `agent-permission-ambiguous` | 某个维度的 `allow` 与 `deny` 同时给出或都未给出 |
| `agent-permission-names` | 权限名称不是字符串数组 |
| `agent-model-params-invalid` | `model_params` 不是对象，或 `model_params.reasoning_level` 不是内核支持的档位 |
| `agent-model-missing` | `model_id` 不在模型目录中 |

- `update` 将 `change` 与现有定义做顶层浅合并，`id` 不可修改；合并结果与现有定义一致时返回原定义，不写盘也不重新加载。
- `remove` 删除文件后，若 `default_agent` 指向该定义，会同时清除用户级与各项目层设置中的该引用。
- `reset` 以该 id 的出厂定义（`default` / `router` / `worker`）为模板重写文件，保留 `created_at`，更新 `updated_at`，并将 `custom` 置为 `false`。
- 行扩展字段可通过 `app.rows.claim("agent", …)` 声明的 `checkFile` 拒绝写入。

## 写入后的重新加载

`create` / `update` / `reset` 在文档发生变化时调用 `reloadDefinition(app, agent_id)`（该函数也从包根导出）；`remove` 与直接调用 `write` 不触发重新加载。

- 对每个 `agent_id` 匹配且当前打开的会话，推送一条 `code` 为 `agent-reloaded` 的 `warning` 通知，然后调用 `app.sessions.restart(session_id, { tool_change: "refresh" })` 按新定义重启该会话（新定义改变权限时，冻结的工具清单直接换成新装配的一份）。通知文案为 `The agent definition "{name}" has been updated and this session will be reloaded with the new definition: the running round will be interrupted; queued messages are kept and will continue after the reload. The new prompt applies only to sessions created afterwards; this session keeps its current prompt.`；定义没有 `name` 时使用不带名称的同义文案。
- 重启失败时记录告警 `Cannot reload the definition "{agent_id}" for session "{session_id}": {why}`，其余会话继续处理。
- 处理结束后发出事件 `agents.changed`，负载为 `{ agent_id, reloaded, session_ids }`；订阅者抛出错误时记录告警 `A subscriber of "agents.changed" threw: {why}`。

## 使用与配置

- 预装：`builtinPlugins()` 包含 `new AgentsPlugin()`，`App` 构造时自动登记，`app.start()` 时安装。
- `requires` 与 `needs` 均为空：`install` 只读取 `paths.agentsDir`；写入与重新加载在调用时使用模型目录、设置、工作区、会话与通知服务。
- 修改定义文件不会自动重新读取：通过过程写入会触发重新加载，直接编辑磁盘文件时请调用 `refresh(id)`、`load()`，或使用 `workspace.reload` 过程。

## 卸载

插件未定义 `uninstall`：`app.unuse("agents")` 与 `app.stop()` 移除 `agents.*` 路由与 `app.agents` 字段，`agents/` 中的文件与已产生的数据不受影响。内置插件中没有通过 `requires` 依赖本插件的项，卸载不会被拒绝；`guard` 与 `peer-sessions` 插件在 `needs` 中声明了该服务，而 `needs` 只在安装时检查。会话创建、模型解析与防护线都读取 `app.agents`，卸载后这些功能缺少该服务。

## 相关链接

- [插件](index.md)：插件接口与装配顺序
- [助手定义](../../host/guide/settings.md)：定义字段与过程清单
- [设置插件](settings.md)：`default_agent` 的引用与清除
- [模型目录](models.md)：`model_id` 引用的模型目录
- [能力与权限](../../host/guide/capabilities.md)：权限维度与判定
- [会话](../../host/guide/sessions.md)：写入定义后的会话重启
