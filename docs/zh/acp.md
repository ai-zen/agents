# ACP

ACP（Agent Client Protocol）是编辑器与 Agent 之间的 stdio 协议。宿主侧由 `AcpPlugin` 提供，命令行通过 `acp` 子命令将其接入当前的 App。若您使用的编辑器支持 ACP，可通过以下配置接入本宿主：

```json
{
  "command": "npx",
  "args": ["-y", "@ai-zen/agents-host@alpha", "acp"]
}
```

如需指定其他数据根，请追加参数：

```json
{
  "command": "npx",
  "args": ["-y", "@ai-zen/agents-host@alpha", "acp", "--ai-zen-dir", "/path/to/data-root"]
}
```

## `agents-host acp` 的工作方式

1. 确保该数据根上的 App 正在运行（未运行时以 `--port 0` 启动后台 App，日志仍写入 `logs/app.log`）；
2. 读取本机令牌 `<数据根>/v2/run/token`，连接该 App；
3. 创建一条连接（一个 `connectionId`），订阅 `acp.attach { connectionId }`：宿主发送的 ACP 帧逐行写入 stdout；
4. 读取 stdin 的每一行，非空行通过 `acp.frame { connectionId, frame }` 原样提交给宿主；
5. stdin 关闭时取消订阅并关闭连接。

`acp` 子命令本身不解析 ACP 内容，只负责转发：会话、模型、工具与表单均由 App 处理。因此编辑器中的会话与宿主其他客户端看到的是同一批：编辑器创建的会话会出现在会话列表中，历史记录保存在同一个数据库中。

帧格式为每行一份 JSON（ndjson），宿主的 ACP 服务按此格式读写；下游的每一帧在宿主侧对应一条 `AcpAgent`，一条连接对应一套。

## 宿主过程

| 过程 | 方向 | 说明 |
|---|---|---|
| `acp.attach { connectionId }` | 宿主 → 客户端 | 订阅；每帧为 `{ frame }`，字符串即一行 ACP |
| `acp.frame { connectionId, frame }` | 客户端 → 宿主 | 将编辑器发来的一行交给对应连接 |

上述过程均带令牌校验。同一个 App 上 `connectionId` 不能重复（重复时返回 `acp-connection-taken`）；连接结束（`acp.attach` 订阅关闭）后，该 id 可以再次使用。向不存在的连接发送帧时返回 `acp-connection-missing`。

这两条路由由 `AcpPlugin`（id `acp`）在 `install` 中登记到 `app.routes`，`app.acp` 也在同一位置挂载；`agents-host` 默认安装该插件，`uninstall` 时关闭所有连接。未安装 `AcpPlugin` 时，这两个名称不在路由表中（调用返回 `procedure-missing`），`app.acp` 为 `undefined`（`app.hasService("acp")` 为 `false`）。

## ACP 请求与宿主操作的对应关系

| ACP 请求 | 宿主操作 |
|---|---|
| initialize | 报告版本与能力 |
| session/new | 使用 `cwd` 执行 `workspace.ensure`，并在该工作区中创建会话 |
| session/prompt | 向该会话投递消息，并跟随其更新流 |
| session/list | 按 `cwd` 过滤，列出该工作区的会话 |
| session/resume / session/close / session/delete | 对应会话的唤醒、关闭与删除 |
| session/setTitle | 修改会话名称（`session.rename`） |
| session/setConfigOption | 切换模型与思考档位（`session.setModel`） |
| session/cancel（通知） | 中断该会话正在进行的请求（`session.cancel`） |

`additionalDirectories`（附加工作目录）不受支持：一个会话只属于创建它的目录，携带多个目录的请求会被明确拒绝。模型清单取自目录中的 `models` 记录，因此编辑器中可选的模型与目录中的一致。

## 使用场景

宿主自带的终端与桌面客户端通过 WebSocket 上的 tRPC 接口通信，与 ACP 无关。仅在编辑器按 ACP 协议接入时需要使用本页功能：安装 `AcpPlugin` 后才有可用的 ACP 路由，未安装时既没有这两条路由，`app.acp` 也为 `undefined`。
