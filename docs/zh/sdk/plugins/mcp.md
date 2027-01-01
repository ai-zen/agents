# MCP（mcp）

`McpPlugin` 提供 `app.mcp` 服务、来源 `mcp` 与 `mcp.servers.*` 路由：读取各层 `mcp.json`，按 `permissions.mcps` 与 `permissions.tools` 决定可用的 MCP 服务器与运行时工具，并在工作区刷新时重读本项目的清单。需要接入 MCP 服务器时安装该插件。

## 提供内容

| 项 | 值 |
|---|---|
| 导出（包根） | `McpPlugin`、`Mcp`（`app.mcp` 的类型）、`mcpRoutes`、`McpConfig`、`McpConnections`、`mcpSource`、`MCP_LAYERS`、`MCP_WRITABLE_LAYERS` 等 |
| 插件 id | `mcp` |
| 来源 id | `mcp` |
| 服务 | `app.mcp`：`config`、`connections`、`start()`、`refresh(cwd)`、`close()`、`listServers(workspace_id)`、`serverStates(workspace_id)`、`testServer(workspace_id, server_id)`、`saveServer(workspace_id, scope, server)`、`removeServer(workspace_id, scope, server_id)` |
| 候选 | 每台可连接的服务器一条（维度 `mcps`，名称为服务器名）；`load_mcp`、`call_mcp_tool`、`read_mcp_resource`、`get_mcp_task_result`、`cancel_mcp_task`（维度 `tools`） |
| 路由 | `mcp.servers.list`、`mcp.servers.status`、`mcp.servers.test`、`mcp.servers.update`、`mcp.servers.delete` |
| 应用事件 | 订阅 `workspace.refreshed`，对 `event.cwd` 调用 `service.refresh(cwd)` |
| 设置项 | 无；输出上限读取 `max_tool_output` |
| 生命周期 | `install` 末尾执行 `await service.start()`（读取各层文件）；`uninstall` 调用 `app.mcp.close()` 断开全部连接 |

## 运行时工具

| 工具 | 作用 | 所需域 |
|---|---|---|
| `load_mcp` | 连接服务器并读取清单（工具、资源与技能）；`include_manifest: false` 只建立连接并返回数量；`reconnect: true` 断开现有连接后重连 | — |
| `call_mcp_tool` | 调用服务器上的工具：`server`、`tool`、`arguments`（JSON 对象字符串） | `assets` |
| `read_mcp_resource` | 读取资源：`server`、`uri` | `assets` |
| `get_mcp_task_result` | 按 `server`、`task_id` 取回长时任务的结果 | `assets` |
| `cancel_mcp_task` | 按 `server`、`task_id` 取消长时任务 | — |

- 服务器本身按 `permissions.mcps` 放行（服务器名）；以上工具按 `permissions.tools` 放行。工具只接受放行名单内的服务器，其他名称返回 `❌ MCP server "<name>" is not available here. Available servers: <list>`。
- `load_mcp`：服务器未配置时返回 `❌ MCP server "<name>" is not configured`；清单已在手上时复用连接、不重连，`reconnect: true` 例外（先断开再重连，换一条新的 MCP 会话，清单照旧交回）；`include_manifest` 不为 `false` 时返回 `{ tools, resources, skills? }`（没有技能时不带 `skills` 键），为 `false` 时返回 `{ server, connected: true, tools, resources, skills }` 的数量。连接失败返回 `Failed to connect to "<name>": <why>`。
- 服务器尚未连接时调用其他工具，返回 `Call load_mcp to connect "<name>" first`。
- `call_mcp_tool` 与别名 `mcp__<server>__<tool>` 等价（别名由 `unknown-tool-hint` 插件转换）。`arguments` 需为 JSON 对象字符串：解析失败返回 `❌ call_mcp_tool: arguments is not valid JSON (...); expected a JSON object string such as {"key":"value"}`，解析结果不是对象时返回 `❌ call_mcp_tool: arguments must be a JSON object string, got: ...`。
- 文本输出合计超过 `max_tool_output` 时写入系统临时目录下的 `ai-zen/tool-output/<tool>-<stamp>-<rand>/result.txt`，并返回带 `outputTooLarge`、`warning`、`files`、`chars` 与头尾预览（`head`、`tail`、`omitted`）的 JSON；媒体块保留在结果中。图片存为素材并以图片内容块返回，当前模型不支持图片输入时降级为文本 `[Image] <filename> (the current model does not support image input; use a vision-capable model to view it)`；其他媒体以 base64 文件块内联。
- 触发长时任务的调用返回 `{"task":true,"task_id":"...","hint":"..."}`。任务到达终态（`completed` / `failed` / `cancelled`）时，以高优先级、来源 `{ kind: "tool", label: "mcp:<服务器名>" }` 向发起会话推送消息，内容以 `MCP task {task_id} on "{server}" {status}` 开头，完成后附上取回结果所需的参数；发起会话已不存在时记录 `[mcp] MCP task "{task_id}" of "{server}" ended, but session "{session_id}" that started it is gone; the notice is dropped`。
- `get_mcp_task_result` 在任务未结束时等待；任务不是本次运行发起的、或在本进程获知前已结束时返回 `❌ Failed to get the result of task "<task_id>" on "<server>": ...`（其中原因为 `MCP server "{server}" has no task "{task_id}": the task was not started by this run, or it ended before this process learned of it`）。`cancel_mcp_task` 成功时返回 `{"task_id":"...","cancelled":true}`。
- 服务器发起的表单请求经 `app.forms.askAwaitable` 挂到发起会话（`blocking: true`），同一会话同时只能有一张表单；没有会话、会话不在运行、已有表单、`mode: "url"` 或无法呈现时，一律回 `cancel` 并记录告警。本宿主只声明 elicitation 能力，sampling 与 roots 请求被拒绝。
- 连接按（工作目录、服务器名）保持：同一连接的并发 `connect` 共用一次建连；建连超时 60000 毫秒；空闲后在 `stdio` 30 分钟、`http` 与 `sse` 5 分钟断开；每次工具调用与命中已有清单都会重置空闲计时。服务器断开时记录 `[mcp] MCP server "{name}" disconnected`。

## 配置路由

- `mcp.servers.list`：输入 `workspace_id`，返回 `{ servers: [{ scope, server }] }`。
- `mcp.servers.status`：输入 `workspace_id`，返回 `{ servers: [{ scope, server, state }] }`，`state` 取 `disconnected` / `connecting` / `connected` / `error`（该工作目录下这条连接的当前状态，不发起连接）。
- `mcp.servers.test`：输入 `workspace_id`、`server_id`，主动连接并返回 `{ server_id, state: "connected", tools, resources, skills }` 数量；没有该条目返回 `mcp-server-missing`，已禁用返回 `mcp-server-disabled`，未配传输方式返回 `mcp-transport-missing`，连接失败返回 `mcp-connect-failed`（`internal`，消息带原因）。
- `mcp.servers.update`：输入 `workspace_id`、`scope`、`server`，返回写入后的那一条 `{ server }`。
- `mcp.servers.delete`：输入 `workspace_id`、`scope`、`server_id`，返回 `{ changed }`。

`scope` 取 `workspace`、`workspaceAiZen`、`workspaceAgents`、`user`、`userAgents` 之一；只有 `workspaceAiZen`（`<项目>/.ai-zen/mcp.json`）与 `user`（`<数据根>/v2/mcp.json`）可写。各层路径与传输方式推断见 [MCP](../../host/guide/capabilities.md)。

- 返回的清单按层由近到远合并，同名服务器取较近的一层，包含 `disabled: true` 的条目，不回传文件路径。
- `mcp.servers.update` 只改指定条目：传入对象的字段覆盖同名键，文件中该条目的其他键与其他条目保持不变，`transport` 落盘为 `type`；`server.disabled` 不为 `true` 时删除 `disabled` 键。写入经临时文件重命名完成。
- 错误码：`workspace-missing`（`not-found`，`workspace_id` 没有记录）、`mcp-layer-not-writable`（`unsupported`，写入不可写层，不创建文件）、`mcp-config-unreadable`（`invalid-params`，该层文件无法解析或 `mcp_servers` 不是对象，盘上文件保持原样）、`mcp-server-missing`（`not-found`，该层没有该名称的条目）、`mcp-server-disabled`（`invalid-params`，测试已禁用的服务器）、`mcp-transport-missing`（`invalid-params`，测试服务器未配置传输方式）、`mcp-connect-failed`（`internal`，测试连接失败）。

## 工作区刷新

- 来源 `discover(cwd)` 重新读取各层，并对已移除或定义发生变化的服务器断开连接；判断变化时忽略 `id` 与 `description`。断开时记录 `[mcp] Dropped {count} connection(s) in "{cwd}": {names}`。
- `workspace.refreshed` 事件未带 `cwd` 时记录 `workspace.refreshed arrived without a "cwd": the MCP list was not read again`。

## 使用与配置

```ts
app.use(new McpPlugin());
```

- 可选插件，`agents-host` 已装配；`new McpPlugin()` 不带参数，安装时即读取各层配置。
- 插件不声明 `requires` 或 `needs`；它使用预装插件提供的 `workspaces`、`sessions`、`forms`、`models`、`settings` 与 `assets`。通过 `AppDeps.without` 排除这些插件时，相应功能（工作区清单、表单、任务通知、媒体存为素材）不可用。

## 与其他模块的关系

- [MCP](../../host/guide/capabilities.md)：配置文件与层、配置格式、传输方式与运行时工具概述。
- [能力概览与权限](../../host/guide/capabilities.md)：表单的挂载与作答；[会话](../../host/guide/sessions.md)：收件箱与消息推送。
- [插件](index.md)：`unknown-tool-hint` 对 `mcp__<server>__<tool>` 别名的处理；[SDK](../reference.md)：路由经 `TrpcPlugin` 对外提供。

## 相关链接

- [刷新](../../host/guide/capabilities.md)
- [工具](../../host/guide/capabilities.md)
- [用户插件](user-plugins.md)
