# ACP（acp）

`AcpPlugin`（id `acp`）挂载 `app.acp`（ACP 服务），并把 `acp.attach` 与 `acp.frame` 加入 `app.routes`，使宿主可以在 WebSocket 连接上承载编辑器发来的 ACP 帧。编辑器按 ACP 协议接入时安装该插件；协议对应关系与 `agents-host acp` 的工作方式见 [ACP](../../host/guide/acp.md)。

## 提供内容

| 项 | 值 |
|---|---|
| 导出 | `AcpPlugin` |
| 插件 id | `acp` |
| 服务 | `app.acp`（`AcpServe`）：`attach`、`openRemote`、`deliverRemote`、`remoteFrames`、`close` |
| 路由 | `acp.attach { connection_id }`（订阅，每帧 `{ frame }`）、`acp.frame { connection_id, frame }`（返回 `{}`） |
| 设置项、通知、事件、管线 | 无 |
| `requires` / `needs` | 无 |

`install` 同步挂载服务与路由；`uninstall` 关闭该 App 上的全部 ACP 连接。

## 连接与路由

- 一条 ACP 连接对应一个 `AcpAgent`，按每行一份 JSON（ndjson）读写；订阅 `acp.attach` 即建立该连接，订阅关闭时连接结束且 `connection_id` 可以再次使用。
- 同一 App 上 `connection_id` 不能重复，重复时返回 `acp-connection-taken`；向不存在的连接送帧返回 `acp-connection-missing`。`connection_id` 必须非空。
- `agents-host acp` 通过上述过程转发帧：读取本机令牌后创建连接、订阅 `acp.attach` 并把宿主发出的帧逐行写到 stdout，stdin 的非空行经 `acp.frame` 提交。
- 未安装 `AcpPlugin` 时 `app.acp` 为 `undefined`，两者都不在路由表中（调用返回 `procedure-missing`）。`agents-host` 默认装配该插件。

## 承载的 ACP 请求

| ACP 请求 | 宿主处理 |
|---|---|
| `initialize` | 报告版本与能力 |
| `session/new` / `session/list` / `session/resume` / `session/close` / `session/delete` | 会话的创建、列表、唤醒、关闭与删除 |
| `session/prompt` | 投递消息并跟随该会话的更新流 |
| `session/setTitle` / `session/setConfigOption` | 会话重命名与模型、思考档位切换 |
| `session/cancel`（通知） | 取消该会话当前回合 |

`AcpAgent` 读取的宿主服务为会话、工作区、素材、表单与模型目录；它不解析宿主路由，会话与历史均来自同一个数据库，因此编辑器中的会话与其他客户端看到的是同一批（见 [ACP](../../host/guide/acp.md)）。

## 更新翻译（只发标准 ACP 2.0）

会话的更新流按标准 ACP 2.0 的 `session/update` 变体发给客户端；宿主自己的私有帧（`_session`、`_notice`、`_form`、`_inbox`、`_paused`、`_handoff`、`_request_open`、`_message_removed`、`_async_tasks` 等）不原样转发（其中能对应标准语义的会折成标准变体）：

- 文本消息：用户自己发的消息折成 `user_message`；助手消息折成 `agent_message`；工具结果消息只走 `tool_call_update`，不再重复成一条助手消息。被推送进会话、来源不是用户的消息（异步任务结果、别的会话来信、定时任务等）折成 `agent_message`（角色是助手，保证任何标准客户端都显示）。
- 流式文字：`agent_message_chunk` / `agent_thought_chunk` 折成 `{ messageId, content: { type: "text", text } }`。
- 状态：`working` 与 `pending` 都折成 `running`，`idle` 与 `unknown` 同名；`stopReason` 与 `error` 按 ACP 的字段带出；每次 `state_update` 都带当前的后台清单 `background`。
- 异步任务：`_async_tasks` 里的每个任务是一条后台终端。任务开始时先发 `terminal_update`（`terminalId` 为任务 id、带 `command`），再用 `state_update` 的 `background: [{ type: "terminal", terminalId }]` 列出；任务结束时先发终态 `terminal_update`（`output` 为 base64 的输出快照，`exitStatus` 带退出码；被取消或没有结果时 `exitStatus` 为空对象），再发一份把它移出 `background` 的 `state_update`；同时结果消息以 `agent_message` 显示在对话里。
- `subagent_update`、`session_info_update`（来自 `_session` 的名称与时间）、`notice`（来自 `_notice`；`success` 折成 `info`）直接按标准变体发出；`notice` 客户端可以忽略，不承担「一定要看到」的信息。
- 重放历史同样只发上述标准变体。

## 与其他模块的关系

- [ACP](../../host/guide/acp.md)：协议接入配置、帧格式与宿主操作的对应关系。
- [对外服务（trpc）](trpc.md)：`acp.*` 路由经 WebSocket 上的 tRPC 暴露，路由表按连接重建。
- [客户端与扩展](../reference.md)：订阅与调用上述过程的客户端接口。
- [插件](index.md)：插件接口与内置插件清单。

## 相关链接

- [ACP](../../host/guide/acp.md)
- [对外服务（trpc）](trpc.md)
- [插件](index.md)
