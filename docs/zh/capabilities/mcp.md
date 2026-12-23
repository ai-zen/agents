# MCP

MCP（Model Context Protocol）服务器为 Agent 提供外部工具与资源。本页说明 MCP 的配置位置、配置格式与运行时调用方式。

## 配置文件与层

| 层（`McpLayer`） | 文件 | 宿主可写 |
|---|---|---|
| `workspace` | `<项目>/.mcp.json` | 否 |
| `workspaceAiZen` | `<项目>/.ai-zen/mcp.json` | 是 |
| `workspaceAgents` | `<项目>/.agents/mcp.json` | 否 |
| `user` | `<数据根>/v2/mcp.json` | 是 |
| `userAgents` | `~/.agents/mcp.json` | 否 |

排在前面的层优先（较近的层生效）。文件格式为 `{ "mcpServers": { "<name>": { … } } }`：

```json
{
  "mcpServers": {
    "demo": { "command": "node", "args": ["./server.mjs"], "env": { "TOKEN": "…" } },
    "remote": { "type": "http", "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer …" } }
  }
}
```

传输方式取 `type`、`transport`、`transportType` 中第一个可识别的值（`stdio` / `http` / `sse`）；均未指定时，有 `command` 视为 `stdio`，有 `url` 视为 `http`。`disabled: true` 使该配置不进入候选——停用通过字段实现，而非删除条目（删除后较远层的同名配置会重新生效）。无法解析传输方式的条目会被跳过。

配置管理通过 `config.mcp.list` / `config.mcp.update` / `config.mcp.delete`（参数均含 `workspaceId`）完成，仅能写入上述可写层；写入其他层时返回 `mcp-layer-not-writable`。

## 运行时工具

已连接的 MCP 服务器提供的工具不会逐个进入能力清单，而是统一由以下工具调用：

| 工具 | 作用 |
|---|---|
| `load_mcp` | 连接服务器，读取其工具、资源与技能清单；`include_manifest: false` 表示仅连接不读取清单 |
| `call_mcp_tool` | 按「服务器 + 工具名 + 参数」直接调用 |
| `read_mcp_resource` | 读取资源 |
| `get_mcp_task_result` | 获取长时任务的结果 |
| `cancel_mcp_task` | 取消长时任务 |

服务器名与工具名也可连写为别名 `mcp__<server>__<tool>`；模型调用无法识别的工具名时，`unknown-tool-hint` 插件会识别该别名并将其转换为一次代理调用，否则返回 `Tool "<name>" does not exist.`（存在 MCP 服务器时会附带 `call_mcp_tool` 与别名写法的提示）。

MCP 服务器启动的长时任务到达终态时，会以高优先级向发起该任务的会话回投一条消息（来源标签 `mcp:<服务器名>`），提示模型使用 `get_mcp_task_result` 获取结果；发起会话已不存在时，该通知会被丢弃。

## 权限与刷新

MCP 服务器的可用性受助手定义 `permissions.mcps` 控制（见[权限](index.md#权限)）。新增或修改 `mcp.json` 后，请按[刷新](index.md#刷新)中的说明使其生效。
