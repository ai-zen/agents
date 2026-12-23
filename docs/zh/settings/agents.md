# 助手定义

助手定义描述一个 Agent 的身份与行为：系统提示词、绑定的模型、权限与阈值。每份定义是一个独立文件，位于 `<数据根>/v2/agents/<id>.json`。

## 字段

| 字段 | 含义 |
|---|---|
| `version` | 数据格式版本，当前为 `2`；**缺失或不等于 `2` 的文件不会被读取**（日志会提示该文件可能来自旧版本）。默认助手定义若为此情况，启动会直接失败并提示如何移除 |
| `id` | 与文件名一致，路径为 `agents/<id>.json`。id 只能包含字母、数字、点、下划线与连字符，且不能以点、下划线或连字符开头 |
| `name` / `description` | 显示名称与说明 |
| `messages` | 预设消息，通常为一条 `role: "system"`；新会话历史的开头即为该内容 |
| `modelId` | 绑定的模型，可为空（此时回退到 `defaultModel`） |
| `permissions` | 分维度的权限：`tools` / `skills` / `mcps`，见[权限](../capabilities/index.md#权限) |
| `tokenThresholds` | `{ handoff, guard }` 的 token 阈值；安装 `handoff` / `guard` 时两者均为必填数字，且 `handoff` 小于 `guard` |
| `custom` | 出厂助手定义的 `messages` 与代码保持同步；`custom: true` 表示已被修改，不再同步 |
| `createdAt` / `updatedAt` | ISO 时间，宿主写入文件时附带 |

## 管理接口

| 过程 | 说明 |
|---|---|
| `config.agents.list` | 无参数，返回 `{ definitions }` |
| `config.agents.get { agentId }` | 返回单个定义 |
| `config.agents.create { definition }` | 新建定义 |
| `config.agents.update { agentId, change }` | 修改定义；`change` 与现有定义做顶层浅合并，`id` 不可修改 |
| `config.agents.delete { agentId }` | 删除定义，返回 `{ agentId }` |
| `config.agents.reset { agentId }` | 恢复为出厂定义 |

除 `list` 与 `delete` 外，以上过程均返回 `{ definition }`。

修改定义后，宿主会按新定义重启该定义名下运行中的会话；新的系统提示词仅对之后新建的会话生效（见[上下文与模型](../sessions/context.md)）。
