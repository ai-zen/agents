# 未知工具提示（unknown-tool-hint）

`UnknownToolHintPlugin`（id `unknown-tool-hint`）在模型调用不存在的工具时返回可操作的说明，并把 `mcp__<server>__<method>` 形式的名称当作一次实际的 MCP 工具调用转交服务器。需要让模型知道如何改用 `call_mcp_tool` 时安装该插件。

## 提供内容

| 项 | 值 |
|---|---|
| 导出 | `UnknownToolHintPlugin` |
| 插件 id | `unknown-tool-hint` |
| 管线 | `unknownTool`（中间件返回值即该次未知工具调用的结果正文） |
| 服务、路由、设置项、通知、事件 | 无 |
| `requires` / `needs` | 无；`install` 只按需读取 `app.mcp`，未安装 `mcp` 时视为该目录没有 MCP 服务器 |

## 未知工具名的三档提示

工具名不以 `mcp__` 开头时，按该工作目录的 MCP 配置与当前可用工具给出其中一句（工具名取不到时按 `unknown` 处理）：

| 条件 | 返回值 |
|---|---|
| 配置了未停用的 MCP 服务器，但可用工具中没有 `call_mcp_tool` | `Tool "<name>" does not exist. An MCP server is configured, but the call_mcp_tool permission is disabled — adjust permissions if you need to use MCP tools.` |
| 配置了未停用的 MCP 服务器，且 `call_mcp_tool` 可用 | `Tool "<name>" does not exist. To call MCP tools, use call_mcp_tool, or name the tool as "mcp__<server>__<method>".` |
| 该目录没有配置 MCP 服务器 | `Tool "<name>" does not exist.` |

MCP 配置的来源与分层见 [MCP（mcp）](mcp.md)；`call_mcp_tool` 是否可用由 `permissions.tools` 决定（见[能力概览与权限](../../host/guide/capabilities.md)）。

## 别名调用 `mcp__<server>__<method>`

工具名以 `mcp__` 开头时按别名处理：

- 服务器名按最长前缀匹配 `mcp__<server>__`，其余整段算方法名，因此服务器名或方法名本身含 `__` 也能解析。
- 参数按原样交给服务器，本地不校验服务器的方法 schema。
- 调用前不必先执行 `load_mcp`：服务器未连接时先连接。返回内容与直接调用 `call_mcp_tool` 相同。
- 权限与 `call_mcp_tool` 共用两维判定：`tools` 维必须允许 `call_mcp_tool`，`mcps` 维必须放行该服务器。

别名形式的失败也以同一句英文返回：

| 情况 | 返回值（`<name>` 为该工具名） |
|---|---|
| 没有同名服务器 | `Tool "<name>" does not exist. Cannot call it as an MCP alias: no MCP server name starts "<tail>". Known servers: <ids 或 (none)>.` |
| `tools` 维不允许 `call_mcp_tool` | `Tool "<name>" does not exist. Cannot call it as an MCP alias: the "tools" permission does not allow "call_mcp_tool" — adjust permissions if you need to use MCP tools.` |
| `mcps` 维不放行该服务器 | `Tool "<name>" does not exist. Cannot call it as an MCP alias: the "mcps" permission does not allow the MCP server "<server>".`（此时不列出该服务器的方法） |
| 连接服务器失败 | `Tool "<name>" does not exist. Cannot call it as an MCP alias: connecting to MCP server "<server>" failed: <原因>` |
| 服务器没有该方法 | `Tool "<name>" does not exist. Cannot call it as an MCP alias: MCP server "<server>" does not have a method named "<method>". Methods: <方法清单，没有时 (none)>.` |
| 结果含媒体块 | `Tool "<name>" does not exist. Cannot hand back the result of "<server>.<method>" here: it carries media blocks, which this alias form cannot return — call call_mcp_tool instead.` |

`<tail>` 为去掉 `mcp__` 前缀后的整段名称。`"mcps"` 维不放行时不会先连接服务器。

## 与其他模块的关系

- [MCP（mcp）](mcp.md)：服务器配置、连接与 `call_mcp_tool` 的工具定义。
- [能力概览与权限](../../host/guide/capabilities.md)：`tools` 与 `mcps` 两维的判定规则。
- [插件](index.md)：插件接口与内置插件清单。

## 相关链接

- [MCP（mcp）](mcp.md)
- [能力概览与权限](../../host/guide/capabilities.md)
- [插件](index.md)
