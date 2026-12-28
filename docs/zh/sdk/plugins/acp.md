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

## 与其他模块的关系

- [ACP](../../host/guide/acp.md)：协议接入配置、帧格式与宿主操作的对应关系。
- [对外服务（trpc）](trpc.md)：`acp.*` 路由经 WebSocket 上的 tRPC 暴露，路由表按连接重建。
- [客户端与扩展](../reference.md)：订阅与调用上述过程的客户端接口。
- [插件](index.md)：插件接口与内置插件清单。

## 相关链接

- [ACP](../../host/guide/acp.md)
- [对外服务（trpc）](trpc.md)
- [插件](index.md)
